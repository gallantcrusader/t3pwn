// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - the proxy tests drive real Node sockets and servers.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import {
  TrafficProxy,
  layer as trafficProxyLayer,
  makeTrafficProxyController,
} from "./TrafficProxy.ts";
import { TrafficStore, layer as trafficStoreLayer } from "./TrafficStore.ts";

const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-traffic-service-" });
const services = Layer.mergeAll(trafficStoreLayer, trafficProxyLayer).pipe(
  Layer.provideMerge(configLayer),
  Layer.provide(NodeServices.layer),
);

const origin = Effect.acquireRelease(
  Effect.promise(async () => {
    const server = NodeHttp.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("hello through the worker");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    return { server, port: (server.address() as NodeNet.AddressInfo).port };
  }),
  ({ server }) =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
);

/** Sends the request the way curl does with `http_proxy` set: absolute form plus Basic userinfo. */
const getViaEnvProxy = (proxyUrl: string, url: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const proxy = new URL(proxyUrl);
    const userinfo = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
    const req = NodeHttp.request({
      host: proxy.hostname,
      port: Number(proxy.port),
      path: url,
      headers: {
        host: new URL(url).host,
        "proxy-authorization": `Basic ${Buffer.from(userinfo).toString("base64")}`,
      },
      agent: false,
    });
    req.on("response", (res) => {
      const chunks: Array<Buffer> = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
      );
    });
    req.on("error", reject);
    req.end();
  });

describe("TrafficProxy", () => {
  it.effect("starts the worker lazily, injects env, and records an exchange", () =>
    Effect.gen(function* () {
      const proxy = yield* TrafficProxy;
      const store = yield* TrafficStore;
      const { port } = yield* origin;

      expect((yield* proxy.status).state).toBe("stopped");
      const env = yield* proxy.envFor({
        assessmentId: "assessment 1",
        threadId: "thread-1",
        noProxyHosts: ["internal.example.test"],
      });
      const status = yield* proxy.status;
      expect(status).toMatchObject({ state: "running", lastError: null, passthrough: [] });
      expect(status.address).toMatch(/^127\.0\.0\.1:\d+$/);
      expect(status.caFingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);

      expect(env.HTTP_PROXY).toBe(`http://assessment%201:thread-1@${status.address}`);
      expect(env.https_proxy).toBe(env.HTTP_PROXY);
      expect(env.NODE_USE_ENV_PROXY).toBe("1");
      expect(env.NO_PROXY).toBe(env.no_proxy);
      expect(env.NO_PROXY!.split(",")).toEqual(
        expect.arrayContaining([
          "localhost",
          "127.0.0.1",
          "::1",
          "api.anthropic.com",
          "internal.example.test",
        ]),
      );
      for (const key of [
        "NODE_EXTRA_CA_CERTS",
        "REQUESTS_CA_BUNDLE",
        "CURL_CA_BUNDLE",
        "DENO_CERT",
        "GIT_SSL_CAINFO",
      ]) {
        expect(env[key]).toBe(status.caPath);
      }
      expect(NodeFS.readFileSync(env.SSL_CERT_FILE!, "utf8")).toContain(
        NodeFS.readFileSync(status.caPath!, "utf8").trim(),
      );
      expect((yield* proxy.ensureStarted).port).toBe(Number(status.address!.split(":")[1]));

      const response = yield* Effect.promise(() =>
        getViaEnvProxy(env.http_proxy!, `http://127.0.0.1:${port}/through-worker`),
      );
      expect(response).toEqual({ status: 200, body: "hello through the worker" });

      const listed = yield* store.list({});
      expect(listed.total).toBe(1);
      expect(listed.exchanges[0]).toMatchObject({
        url: `http://127.0.0.1:${port}/through-worker`,
        status: 200,
        assessmentId: "assessment 1",
        threadId: "thread-1",
      });
      expect((yield* proxy.status).counters.exchanges).toBe(1);

      const invalid = yield* proxy.setUpstreamProxy("socks5://127.0.0.1:1080").pipe(Effect.flip);
      expect(invalid.reason).toBe("invalid");
      yield* proxy.setUpstreamProxy("http://user:secret@127.0.0.1:3128");
      expect((yield* proxy.status).upstreamProxy).toBe("http://user:***@127.0.0.1:3128/");
      yield* proxy.setUpstreamProxy(null);
      yield* proxy.clearPassthrough();

      yield* proxy.stop;
      expect(yield* proxy.status).toMatchObject({ state: "stopped", address: null });
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it("restarts a crashed worker once, then reports failed until stopped", async () => {
    const crashing = new URL(
      `data:text/javascript,${encodeURIComponent(`
        import { parentPort } from "node:worker_threads";
        parentPort.postMessage({ type: "ready", port: 1, caFingerprint: "AA", caCertPath: "/ca.pem", caBundlePath: "/bundle.pem", caReplacedReason: null });
        setTimeout(() => process.exit(7), 20);
      `)}`,
    );
    const controller = makeTrafficProxyController({
      workerUrl: crashing,
      workerData: {
        databasePath: "",
        blobsDir: "",
        caCertPath: "",
        caKeyPath: "",
        caBundlePath: "",
      },
    });
    expect((await controller.ensureStarted()).port).toBe(1);
    await expect
      .poll(async () => (await controller.status()).state, { timeout: 5_000 })
      .toBe("failed");
    expect((await controller.status()).lastError).toMatch(/exited unexpectedly with code 7/);
    await expect(controller.ensureStarted()).rejects.toThrow(/code 7/);
    await controller.stop();
    expect((await controller.status()).state).toBe("stopped");
  });

  it("fails a start that never becomes ready", async () => {
    const controller = makeTrafficProxyController({
      workerUrl: new URL(
        `data:text/javascript,${encodeURIComponent("setInterval(() => {}, 1000);")}`,
      ),
      readyTimeoutMs: 100,
      workerData: {
        databasePath: "",
        blobsDir: "",
        caCertPath: "",
        caKeyPath: "",
        caBundlePath: "",
      },
    });
    await expect(controller.ensureStarted()).rejects.toThrow(/did not start within 100 ms/);
    expect((await controller.status()).state).toBe("failed");
    await controller.stop();
  });
});
