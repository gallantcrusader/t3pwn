// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - the controller owns a worker_threads Worker and its handshake timers.
import * as NodeWorkerThreads from "node:worker_threads";

import { TrafficError, type TrafficProxyStatus } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { redactProxyUrl } from "./TrafficProxyCore.ts";
import type {
  TrafficProxyWorkerData,
  TrafficProxyWorkerMessage,
  TrafficProxyWorkerRequest,
  TrafficProxyWorkerStatus,
} from "./TrafficProxyWorker.ts";

export interface TrafficEndpoint {
  readonly host: string;
  readonly port: number;
  readonly caCertPath: string;
  readonly caBundlePath: string;
  readonly caFingerprint: string;
}

export interface TrafficEnvInput {
  readonly assessmentId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
  readonly noProxyHosts?: ReadonlyArray<string> | undefined;
}

export interface TrafficProxyShape {
  /** Starts the worker on first use; later calls return the running endpoint. */
  readonly ensureStarted: Effect.Effect<TrafficEndpoint, TrafficError>;
  readonly stop: Effect.Effect<void>;
  readonly status: Effect.Effect<TrafficProxyStatus>;
  readonly envFor: (input: TrafficEnvInput) => Effect.Effect<Record<string, string>, TrafficError>;
  readonly setUpstreamProxy: (url: string | null) => Effect.Effect<void, TrafficError>;
  readonly clearPassthrough: (hostPort?: string) => Effect.Effect<void, TrafficError>;
}

export class TrafficProxy extends Context.Service<TrafficProxy, TrafficProxyShape>()(
  "t3/traffic/TrafficProxy",
) {}

const PROXY_HOST = "127.0.0.1";
const READY_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 5_000;
const STOP_TIMEOUT_MS = 3_000;
/** Agent CLIs must reach their own APIs even if the proxy fails. */
const DEFAULT_NO_PROXY_HOSTS = [
  "localhost",
  "127.0.0.1",
  "::1",
  "api.anthropic.com",
  "api.openai.com",
  "chatgpt.com",
  "platform.openai.com",
] as const;

const workerUrl = (): URL =>
  new URL(
    import.meta.url.endsWith(".ts")
      ? "./TrafficProxyWorker.ts"
      : "./traffic/TrafficProxyWorker.mjs",
    import.meta.url,
  );

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const validateUpstream = (url: string | null): string | null => {
  if (url === null || url.trim() === "") return null;
  const parsed = new URL(url.trim());
  if (parsed.protocol !== "http:") throw new Error("The upstream proxy must be an http:// URL.");
  return parsed.href;
};

interface WorkerHandle {
  readonly worker: NodeWorkerThreads.Worker;
  readonly endpoint: TrafficEndpoint;
  readonly pending: Map<
    number,
    {
      readonly resolve: (message: TrafficProxyWorkerMessage) => void;
      readonly reject: (error: Error) => void;
    }
  >;
  stopping: boolean;
}

type ProxyState = TrafficProxyStatus["state"];

export interface TrafficProxyControllerOptions {
  readonly workerData: Omit<TrafficProxyWorkerData, "upstreamProxy">;
  readonly workerUrl?: URL;
  readonly readyTimeoutMs?: number;
}

/** Plain Node lifecycle for the worker; the Effect service wraps it. */
export const makeTrafficProxyController = (options: TrafficProxyControllerOptions) => {
  let state: ProxyState = "stopped";
  let handle: WorkerHandle | null = null;
  let starting: Promise<WorkerHandle> | null = null;
  let restartedAfterCrash = false;
  let lastError: string | null = null;
  let upstreamProxy: string | null = null;
  let lastEndpoint: TrafficEndpoint | null = null;
  let nextRequestId = 1;

  const spawn = () =>
    new Promise<WorkerHandle>((resolve, reject) => {
      const worker = new NodeWorkerThreads.Worker(options.workerUrl ?? workerUrl(), {
        name: "t3-traffic-proxy",
        workerData: { ...options.workerData, upstreamProxy } satisfies TrafficProxyWorkerData,
      });
      worker.unref();
      let ready: WorkerHandle | null = null;
      const timer = setTimeout(() => {
        reject(
          new Error(
            `The traffic proxy did not start within ${options.readyTimeoutMs ?? READY_TIMEOUT_MS} ms.`,
          ),
        );
        void worker.terminate();
      }, options.readyTimeoutMs ?? READY_TIMEOUT_MS);
      worker.on("message", (message: TrafficProxyWorkerMessage) => {
        if (message.type === "ready" && ready === null) {
          clearTimeout(timer);
          ready = {
            worker,
            endpoint: {
              host: PROXY_HOST,
              port: message.port,
              caCertPath: message.caCertPath,
              caBundlePath: message.caBundlePath,
              caFingerprint: message.caFingerprint,
            },
            pending: new Map(),
            stopping: false,
          };
          resolve(ready);
        } else if (message.type === "error") {
          clearTimeout(timer);
          reject(new Error(message.message));
          void worker.terminate();
        } else if (message.type === "reply") {
          const waiter = ready?.pending.get(message.id);
          ready?.pending.delete(message.id);
          waiter?.resolve(message);
        }
      });
      worker.on("error", (error) => {
        if (ready === null) {
          clearTimeout(timer);
          reject(error);
        } else {
          lastError = messageOf(error);
        }
      });
      worker.on("exit", (code) => {
        if (ready === null) {
          clearTimeout(timer);
          reject(
            new Error(`The traffic proxy worker exited with code ${code} before it was ready.`),
          );
          return;
        }
        onExit(ready, code);
      });
    });

  const onExit = (exited: WorkerHandle, code: number) => {
    for (const waiter of exited.pending.values()) {
      waiter.reject(new Error("The traffic proxy worker exited."));
    }
    exited.pending.clear();
    if (exited.stopping || handle !== exited) return;
    handle = null;
    lastError = lastError ?? `The traffic proxy worker exited unexpectedly with code ${code}.`;
    if (restartedAfterCrash) {
      state = "failed";
      return;
    }
    restartedAfterCrash = true;
    void start().catch(() => undefined);
  };

  const start = (): Promise<WorkerHandle> => {
    state = "starting";
    const pending = spawn().then(
      (started) => {
        handle = started;
        lastEndpoint = started.endpoint;
        state = "running";
        return started;
      },
      (error: unknown) => {
        state = "failed";
        lastError = messageOf(error);
        throw error;
      },
    );
    starting = pending;
    void pending
      .finally(() => {
        if (starting === pending) starting = null;
      })
      .catch(() => undefined);
    return pending;
  };

  const ensureStarted = async (): Promise<TrafficEndpoint> => {
    if (handle !== null) return handle.endpoint;
    if (starting !== null) return (await starting).endpoint;
    // A failed proxy stays failed until stop() resets it, so turns don't each wait on a broken start.
    if (state === "failed") throw new Error(lastError ?? "The traffic proxy failed.");
    return (await start()).endpoint;
  };

  const request = (
    target: WorkerHandle,
    message: TrafficProxyWorkerRequest,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ) =>
    new Promise<TrafficProxyWorkerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        target.pending.delete(message.id);
        reject(new Error(`The traffic proxy did not answer "${message.type}".`));
      }, timeoutMs);
      target.pending.set(message.id, {
        resolve: (reply) => {
          clearTimeout(timer);
          resolve(reply);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker_threads Worker, not a window.
      target.worker.postMessage(message);
    });

  const ask = async (
    build: (id: number) => TrafficProxyWorkerRequest,
  ): Promise<TrafficProxyWorkerStatus | null> => {
    if (handle === null) return null;
    const reply = await request(handle, build(nextRequestId++));
    if (reply.type !== "reply") return null;
    if (!reply.ok) throw new Error(reply.error);
    return reply.status ?? null;
  };

  const stop = async (): Promise<void> => {
    if (starting !== null) await starting.catch(() => undefined);
    const stopping = handle;
    handle = null;
    state = "stopped";
    restartedAfterCrash = false;
    lastError = null;
    if (stopping === null) return;
    stopping.stopping = true;
    await request(stopping, { type: "stop", id: nextRequestId++ }, STOP_TIMEOUT_MS).catch(
      () => undefined,
    );
    await stopping.worker.terminate();
  };

  const status = async (): Promise<TrafficProxyStatus> => {
    let worker: TrafficProxyWorkerStatus | null = null;
    let error = lastError;
    try {
      worker = await ask((id) => ({ type: "status", id }));
    } catch (cause) {
      error = messageOf(cause);
    }
    const endpoint = handle?.endpoint ?? lastEndpoint;
    return {
      state,
      address: handle === null ? null : `${PROXY_HOST}:${handle.endpoint.port}`,
      caPath: endpoint?.caCertPath ?? null,
      caFingerprint: endpoint?.caFingerprint ?? null,
      upstreamProxy: upstreamProxy === null ? null : redactProxyUrl(upstreamProxy),
      passthrough: worker?.passthrough.map((entry) => entry.hostPort) ?? [],
      counters: {
        exchanges: worker?.counters.exchanges ?? 0,
        tunnels: worker?.counters.tunnels ?? 0,
        interceptFailures: worker?.counters.interceptFailures ?? 0,
      },
      lastError: error,
    };
  };

  const setUpstreamProxy = async (url: string | null): Promise<void> => {
    const next = validateUpstream(url);
    await ask((id) => ({ type: "setUpstream", id, url: next }));
    upstreamProxy = next;
  };

  const clearPassthrough = async (hostPort?: string): Promise<void> => {
    await ask((id) =>
      hostPort === undefined
        ? { type: "clearPassthrough", id }
        : { type: "clearPassthrough", id, hostPort },
    );
  };

  return { ensureStarted, stop, status, setUpstreamProxy, clearPassthrough };
};

const trafficProxyEnv = (
  endpoint: TrafficEndpoint,
  input: TrafficEnvInput,
): Record<string, string> => {
  const assessmentId = input.assessmentId ?? null;
  const threadId = input.threadId ?? null;
  const userinfo =
    assessmentId === null && threadId === null
      ? ""
      : `${encodeURIComponent(assessmentId ?? "")}:${encodeURIComponent(threadId ?? "")}@`;
  const proxyUrl = `http://${userinfo}${endpoint.host}:${endpoint.port}`;
  const noProxy = [
    ...new Set(
      [...DEFAULT_NO_PROXY_HOSTS, ...(input.noProxyHosts ?? [])]
        .map((host) => host.trim())
        .filter((host) => host !== ""),
    ),
  ].join(",");
  return {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
    // Node's fetch and https ignore *_PROXY without this.
    NODE_USE_ENV_PROXY: "1",
    NODE_EXTRA_CA_CERTS: endpoint.caCertPath,
    REQUESTS_CA_BUNDLE: endpoint.caCertPath,
    CURL_CA_BUNDLE: endpoint.caCertPath,
    DENO_CERT: endpoint.caCertPath,
    GIT_SSL_CAINFO: endpoint.caCertPath,
    // SSL_CERT_FILE replaces OpenSSL's trust store, so it needs the system roots too.
    SSL_CERT_FILE: endpoint.caBundlePath,
  };
};

const unavailable = (cause: unknown) => new TrafficError({ reason: "unavailable", cause });

const make = Effect.fn("TrafficProxy.make")(function* (options: TrafficProxyControllerOptions) {
  const controller = makeTrafficProxyController(options);
  yield* Effect.addFinalizer(() => Effect.promise(controller.stop));

  const ensureStarted = Effect.tryPromise({
    try: controller.ensureStarted,
    catch: unavailable,
  }).pipe(Effect.withSpan("TrafficProxy.ensureStarted"));

  const envFor = Effect.fn("TrafficProxy.envFor")(function* (input: TrafficEnvInput) {
    const endpoint = yield* ensureStarted;
    return trafficProxyEnv(endpoint, input);
  });

  const setUpstreamProxy = Effect.fn("TrafficProxy.setUpstreamProxy")(function* (
    url: string | null,
  ) {
    yield* Effect.try({
      try: () => validateUpstream(url),
      catch: (cause) => new TrafficError({ reason: "invalid", cause }),
    });
    yield* Effect.tryPromise({ try: () => controller.setUpstreamProxy(url), catch: unavailable });
  });

  const clearPassthrough = Effect.fn("TrafficProxy.clearPassthrough")(function* (
    hostPort?: string,
  ) {
    yield* Effect.tryPromise({
      try: () => controller.clearPassthrough(hostPort),
      catch: unavailable,
    });
  });

  return TrafficProxy.of({
    ensureStarted,
    stop: Effect.promise(controller.stop).pipe(Effect.withSpan("TrafficProxy.stop")),
    status: Effect.promise(controller.status).pipe(Effect.withSpan("TrafficProxy.status")),
    envFor,
    setUpstreamProxy,
    clearPassthrough,
  });
});

export const layer: Layer.Layer<TrafficProxy, never, ServerConfig.ServerConfig> = Layer.effect(
  TrafficProxy,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return yield* make({
      workerData: {
        databasePath: config.trafficDbPath,
        blobsDir: config.trafficBlobsDir,
        caDir: config.trafficCaDir,
        caCertPath: config.trafficCaCertPath,
        caKeyPath: config.trafficCaKeyPath,
        caBundlePath: config.trafficCaBundlePath,
      },
    });
  }),
);
