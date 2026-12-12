// @effect-diagnostics nodeBuiltinImport:off - the proxy worker is plain Node; Effect stays on the main thread.
import * as NodeWorkerThreads from "node:worker_threads";

import { loadOrCreateTrafficCa } from "./TrafficCa.ts";
import {
  createTrafficProxy,
  type TrafficPassthroughEntry,
  type TrafficProxyCore,
  type TrafficProxyCounters,
} from "./TrafficProxyCore.ts";
import { TrafficWriter, type TrafficWriterStats } from "./TrafficWriter.ts";

export interface TrafficProxyWorkerData {
  readonly databasePath: string;
  readonly blobsDir: string;
  readonly caDir?: string | undefined;
  readonly caCertPath: string;
  readonly caKeyPath: string;
  readonly caBundlePath: string;
  readonly upstreamProxy?: string | null | undefined;
  readonly verifyUpstream?: boolean | undefined;
}

export type TrafficProxyWorkerRequest =
  | { readonly type: "status"; readonly id: number }
  | { readonly type: "setUpstream"; readonly id: number; readonly url: string | null }
  | { readonly type: "clearPassthrough"; readonly id: number; readonly hostPort?: string }
  | { readonly type: "stop"; readonly id: number };

export interface TrafficProxyWorkerStatus {
  readonly port: number;
  readonly upstreamProxy: string | null;
  readonly counters: TrafficProxyCounters;
  readonly writer: TrafficWriterStats;
  readonly passthrough: ReadonlyArray<TrafficPassthroughEntry>;
}

export type TrafficProxyWorkerMessage =
  | {
      readonly type: "ready";
      readonly port: number;
      readonly caFingerprint: string;
      readonly caCertPath: string;
      readonly caBundlePath: string;
      readonly caReplacedReason: string | null;
    }
  | { readonly type: "error"; readonly message: string }
  | {
      readonly type: "reply";
      readonly id: number;
      readonly ok: true;
      readonly status?: TrafficProxyWorkerStatus;
    }
  | { readonly type: "reply"; readonly id: number; readonly ok: false; readonly error: string };

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const main = async (port: NodeWorkerThreads.MessagePort, data: TrafficProxyWorkerData) => {
  const post = (message: TrafficProxyWorkerMessage) => port.postMessage(message);
  let writer: TrafficWriter | null = null;
  let proxy: TrafficProxyCore | null = null;
  let listenPort = 0;
  try {
    writer = new TrafficWriter(data.databasePath, data.blobsDir);
    writer.open();
    const ca = await loadOrCreateTrafficCa({
      trafficCaCertPath: data.caCertPath,
      trafficCaKeyPath: data.caKeyPath,
      trafficCaBundlePath: data.caBundlePath,
    });
    proxy = createTrafficProxy({
      ca,
      writer,
      upstreamProxy: data.upstreamProxy ?? null,
      verifyUpstream: data.verifyUpstream ?? false,
    });
    listenPort = await proxy.listen(0, "127.0.0.1");
    post({
      type: "ready",
      port: listenPort,
      caFingerprint: ca.fingerprint,
      caCertPath: ca.certPath,
      caBundlePath: ca.bundlePath,
      caReplacedReason: ca.replacedReason,
    });
  } catch (error) {
    await proxy?.close().catch(() => undefined);
    writer?.close();
    post({ type: "error", message: messageOf(error) });
    port.close();
    return;
  }

  const running = proxy;
  const openWriter = writer;
  const status = (): TrafficProxyWorkerStatus => ({
    port: listenPort,
    upstreamProxy: running.upstreamProxy(),
    counters: running.stats(),
    writer: openWriter.counters(),
    passthrough: running.passthrough(),
  });

  port.on("message", async (request: TrafficProxyWorkerRequest) => {
    try {
      switch (request.type) {
        case "status":
          post({ type: "reply", id: request.id, ok: true, status: status() });
          return;
        case "setUpstream":
          running.setUpstreamProxy(request.url);
          post({ type: "reply", id: request.id, ok: true, status: status() });
          return;
        case "clearPassthrough":
          running.clearPassthrough(request.hostPort);
          post({ type: "reply", id: request.id, ok: true, status: status() });
          return;
        case "stop":
          await running.close();
          openWriter.close();
          post({ type: "reply", id: request.id, ok: true });
          port.close();
          return;
      }
    } catch (error) {
      post({ type: "reply", id: request.id, ok: false, error: messageOf(error) });
    }
  });
};

const parentPort = NodeWorkerThreads.parentPort;
if (parentPort !== null) {
  void main(parentPort, NodeWorkerThreads.workerData as TrafficProxyWorkerData);
}
