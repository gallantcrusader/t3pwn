// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - the proxy tests drive real Node sockets and servers.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTls from "node:tls";

import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { loadOrCreateTrafficCa, type TrafficCa } from "./TrafficCa.ts";
import {
  createTrafficProxy,
  parseProxyAuthorization,
  type TrafficProxyCore,
  type TrafficProxyOptions,
} from "./TrafficProxyCore.ts";
import { TrafficStore, layer as trafficStoreLayer } from "./TrafficStore.ts";
import { TrafficWriter, type TrafficFlow } from "./TrafficWriter.ts";

const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-traffic-proxy-" });
const services = Layer.merge(trafficStoreLayer.pipe(Layer.provide(configLayer)), configLayer).pipe(
  Layer.provide(NodeServices.layer),
);

interface Response {
  readonly status: number;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: Buffer;
}

const collect = (res: NodeHttp.IncomingMessage): Promise<Response> =>
  new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = [];
    res.on("data", (chunk: Buffer) => chunks.push(chunk));
    res.on("end", () =>
      resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
    );
    res.on("error", reject);
  });

const basic = (userinfo: string) => `Basic ${Buffer.from(userinfo).toString("base64")}`;

/** A request sent to the proxy in absolute form, as curl and Node do for http:// URLs. */
const viaProxy = (
  proxyPort: number,
  url: string,
  init: { method?: string; headers?: Array<string>; body?: string | Buffer } = {},
): Promise<Response> =>
  new Promise((resolve, reject) => {
    const req = NodeHttp.request({
      host: "127.0.0.1",
      port: proxyPort,
      method: init.method ?? "GET",
      path: url,
      headers: init.headers ?? ["Host", new URL(url).host],
      agent: false,
    });
    req.on("response", (res) => collect(res).then(resolve, reject));
    req.on("error", reject);
    req.end(init.body);
  });

const connectTunnel = (
  proxyPort: number,
  authority: string,
  headers: Record<string, string> = {},
): Promise<NodeNet.Socket> =>
  new Promise((resolve, reject) => {
    const req = NodeHttp.request({
      host: "127.0.0.1",
      port: proxyPort,
      method: "CONNECT",
      path: authority,
      headers: { host: authority, ...headers },
      agent: false,
    });
    req.on("connect", (res, socket) => {
      if (res.statusCode === 200) resolve(socket);
      else reject(new Error(`CONNECT ${res.statusCode}`));
    });
    req.on("error", reject);
    req.end();
  });

const tlsOver = (socket: NodeNet.Socket, servername: string, ca: string) =>
  new Promise<NodeTls.TLSSocket>((resolve, reject) => {
    const tlsSocket = NodeTls.connect({
      socket,
      host: servername,
      servername: /^\d/.test(servername) ? undefined : servername,
      ca,
      ALPNProtocols: ["h2", "http/1.1"],
    });
    tlsSocket.once("secureConnect", () => resolve(tlsSocket));
    tlsSocket.once("error", (error) => {
      tlsSocket.destroy();
      socket.destroy();
      reject(error);
    });
  });

const requestOver = (
  socket: NodeTls.TLSSocket,
  host: string,
  path: string,
  init: { method?: string; headers?: Array<string>; body?: string } = {},
): Promise<Response> =>
  new Promise((resolve, reject) => {
    const req = NodeHttp.request({
      method: init.method ?? "GET",
      path,
      headers: ["Host", host, ...(init.headers ?? [])],
      setHost: false,
      createConnection: () => socket,
    });
    req.on("response", (res) => collect(res).then(resolve, reject));
    req.on("error", reject);
    req.end(init.body);
  });

const httpsViaProxy = async (
  proxyPort: number,
  host: string,
  port: number,
  path: string,
  ca: string,
  init: { method?: string; headers?: Array<string>; body?: string; auth?: string } = {},
) => {
  const socket = await connectTunnel(
    proxyPort,
    `${host}:${port}`,
    init.auth === undefined ? {} : { "proxy-authorization": init.auth },
  );
  const tlsSocket = await tlsOver(socket, host, ca);
  try {
    const issuer = tlsSocket.getPeerX509Certificate()?.issuer ?? "";
    const protocol = tlsSocket.alpnProtocol;
    return {
      response: await requestOver(tlsSocket, `${host}:${port}`, path, init),
      issuer,
      protocol,
    };
  } finally {
    tlsSocket.destroy();
  }
};

const echoHandler: NodeHttp.RequestListener = (req, res) => {
  const chunks: Array<Buffer> = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const url = new URL(req.url ?? "/", "http://origin");
    const size = Number(url.searchParams.get("size") ?? "0");
    const body =
      size > 0
        ? Buffer.alloc(size, 0x61)
        : Buffer.from(
            JSON.stringify({
              method: req.method,
              url: req.url,
              rawHeaders: req.rawHeaders,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
    res.writeHead(200, { "Content-Type": "application/json", "X-Origin": "yes" });
    res.end(body);
  });
};

const listen = (server: NodeHttp.Server | NodeHttps.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as NodeNet.AddressInfo).port)),
  );

const closeServer = (server: NodeHttp.Server | NodeHttps.Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

interface Harness {
  readonly ca: TrafficCa;
  readonly originCa: TrafficCa;
  readonly proxy: TrafficProxyCore;
  readonly proxyPort: number;
  readonly httpPort: number;
  readonly httpsPort: number;
  readonly httpOrigin: NodeHttp.Server;
}

const tempCaConfig = (dir: string) => ({
  trafficCaCertPath: NodePath.join(dir, "ca.pem"),
  trafficCaKeyPath: NodePath.join(dir, "ca-key.pem"),
  trafficCaBundlePath: NodePath.join(dir, "ca-bundle.pem"),
});

const harness = (
  config: ServerConfig.ServerConfig["Service"],
  options: Partial<Omit<TrafficProxyOptions, "ca">> = {},
) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const originDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-traffic-origin-"));
      const ca = await loadOrCreateTrafficCa(config);
      // The origin's certificate comes from an unrelated CA, like a self-signed lab target.
      const originCa = await loadOrCreateTrafficCa(tempCaConfig(originDir));
      const originLeaf = await originCa.leafFor("localhost");
      const httpOrigin = NodeHttp.createServer(echoHandler);
      const httpsOrigin = NodeHttps.createServer(
        { cert: originLeaf.cert, key: originLeaf.key },
        echoHandler,
      );
      const writer = new TrafficWriter(config.trafficDbPath, config.trafficBlobsDir);
      writer.open();
      const proxy = createTrafficProxy({ ca, writer, ...options });
      const [proxyPort, httpPort, httpsPort] = await Promise.all([
        proxy.listen(),
        listen(httpOrigin),
        listen(httpsOrigin),
      ]);
      const release = async () => {
        await proxy.close();
        await Promise.all([closeServer(httpOrigin), closeServer(httpsOrigin)]);
        writer.close();
        NodeFS.rmSync(originDir, { recursive: true, force: true });
      };
      return { ca, originCa, proxy, proxyPort, httpPort, httpsPort, httpOrigin, release };
    }),
    (resources) => Effect.promise(resources.release),
  );

const run = <A>(body: (input: Harness) => Promise<A>, options?: Partial<TrafficProxyOptions>) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const resources = yield* harness(config, options);
    return yield* Effect.promise(() => body(resources));
  });

describe("TrafficProxyCore", () => {
  it("parses Proxy-Authorization into an attribution", () => {
    expect(parseProxyAuthorization(undefined)).toEqual({ assessmentId: null, threadId: null });
    expect(parseProxyAuthorization(basic("assessment%3A1:thread%201"))).toEqual({
      assessmentId: "assessment:1",
      threadId: "thread 1",
    });
    expect(parseProxyAuthorization(basic(":thread-only"))).toEqual({
      assessmentId: null,
      threadId: "thread-only",
    });
    expect(parseProxyAuthorization("Bearer abc")).toEqual({ assessmentId: null, threadId: null });
  });

  it.effect("forwards plain HTTP and records raw heads, bodies and attribution", () =>
    Effect.gen(function* () {
      const store = yield* TrafficStore;
      const response = yield* run(({ proxyPort, httpPort }) =>
        viaProxy(proxyPort, `http://127.0.0.1:${httpPort}/plain?x=1`, {
          method: "POST",
          headers: [
            "Host",
            `127.0.0.1:${httpPort}`,
            "X-Test-Case",
            "1",
            "x-lower",
            "2",
            "Content-Type",
            "application/x-www-form-urlencoded",
            "Proxy-Authorization",
            basic("assessment-1:thread-1"),
          ],
          body: "a=b",
        }),
      );
      expect(response.status).toBe(200);
      const echoed = JSON.parse(response.body.toString("utf8"));
      expect(echoed.body).toBe("a=b");
      expect(echoed.rawHeaders).not.toContain("Proxy-Authorization");

      const listed = yield* store.list({});
      expect(listed.total).toBe(1);
      const summary = listed.exchanges[0]!;
      expect(summary).toMatchObject({
        scheme: "http",
        host: "127.0.0.1",
        method: "POST",
        status: 200,
        contentType: "application/json",
        assessmentId: "assessment-1",
        threadId: "thread-1",
        error: null,
      });
      const detail = yield* store.get({ id: summary.id });
      expect(detail.reqHead).toMatch(/^POST \/plain\?x=1 HTTP\/1\.1\r\n/);
      expect(detail.reqHead.indexOf("X-Test-Case: 1")).toBeLessThan(
        detail.reqHead.indexOf("x-lower: 2"),
      );
      expect(detail.reqHead).not.toContain("Proxy-Authorization");
      expect(detail.respHead).toContain("X-Origin: yes");
      expect(detail.reqBodyPreview).toBe("a=b");
      expect(detail.respBodyPreview).toContain('"method":"POST"');
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("intercepts CONNECT with a leaf the client trusts through our CA", () =>
    Effect.gen(function* () {
      const store = yield* TrafficStore;
      const { response, protocol, issuer } = yield* run(async ({ proxyPort, httpsPort, ca }) => {
        const result = await httpsViaProxy(
          proxyPort,
          "localhost",
          httpsPort,
          "/tls?q=2",
          ca.caPem,
          {
            method: "POST",
            headers: ["X-Test", "1", "Content-Type", "application/json"],
            body: '{"k":1}',
            auth: basic("assessment-2:thread-2"),
          },
        );
        return result;
      });
      expect(response.status).toBe(200);
      expect(protocol).toBe("http/1.1");
      expect(issuer).toContain("T3Pwn Traffic CA");

      const listed = yield* store.list({});
      expect(listed.total).toBe(1);
      const summary = listed.exchanges[0]!;
      expect(summary).toMatchObject({
        scheme: "https",
        host: "localhost",
        url: expect.stringMatching(/^https:\/\/localhost:\d+\/tls\?q=2$/),
        assessmentId: "assessment-2",
        threadId: "thread-2",
      });
      const detail = yield* store.get({ id: summary.id });
      expect(detail.reqHead).toContain("X-Test: 1");
      expect(detail.reqBodyPreview).toBe('{"k":1}');
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("issues IP SAN leaves for CONNECT to an IP without SNI", () =>
    Effect.gen(function* () {
      const store = yield* TrafficStore;
      const result = yield* run(({ proxyPort, httpsPort, ca }) =>
        httpsViaProxy(proxyPort, "127.0.0.1", httpsPort, "/ip-san", ca.caPem),
      );
      expect(result.response.status).toBe(200);
      const listed = yield* store.list({});
      expect(listed.exchanges[0]).toMatchObject({ host: "127.0.0.1", assessmentId: null });
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("records the true length past the capture cap", () =>
    Effect.gen(function* () {
      const store = yield* TrafficStore;
      const response = yield* run(
        ({ proxyPort, httpPort }) =>
          viaProxy(proxyPort, `http://127.0.0.1:${httpPort}/big?size=5000`),
        { bodyCapBytes: 1024 },
      );
      expect(response.body.length).toBe(5000);
      const listed = yield* store.list({});
      const detail = yield* store.get({ id: listed.exchanges[0]!.id });
      expect(detail.respBodyLen).toBe(5000);
      expect(detail.respBodyTruncated).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("fails open when a client rejects the CA, then tunnels to the real origin", () =>
    Effect.gen(function* () {
      const store = yield* TrafficStore;
      const outcome = yield* run(async ({ proxy, proxyPort, httpsPort, originCa }) => {
        const socket = await connectTunnel(proxyPort, `localhost:${httpsPort}`);
        // The client trusts only the origin's CA, so it rejects our leaf.
        const rejected = await tlsOver(socket, "localhost", originCa.caPem).then(
          (tlsSocket) => {
            tlsSocket.destroy();
            return false;
          },
          () => true,
        );
        socket.destroy();
        await expect.poll(() => proxy.passthrough().length).toBe(1);
        const after = await httpsViaProxy(
          proxyPort,
          "localhost",
          httpsPort,
          "/after-failopen",
          originCa.caPem,
        );
        const passthrough = proxy.passthrough();
        const stats = proxy.stats();
        proxy.clearPassthrough(`localhost:${httpsPort}`);
        return { rejected, after, passthrough, stats, cleared: proxy.passthrough() };
      });
      expect(outcome.rejected).toBe(true);
      expect(outcome.after.response.status).toBe(200);
      expect(outcome.passthrough[0]?.hostPort).toMatch(/^localhost:\d+$/);
      expect(outcome.passthrough[0]!.expiresAt).toBeGreaterThan(0);
      expect(outcome.stats.interceptFailures).toBe(1);
      expect(outcome.stats.tunnels).toBe(1);
      expect(outcome.cleared).toEqual([]);

      const listed = yield* store.list({});
      expect(listed.total).toBe(1);
      expect(listed.exchanges[0]).toMatchObject({ method: "CONNECT", status: 0 });
      expect(listed.exchanges[0]!.error).toMatch(/TLS interception failed/);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("tunnels without recording when the intercept predicate declines a host", () =>
    Effect.gen(function* () {
      const store = yield* TrafficStore;
      const result = yield* run(async ({ proxy, proxyPort, httpPort, httpsPort, originCa }) => {
        proxy.setInterceptPredicate((host) => host !== "localhost");
        const https = await httpsViaProxy(proxyPort, "localhost", httpsPort, "/", originCa.caPem);
        const http = await viaProxy(proxyPort, `http://localhost:${httpPort}/`);
        return { https: https.response.status, http: http.status, stats: proxy.stats() };
      });
      expect(result).toMatchObject({ https: 200, http: 200 });
      expect(result.stats).toMatchObject({ tunnels: 1, interceptFailures: 0 });
      expect((yield* store.list({})).total).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("answers 502 and records the error when the origin is unreachable", () =>
    Effect.gen(function* () {
      const store = yield* TrafficStore;
      const response = yield* run(async ({ proxyPort }) => {
        const closed = NodeHttp.createServer();
        const port = await listen(closed);
        await closeServer(closed);
        return viaProxy(proxyPort, `http://127.0.0.1:${port}/gone`);
      });
      expect(response.status).toBe(502);
      const listed = yield* store.list({});
      expect(listed.exchanges[0]).toMatchObject({ status: 0, error: "ECONNREFUSED" });
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("records the Upgrade handshake and tunnels the connection", () =>
    Effect.gen(function* () {
      const store = yield* TrafficStore;
      const echoed = yield* run(async ({ proxyPort, httpPort, httpOrigin }) => {
        httpOrigin.on("upgrade", (_req, socket: NodeNet.Socket) => {
          socket.write(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n",
          );
          socket.pipe(socket);
        });
        return new Promise<string>((resolve, reject) => {
          const req = NodeHttp.request({
            host: "127.0.0.1",
            port: proxyPort,
            path: `http://127.0.0.1:${httpPort}/ws`,
            headers: { connection: "Upgrade", upgrade: "echo" },
            agent: false,
          });
          req.on("upgrade", (res, socket) => {
            expect(res.statusCode).toBe(101);
            socket.once("data", (chunk: Buffer) => {
              socket.destroy();
              resolve(chunk.toString("utf8"));
            });
            socket.write("ping");
          });
          req.on("error", reject);
          req.end();
        });
      });
      expect(echoed).toBe("ping");
      const listed = yield* store.list({});
      expect(listed.exchanges[0]).toMatchObject({ status: 101, method: "GET" });
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("keeps proxying when the writer drops or throws", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const result = yield* Effect.promise(async () => {
        const ca = await loadOrCreateTrafficCa(config);
        const origin = NodeHttp.createServer(echoHandler);
        const originPort = await listen(origin);
        let calls = 0;
        const proxy = createTrafficProxy({
          ca,
          writer: {
            record: () => {
              calls += 1;
              if (calls === 1) return null;
              throw new Error("disk full");
            },
          },
        });
        const port = await proxy.listen();
        try {
          const first = await viaProxy(port, `http://127.0.0.1:${originPort}/one`);
          const second = await viaProxy(port, `http://127.0.0.1:${originPort}/two`);
          return { statuses: [first.status, second.status], stats: proxy.stats() };
        } finally {
          await proxy.close();
          await closeServer(origin);
        }
      });
      expect(result.statuses).toEqual([200, 200]);
      expect(result.stats).toMatchObject({ exchanges: 2, recordDropped: 2 });
    }).pipe(Effect.provide(services)),
  );

  it.effect("chains HTTP and HTTPS through an upstream proxy with its own credentials", () =>
    Effect.gen(function* () {
      const store = yield* TrafficStore;
      const result = yield* run(async ({ proxy, proxyPort, httpPort, httpsPort, ca }) => {
        const upstreamDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-traffic-up-"));
        const upstreamFlows: Array<TrafficFlow> = [];
        const upstream = createTrafficProxy({
          ca: await loadOrCreateTrafficCa(tempCaConfig(upstreamDir)),
          writer: {
            record: (flow) => {
              upstreamFlows.push(flow);
              return upstreamFlows.length;
            },
          },
        });
        const upstreamPort = await upstream.listen();
        try {
          proxy.setUpstreamProxy(`http://up-assessment:up-thread@127.0.0.1:${upstreamPort}`);
          const http = await viaProxy(proxyPort, `http://127.0.0.1:${httpPort}/chained-http`);
          const https = await httpsViaProxy(
            proxyPort,
            "localhost",
            httpsPort,
            "/chained-https",
            ca.caPem,
          );
          return {
            statuses: [http.status, https.response.status],
            upstreamFlows,
            upstreamProxy: proxy.upstreamProxy(),
          };
        } finally {
          await upstream.close();
          NodeFS.rmSync(upstreamDir, { recursive: true, force: true });
        }
      });
      expect(result.statuses).toEqual([200, 200]);
      expect(result.upstreamProxy).toMatch(/^http:\/\/up-assessment:up-thread@127\.0\.0\.1:/);
      expect(result.upstreamFlows.map((flow) => [flow.scheme, new URL(flow.url).pathname])).toEqual(
        [
          ["http", "/chained-http"],
          ["https", "/chained-https"],
        ],
      );
      for (const flow of result.upstreamFlows) {
        expect(flow).toMatchObject({ assessmentId: "up-assessment", threadId: "up-thread" });
      }
      expect((yield* store.list({})).total).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );
});
