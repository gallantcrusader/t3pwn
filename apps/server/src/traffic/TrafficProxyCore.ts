// oxlint-disable effecttsgo/global-date -- timing a recorded exchange is local bookkeeping, not Effect state.
// oxlint-disable effecttsgo/node-builtin-import -- the proxy core runs inside a worker thread with Node APIs only.
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import type * as NodeStream from "node:stream";
import * as NodeTls from "node:tls";

import type { TrafficLeaf } from "./TrafficCa.ts";
import { TRAFFIC_BODY_CAPTURE_MAX_BYTES } from "./TrafficSchema.ts";
import type { TrafficFlow } from "./TrafficWriter.ts";

export interface TrafficProxyRecorder {
  readonly record: (flow: TrafficFlow) => number | null;
}

export interface TrafficProxyOptions {
  readonly ca: { readonly leafFor: (host: string) => Promise<TrafficLeaf> };
  readonly writer: TrafficProxyRecorder | null;
  readonly upstreamProxy?: string | null | undefined;
  /** Off by default: assessment targets are often self-signed. */
  readonly verifyUpstream?: boolean | undefined;
  readonly passthroughTtlMs?: number | undefined;
  readonly bodyCapBytes?: number | undefined;
}

export interface TrafficProxyCounters {
  readonly exchanges: number;
  readonly tunnels: number;
  readonly interceptFailures: number;
  readonly upstreamErrors: number;
  readonly recordDropped: number;
}

export interface TrafficPassthroughEntry {
  readonly hostPort: string;
  readonly expiresAt: number;
}

export type TrafficInterceptPredicate = (host: string, port: number) => boolean;

export interface TrafficProxyCore {
  readonly listen: (port?: number, host?: string) => Promise<number>;
  readonly close: () => Promise<void>;
  readonly stats: () => TrafficProxyCounters;
  readonly passthrough: () => ReadonlyArray<TrafficPassthroughEntry>;
  readonly clearPassthrough: (hostPort?: string) => void;
  /** Throws on an invalid URL. Pass null to connect directly. */
  readonly setUpstreamProxy: (url: string | null) => void;
  readonly upstreamProxy: () => string | null;
  readonly setInterceptPredicate: (predicate: TrafficInterceptPredicate | null) => void;
}

export interface TrafficAttribution {
  readonly assessmentId: string | null;
  readonly threadId: string | null;
}

const DEFAULT_PASSTHROUGH_TTL_MS = 10 * 60_000;

const NO_ATTRIBUTION: TrafficAttribution = { assessmentId: null, threadId: null };
const EMPTY = Buffer.alloc(0);
const TLS_HANDSHAKE_RECORD = 0x16;
const CONTEXT_CACHE_MAX = 1024;
const CONNECT_ESTABLISHED = "HTTP/1.1 200 Connection Established\r\n\r\n";
const BAD_GATEWAY = "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "proxy-authenticate",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
/** Headers meant for this proxy: dropped from recorded heads and from upgrade handshakes. */
const PROXY_ONLY = new Set(["proxy-connection", "proxy-authorization", "keep-alive"]);

const decodeUserinfo = (value: string): string | null => {
  if (value === "") return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** `Proxy-Authorization: Basic` userinfo is `assessmentId:threadId`, each URL-encoded. */
export const parseProxyAuthorization = (header: string | undefined): TrafficAttribution => {
  const match = header === undefined ? null : /^\s*Basic\s+(\S+)\s*$/i.exec(header);
  if (match === null) return NO_ATTRIBUTION;
  const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  return {
    assessmentId: decodeUserinfo(separator === -1 ? decoded : decoded.slice(0, separator)),
    threadId: separator === -1 ? null : decodeUserinfo(decoded.slice(separator + 1)),
  };
};

/** Drops the password from a proxy URL so it can be shown in status. */
export const redactProxyUrl = (url: string): string => {
  try {
    const parsed = new URL(url);
    if (parsed.password !== "") parsed.password = "***";
    return parsed.href;
  } catch {
    return "(invalid)";
  }
};

interface Authority {
  readonly host: string;
  readonly port: number;
}

interface Target extends Authority {
  readonly scheme: "http" | "https";
  readonly path: string;
}

const formatHost = (host: string): string => (NodeNet.isIPv6(host) ? `[${host}]` : host);
const hostPortKey = (authority: Authority): string =>
  `${formatHost(authority.host)}:${authority.port}`;

const urlOf = (target: Target): string => {
  const defaultPort = target.scheme === "https" ? 443 : 80;
  const port = target.port === defaultPort ? "" : `:${target.port}`;
  return `${target.scheme}://${formatHost(target.host)}${port}${target.path}`;
};

const parseAuthority = (value: string, defaultPort: number): Authority | null => {
  const match =
    /^\[([0-9a-fA-F:.]+)\](?::(\d{1,5}))?$/.exec(value) ??
    /^([^\s:/[\]@]+)(?::(\d{1,5}))?$/.exec(value);
  if (match === null) return null;
  const port = Number(match[2] ?? defaultPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return { host: match[1]!.toLowerCase(), port };
};

const absoluteTarget = (url: string | undefined): Target | null => {
  if (url === undefined || !/^https?:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    const scheme = parsed.protocol === "https:" ? "https" : "http";
    return {
      scheme,
      host: parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase(),
      port: Number(parsed.port || (scheme === "https" ? 443 : 80)),
      path: `${parsed.pathname}${parsed.search}`,
    };
  } catch {
    return null;
  }
};

const errorText = (error: unknown): string => {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return typeof code === "string" ? code : typeof message === "string" ? message : String(error);
};

/** Also drops headers the message names in `Connection`, as RFC 9110 requires of proxies. */
const filterRawHeaders = (raw: ReadonlyArray<string>, drop: ReadonlySet<string>): Array<string> => {
  const named = new Set<string>();
  if (drop === HOP_BY_HOP) {
    for (let index = 0; index < raw.length; index += 2) {
      if (raw[index]!.toLowerCase() !== "connection") continue;
      for (const token of raw[index + 1]!.split(",")) named.add(token.trim().toLowerCase());
    }
  }
  const out: Array<string> = [];
  for (let index = 0; index < raw.length; index += 2) {
    const name = raw[index]!.toLowerCase();
    if (drop.has(name) || named.has(name)) continue;
    out.push(raw[index]!, raw[index + 1]!);
  }
  return out;
};

const headText = (firstLine: string, raw: ReadonlyArray<string>): string => {
  const lines = [firstLine];
  for (let index = 0; index < raw.length; index += 2) {
    lines.push(`${raw[index]}: ${raw[index + 1]}`);
  }
  return `${lines.join("\r\n")}\r\n\r\n`;
};

const tapBody = (stream: NodeStream.Readable, cap: number) => {
  const chunks: Array<Buffer> = [];
  let length = 0;
  let kept = 0;
  stream.on("data", (chunk: Buffer) => {
    length += chunk.length;
    if (kept >= cap) return;
    const slice = chunk.subarray(0, cap - kept);
    chunks.push(slice);
    kept += slice.length;
  });
  return () => ({ body: chunks.length === 0 ? EMPTY : Buffer.concat(chunks), length });
};

const clampFlow = (flow: TrafficFlow): TrafficFlow => ({
  ...flow,
  host: flow.host.slice(0, 253) || "unknown",
  port: flow.port > 0 ? flow.port : 1,
  method: flow.method.slice(0, 32) || "GET",
  url: flow.url.slice(0, 8_192),
  contentType: flow.contentType.slice(0, 512),
  error: flow.error == null ? null : flow.error.slice(0, 2_048),
});

const looksLikeRejection = (error: unknown): boolean =>
  /alert|ECONNRESET|EPIPE|socket hang up|certificate|unknown ca/i.test(
    `${errorText(error)} ${(error as { message?: unknown } | null)?.message ?? ""}`,
  );

interface Upstream {
  readonly href: string;
  readonly host: string;
  readonly port: number;
  readonly authorization: string | null;
}

const parseUpstream = (url: string | null | undefined): Upstream | null => {
  if (url == null || url.trim() === "") return null;
  const parsed = new URL(url.trim());
  if (parsed.protocol !== "http:") {
    throw new Error("The upstream proxy must be an http:// URL.");
  }
  const credentials =
    parsed.username === "" && parsed.password === ""
      ? null
      : `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`;
  return {
    href: parsed.href,
    host: parsed.hostname.replace(/^\[|\]$/g, ""),
    port: Number(parsed.port || 80),
    authorization:
      credentials === null ? null : `Basic ${Buffer.from(credentials).toString("base64")}`,
  };
};

interface MitmState {
  readonly target: Authority;
  readonly attribution: TrafficAttribution;
  requested: boolean;
}

export const createTrafficProxy = (options: TrafficProxyOptions): TrafficProxyCore => {
  const verifyUpstream = options.verifyUpstream ?? false;
  const passthroughTtlMs = options.passthroughTtlMs ?? DEFAULT_PASSTHROUGH_TTL_MS;
  const bodyCap = options.bodyCapBytes ?? TRAFFIC_BODY_CAPTURE_MAX_BYTES;
  const counters = {
    exchanges: 0,
    tunnels: 0,
    interceptFailures: 0,
    upstreamErrors: 0,
    recordDropped: 0,
  };
  const passthroughUntil = new Map<string, number>();
  const contexts = new Map<string, Promise<NodeTls.SecureContext>>();
  const mitmStates = new WeakMap<object, MitmState>();
  const sockets = new Set<NodeStream.Duplex>();
  const retiredAgents: Array<NodeHttp.Agent> = [];
  let interceptPredicate: TrafficInterceptPredicate = () => true;
  let closed = false;

  const directHttpAgent = new NodeHttp.Agent({ keepAlive: true });
  const directHttpsAgent = new NodeHttps.Agent({
    keepAlive: true,
    rejectUnauthorized: verifyUpstream,
  });

  const track = (socket: NodeStream.Duplex) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };

  const connectViaUpstream = (upstream: Upstream, authority: Authority) =>
    new Promise<NodeNet.Socket>((resolve, reject) => {
      const path = hostPortKey(authority);
      const request = NodeHttp.request({
        host: upstream.host,
        port: upstream.port,
        method: "CONNECT",
        path,
        agent: false,
        headers: {
          host: path,
          ...(upstream.authorization === null
            ? {}
            : { "proxy-authorization": upstream.authorization }),
        },
      });
      request.once("connect", (response, socket, head) => {
        if (response.statusCode !== 200) {
          socket.destroy();
          reject(new Error(`Upstream proxy CONNECT returned ${response.statusCode}.`));
          return;
        }
        if (head.length > 0) socket.unshift(head);
        resolve(socket);
      });
      request.once("error", reject);
      request.end();
    });

  const connectDirect = (authority: Authority) =>
    new Promise<NodeNet.Socket>((resolve, reject) => {
      const socket = NodeNet.connect({ host: authority.host, port: authority.port });
      socket.once("connect", () => {
        socket.off("error", reject);
        resolve(socket);
      });
      socket.once("error", reject);
    });

  const makeUpstreamAgents = (upstream: Upstream | null) => {
    if (upstream === null) return null;
    const httpsAgent = new NodeHttps.Agent({ keepAlive: true, rejectUnauthorized: verifyUpstream });
    // Node's agent accepts a socket through the callback when createConnection returns nothing.
    httpsAgent.createConnection = ((
      connectOptions: NodeHttps.RequestOptions,
      callback: (error: Error | null, socket?: NodeStream.Duplex) => void,
    ) => {
      const authority = {
        host: String(connectOptions.host ?? "localhost"),
        port: Number(connectOptions.port ?? 443),
      };
      connectViaUpstream(upstream, authority).then(
        (socket) =>
          callback(
            null,
            NodeTls.connect({
              socket,
              servername: NodeNet.isIP(authority.host) === 0 ? authority.host : undefined,
              rejectUnauthorized: verifyUpstream,
              ALPNProtocols: ["http/1.1"],
            }),
          ),
        (error: Error) => callback(error),
      );
      return undefined;
    }) as unknown as NodeHttps.Agent["createConnection"];
    return {
      upstream,
      http: new NodeHttp.Agent({ keepAlive: true }),
      https: httpsAgent,
    };
  };

  let upstreamAgents = makeUpstreamAgents(parseUpstream(options.upstreamProxy));

  const dial = (authority: Authority): Promise<NodeNet.Socket> =>
    upstreamAgents === null
      ? connectDirect(authority)
      : connectViaUpstream(upstreamAgents.upstream, authority);

  /** A socket that already speaks the target's protocol, for upgrade handshakes. */
  const dialTarget = async (target: Target): Promise<NodeStream.Duplex> => {
    const socket = await dial(target);
    if (target.scheme === "http") return socket;
    return NodeTls.connect({
      socket,
      servername: NodeNet.isIP(target.host) === 0 ? target.host : undefined,
      rejectUnauthorized: verifyUpstream,
      ALPNProtocols: ["http/1.1"],
    });
  };

  const recordFlow = (flow: TrafficFlow) => {
    const writer = options.writer;
    if (writer === null) return;
    try {
      if (writer.record(clampFlow(flow)) === null) counters.recordDropped += 1;
    } catch {
      counters.recordDropped += 1;
    }
  };

  const isPassthrough = (key: string): boolean => {
    const until = passthroughUntil.get(key);
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    passthroughUntil.delete(key);
    return false;
  };

  const shouldIntercept = (authority: Authority): boolean => {
    try {
      return interceptPredicate(authority.host, authority.port);
    } catch {
      return false;
    }
  };

  const secureContextFor = (rawHost: string): Promise<NodeTls.SecureContext> => {
    const host = rawHost.toLowerCase();
    const cached = contexts.get(host);
    if (cached !== undefined) return cached;
    const pending = options.ca
      .leafFor(host)
      .then(({ cert, key }) => NodeTls.createSecureContext({ cert, key }));
    contexts.set(host, pending);
    pending.catch(() => contexts.delete(host));
    if (contexts.size > CONTEXT_CACHE_MAX) {
      const oldest = contexts.keys().next().value;
      if (oldest !== undefined) contexts.delete(oldest);
    }
    return pending;
  };

  const upstreamRequest = (
    target: Target,
    method: string,
    headers: Array<string>,
  ): NodeHttp.ClientRequest => {
    if (target.scheme === "http" && upstreamAgents !== null) {
      const { upstream } = upstreamAgents;
      return NodeHttp.request({
        host: upstream.host,
        port: upstream.port,
        method,
        path: urlOf(target),
        headers:
          upstream.authorization === null
            ? headers
            : [...headers, "Proxy-Authorization", upstream.authorization],
        agent: upstreamAgents.http,
        setHost: false,
      });
    }
    if (target.scheme === "http") {
      return NodeHttp.request({
        host: target.host,
        port: target.port,
        method,
        path: target.path,
        headers,
        agent: directHttpAgent,
        setHost: false,
      });
    }
    return NodeHttps.request({
      host: target.host,
      port: target.port,
      method,
      path: target.path,
      headers,
      agent: upstreamAgents?.https ?? directHttpsAgent,
      setHost: false,
      rejectUnauthorized: verifyUpstream,
      ...(NodeNet.isIP(target.host) === 0 ? { servername: target.host } : {}),
    });
  };

  const withHost = (headers: Array<string>, req: NodeHttp.IncomingMessage, target: Target) => {
    if (req.headers.host !== undefined) return headers;
    const defaultPort = target.scheme === "https" ? 443 : 80;
    const host = target.port === defaultPort ? formatHost(target.host) : hostPortKey(target);
    return ["Host", host, ...headers];
  };

  const forward = (
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
    target: Target,
    attribution: TrafficAttribution,
    record: boolean,
  ) => {
    const startedAt = Date.now();
    const started = performance.now();
    const method = req.method ?? "GET";
    const reqHead = headText(
      `${method} ${target.path} HTTP/${req.httpVersion}`,
      filterRawHeaders(req.rawHeaders, PROXY_ONLY),
    );
    const reqBody = tapBody(req, bodyCap);
    let respBody: ReturnType<typeof tapBody> | null = null;
    let respHead = "";
    let status = 0;
    let contentType = "";
    let done = false;

    const finish = (error: string | null) => {
      if (done) return;
      done = true;
      counters.exchanges += 1;
      if (!record) return;
      const request = reqBody();
      const response = respBody?.() ?? { body: EMPTY, length: 0 };
      recordFlow({
        ts: startedAt,
        host: target.host,
        port: target.port,
        scheme: target.scheme,
        method,
        url: urlOf(target),
        status,
        contentType,
        reqHead,
        respHead,
        reqBody: request.body,
        respBody: response.body,
        reqLen: request.length,
        respLen: response.length,
        durationMs: performance.now() - started,
        threadId: attribution.threadId,
        assessmentId: attribution.assessmentId,
        error,
      });
    };

    const upReq = upstreamRequest(
      target,
      method,
      withHost(filterRawHeaders(req.rawHeaders, HOP_BY_HOP), req, target),
    );
    upReq.on("response", (upRes) => {
      status = upRes.statusCode ?? 0;
      const type = upRes.headers["content-type"];
      contentType = typeof type === "string" ? type : "";
      respHead = headText(
        `HTTP/${upRes.httpVersion} ${status} ${upRes.statusMessage ?? ""}`.trimEnd(),
        upRes.rawHeaders,
      );
      respBody = tapBody(upRes, bodyCap);
      try {
        res.writeHead(status, upRes.statusMessage, filterRawHeaders(upRes.rawHeaders, HOP_BY_HOP));
      } catch (error) {
        upRes.destroy();
        res.destroy();
        finish(`invalid upstream response: ${errorText(error)}`);
        return;
      }
      upRes.pipe(res);
      upRes.once("end", () => finish(null));
      upRes.once("error", (error) => {
        res.destroy();
        finish(errorText(error));
      });
    });
    upReq.on("error", (error) => {
      counters.upstreamErrors += 1;
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "text/plain; charset=utf-8", connection: "close" });
        res.end(`T3 traffic proxy could not reach ${urlOf(target)}: ${errorText(error)}\n`);
      } else {
        res.destroy();
      }
      finish(errorText(error));
    });
    res.once("close", () => {
      if (done) return;
      upReq.destroy();
      finish("client closed the connection before the response finished");
    });
    req.once("error", () => upReq.destroy());
    req.pipe(upReq);
  };

  /** Records the handshake, then tunnels the upgraded connection; frames are not captured. */
  const upgrade = (
    req: NodeHttp.IncomingMessage,
    client: NodeStream.Duplex,
    head: Buffer,
    target: Target,
    attribution: TrafficAttribution,
    record: boolean,
  ) => {
    track(client);
    client.on("error", () => client.destroy());
    const startedAt = Date.now();
    const started = performance.now();
    const method = req.method ?? "GET";
    const headers = withHost(filterRawHeaders(req.rawHeaders, PROXY_ONLY), req, target);
    const reqHead = headText(`${method} ${target.path} HTTP/${req.httpVersion}`, headers);
    let done = false;
    const finish = (status: number, respHead: string, error: string | null) => {
      if (done) return;
      done = true;
      counters.exchanges += 1;
      if (!record) return;
      recordFlow({
        ts: startedAt,
        host: target.host,
        port: target.port,
        scheme: target.scheme,
        method,
        url: urlOf(target),
        status,
        contentType: "",
        reqHead,
        respHead,
        reqBody: EMPTY,
        respBody: EMPTY,
        durationMs: performance.now() - started,
        threadId: attribution.threadId,
        assessmentId: attribution.assessmentId,
        error,
      });
    };

    const upReq = NodeHttp.request({
      method,
      path: target.path,
      headers,
      setHost: false,
      createConnection: (_options, onCreate) => {
        dialTarget(target).then(
          (socket) => onCreate(null, socket),
          (error: Error) => onCreate(error, undefined as unknown as NodeStream.Duplex),
        );
        return undefined;
      },
    });
    upReq.on("upgrade", (upRes, upSocket, upHead) => {
      track(upSocket);
      const respHead = headText(
        `HTTP/${upRes.httpVersion} ${upRes.statusCode} ${upRes.statusMessage ?? ""}`.trimEnd(),
        upRes.rawHeaders,
      );
      finish(upRes.statusCode ?? 101, respHead, null);
      if (client.destroyed) {
        upSocket.destroy();
        return;
      }
      client.write(respHead);
      if (upHead.length > 0) client.write(upHead);
      if (head.length > 0) upSocket.write(head);
      upSocket.on("error", () => client.destroy());
      upSocket.once("close", () => client.destroy());
      client.once("close", () => upSocket.destroy());
      upSocket.pipe(client);
      client.pipe(upSocket);
    });
    upReq.on("response", (upRes) => {
      const status = upRes.statusCode ?? 0;
      const respHead = headText(
        `HTTP/${upRes.httpVersion} ${status} ${upRes.statusMessage ?? ""}`.trimEnd(),
        upRes.rawHeaders,
      );
      client.write(
        headText(`HTTP/1.1 ${status} ${upRes.statusMessage ?? ""}`.trimEnd(), [
          ...filterRawHeaders(upRes.rawHeaders, HOP_BY_HOP),
          "Connection",
          "close",
        ]),
      );
      upRes.pipe(client);
      upRes.once("end", () => finish(status, respHead, null));
      upRes.once("error", (error) => {
        client.destroy();
        finish(status, respHead, errorText(error));
      });
    });
    upReq.on("error", (error) => {
      counters.upstreamErrors += 1;
      if (!client.destroyed) client.end(BAD_GATEWAY);
      finish(0, "", errorText(error));
    });
    upReq.end();
  };

  const rawTunnel = (
    client: NodeStream.Duplex,
    authority: Authority,
    firstChunk: Buffer,
    acknowledge: boolean,
  ) => {
    counters.tunnels += 1;
    dial(authority).then(
      (server) => {
        if (closed || client.destroyed) {
          server.destroy();
          return;
        }
        track(server);
        if (acknowledge) client.write(CONNECT_ESTABLISHED);
        if (firstChunk.length > 0) server.write(firstChunk);
        server.on("error", () => client.destroy());
        server.once("close", () => client.destroy());
        client.once("close", () => server.destroy());
        server.pipe(client);
        client.pipe(server);
      },
      () => {
        counters.upstreamErrors += 1;
        if (acknowledge && !client.destroyed) client.end(BAD_GATEWAY);
        else client.destroy();
      },
    );
  };

  const failOpen = (authority: Authority, attribution: TrafficAttribution, reason: string) => {
    const key = hostPortKey(authority);
    const expiresAt = Date.now() + passthroughTtlMs;
    counters.interceptFailures += 1;
    passthroughUntil.set(key, expiresAt);
    recordFlow({
      ts: Date.now(),
      host: authority.host,
      port: authority.port,
      scheme: "https",
      method: "CONNECT",
      url: `https://${key}`,
      status: 0,
      contentType: "",
      reqHead: `CONNECT ${key} HTTP/1.1\r\n\r\n`,
      respHead: "",
      reqBody: EMPTY,
      respBody: EMPTY,
      durationMs: 0,
      threadId: attribution.threadId,
      assessmentId: attribution.assessmentId,
      error: `TLS interception failed (${reason}); ${key} is tunneled without capture until ${new Date(expiresAt).toISOString()}.`,
    });
  };

  const interceptTls = (
    client: NodeStream.Duplex,
    authority: Authority,
    attribution: TrafficAttribution,
  ) => {
    secureContextFor(authority.host).then(
      (secureContext) => {
        if (client.destroyed) return;
        const tlsSocket = new NodeTls.TLSSocket(client as NodeNet.Socket, {
          isServer: true,
          secureContext,
          ALPNProtocols: ["http/1.1"],
          SNICallback: (servername, callback) => {
            secureContextFor(servername).then(
              (context) => callback(null, context),
              (error: Error) => callback(error, undefined),
            );
          },
        });
        const state: MitmState = { target: authority, attribution, requested: false };
        let secure = false;
        let failed = false;
        const fail = (reason: string) => {
          if (failed || state.requested || closed) return;
          failed = true;
          failOpen(authority, attribution, reason);
        };
        mitmStates.set(tlsSocket, state);
        track(tlsSocket);
        tlsSocket.once("secure", () => {
          secure = true;
          mitm.emit("connection", tlsSocket);
        });
        // TLS 1.3 servers finish first, so a client rejecting our certificate can alert after "secure".
        tlsSocket.on("error", (error) => {
          if (looksLikeRejection(error)) fail(errorText(error));
          tlsSocket.destroy();
        });
        // http.Server sockets are half-open, so a client hanging up mid-handshake only ends the stream.
        const onHangup = () => {
          if (secure) return;
          fail("closed during the TLS handshake");
          tlsSocket.destroy();
        };
        tlsSocket.once("end", onHangup);
        tlsSocket.once("close", onHangup);
      },
      () => client.destroy(),
    );
  };

  const handleConnect = (
    req: NodeHttp.IncomingMessage,
    client: NodeStream.Duplex,
    head: Buffer,
  ) => {
    track(client);
    client.on("error", () => client.destroy());
    const authority = parseAuthority(req.url ?? "", 443);
    if (authority === null) {
      client.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const attribution = parseProxyAuthorization(req.headers["proxy-authorization"]);
    if (!shouldIntercept(authority) || isPassthrough(hostPortKey(authority))) {
      rawTunnel(client, authority, head, true);
      return;
    }
    client.write(CONNECT_ESTABLISHED);
    const decide = (first: Buffer) => {
      if (first[0] !== TLS_HANDSHAKE_RECORD) {
        rawTunnel(client, authority, first, false);
        return;
      }
      client.unshift(first);
      interceptTls(client, authority, attribution);
    };
    if (head.length > 0) {
      decide(head);
      return;
    }
    client.once("data", (chunk: Buffer) => {
      client.pause();
      decide(chunk);
    });
  };

  const safely =
    <A extends ReadonlyArray<unknown>>(
      onError: (...args: A) => void,
      handler: (...args: A) => void,
    ) =>
    (...args: A) => {
      try {
        handler(...args);
      } catch {
        try {
          onError(...args);
        } catch {
          // Nothing left to clean up.
        }
      }
    };

  const failResponse = (_req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502, { connection: "close" }).end();
  };
  const failSocket = (_req: NodeHttp.IncomingMessage, socket: NodeStream.Duplex) =>
    socket.destroy();
  const onClientError = (_error: Error, socket: NodeStream.Duplex) => {
    if (socket.writable) {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    } else {
      socket.destroy();
    }
  };

  // Requests decrypted from CONNECT tunnels are fed to this listener-less server.
  const mitm = NodeHttp.createServer({ keepAliveTimeout: 30_000 });
  const mitmTarget = (
    req: NodeHttp.IncomingMessage,
  ): { target: Target; state: MitmState } | null => {
    const state = mitmStates.get(req.socket);
    if (state === undefined) return null;
    state.requested = true;
    const absolute = absoluteTarget(req.url);
    return {
      state,
      target: absolute ?? {
        scheme: "https",
        host: state.target.host,
        port: state.target.port,
        path: req.url ?? "/",
      },
    };
  };
  mitm.on(
    "request",
    safely(failResponse, (req, res) => {
      const resolved = mitmTarget(req);
      if (resolved === null) return failResponse(req, res);
      forward(req, res, resolved.target, resolved.state.attribution, true);
    }),
  );
  mitm.on(
    "upgrade",
    safely<[NodeHttp.IncomingMessage, NodeStream.Duplex, Buffer]>(
      failSocket,
      (req, socket, head) => {
        const resolved = mitmTarget(req);
        if (resolved === null) return socket.destroy();
        upgrade(req, socket, head, resolved.target, resolved.state.attribution, true);
      },
    ),
  );
  mitm.on("clientError", onClientError);

  // HTTP/1.0 clients may omit Host; forward() adds it from the target.
  const front = NodeHttp.createServer({ keepAliveTimeout: 30_000, requireHostHeader: false });
  front.on(
    "request",
    safely(failResponse, (req, res) => {
      const target = absoluteTarget(req.url);
      if (target === null) {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8", connection: "close" });
        res.end("This is the T3 traffic proxy. Send absolute-form http:// URLs or CONNECT.\n");
        return;
      }
      forward(
        req,
        res,
        target,
        parseProxyAuthorization(req.headers["proxy-authorization"]),
        shouldIntercept(target),
      );
    }),
  );
  front.on(
    "upgrade",
    safely<[NodeHttp.IncomingMessage, NodeStream.Duplex, Buffer]>(
      failSocket,
      (req, socket, head) => {
        const target = absoluteTarget(req.url);
        if (target === null) return socket.destroy();
        upgrade(
          req,
          socket,
          head,
          target,
          parseProxyAuthorization(req.headers["proxy-authorization"]),
          shouldIntercept(target),
        );
      },
    ),
  );
  front.on(
    "connect",
    safely(failSocket, (req, client) => handleConnect(req, client, Buffer.alloc(0))),
  );
  front.on("clientError", onClientError);

  return {
    listen: (port = 0, host = "127.0.0.1") =>
      new Promise<number>((resolve, reject) => {
        front.once("error", reject);
        front.listen({ port, host, backlog: 511 }, () => {
          front.off("error", reject);
          resolve((front.address() as NodeNet.AddressInfo).port);
        });
      }),
    close: () =>
      new Promise<void>((resolve) => {
        closed = true;
        for (const socket of sockets) socket.destroy();
        front.closeAllConnections();
        mitm.closeAllConnections();
        directHttpAgent.destroy();
        directHttpsAgent.destroy();
        upstreamAgents?.http.destroy();
        upstreamAgents?.https.destroy();
        for (const agent of retiredAgents) agent.destroy();
        if (!front.listening) return resolve();
        front.close(() => resolve());
      }),
    stats: () => ({ ...counters }),
    passthrough: () => {
      const now = Date.now();
      const entries: Array<TrafficPassthroughEntry> = [];
      for (const [hostPort, expiresAt] of passthroughUntil) {
        if (expiresAt > now) entries.push({ hostPort, expiresAt });
        else passthroughUntil.delete(hostPort);
      }
      return entries;
    },
    clearPassthrough: (hostPort) => {
      if (hostPort === undefined) passthroughUntil.clear();
      else passthroughUntil.delete(hostPort.toLowerCase());
    },
    setUpstreamProxy: (url) => {
      const next = makeUpstreamAgents(parseUpstream(url));
      // In-flight requests keep their sockets; the old agents close with the proxy.
      if (upstreamAgents !== null) retiredAgents.push(upstreamAgents.http, upstreamAgents.https);
      upstreamAgents = next;
    },
    upstreamProxy: () => upstreamAgents?.upstream.href ?? null,
    setInterceptPredicate: (predicate) => {
      interceptPredicate = predicate ?? (() => true);
    },
  };
};
