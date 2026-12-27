import * as NodeDns from "node:dns";
import * as NodeNet from "node:net";

import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

export class NotificationTransportError extends Schema.TaggedError<NotificationTransportError>()(
  "NotificationTransportError",
  {
    /** `rejected` is a destination the guard refuses; retrying cannot help. */
    kind: Schema.Literals(["rejected", "network", "timeout"]),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface WebhookRequest {
  readonly url: string;
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Permits loopback and link-local destinations. */
  readonly allowLocal: boolean;
}

export class NotificationTransport extends Context.Service<
  NotificationTransport,
  {
    readonly post: (
      request: WebhookRequest,
    ) => Effect.Effect<{ readonly status: number }, NotificationTransportError>;
  }
>()("t3/notifications/NotificationTransport") {}

// Private networks (RFC 1918, CGNAT/tailnet, ULA) stay reachable: self-hosted receivers live
// there. Loopback, link-local (cloud metadata), unspecified and multicast need an opt-in.
const localOnly = new NodeNet.BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  localOnly.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  localOnly.addSubnet(network, prefix, "ipv6");
}

/** Whether a resolved address may receive a notification without the local opt-in. */
export const isDialable = (address: string): boolean => {
  const family = NodeNet.isIP(address);
  if (family === 0) return false;
  return !localOnly.check(address, family === 4 ? "ipv4" : "ipv6");
};

const hostOf = (url: URL) => url.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();

const resolveAll = (host: string) =>
  Effect.callback<ReadonlyArray<NodeDns.LookupAddress>, Error>((resume) => {
    NodeDns.lookup(host, { all: true }, (error, addresses) =>
      resume(error === null ? Effect.succeed(addresses) : Effect.fail(error)),
    );
  });

const rejected = (message: string) => new NotificationTransportError({ kind: "rejected", message });

/** Checks a destination before dialing. IP literals skip the connect-time lookup, so this is the only check they get. */
export const checkDestination = Effect.fn("NotificationTransport.checkDestination")(function* (
  raw: string,
  allowLocal: boolean,
  resolve: (host: string) => Effect.Effect<ReadonlyArray<string>, Error> = (host) =>
    resolveAll(host).pipe(Effect.map((all) => all.map((entry) => entry.address))),
) {
  const url = yield* Effect.try({
    try: () => new URL(raw),
    catch: () => rejected("The webhook URL is not valid."),
  });
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return yield* rejected("The webhook URL must use http or https.");
  if (url.username !== "" || url.password !== "")
    return yield* rejected("The webhook URL must not carry credentials.");
  if (allowLocal) return url;
  const host = hostOf(url);
  const addresses =
    NodeNet.isIP(host) !== 0
      ? [host]
      : yield* resolve(host).pipe(
          Effect.timeout("5 seconds"),
          Effect.mapError(
            (cause) =>
              new NotificationTransportError({
                kind: "network",
                message: `${host} could not be resolved`,
                cause,
              }),
          ),
        );
  if (addresses.length === 0 || !addresses.every(isDialable))
    return yield* rejected(`${host} is a loopback or link-local address`);
  return url;
});

// The client resolves again as it connects and refuses the same addresses, so DNS rebinding
// between the check and the dial cannot reach them. Node's client never follows redirects.
const guardedLookup: NodeNet.LookupFunction = (hostname, options, callback) => {
  NodeDns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error !== null) return callback(error, "");
    if (addresses.length === 0 || !addresses.every((entry) => isDialable(entry.address))) {
      return callback(
        Object.assign(new Error(`${hostname} is a loopback or link-local address`), {
          code: "ECONNREFUSED",
        }),
        "",
      );
    }
    if (options.all === true) return callback(null, addresses);
    const [first] = addresses;
    return callback(null, first!.address, first!.family);
  });
};

const REQUEST_TIMEOUT = "10 seconds";

const make = Effect.gen(function* () {
  const guarded = yield* HttpClient.HttpClient.pipe(
    Effect.provide(NodeHttpClient.layerNodeHttpOptions({ lookup: guardedLookup })),
  );
  const open = yield* HttpClient.HttpClient.pipe(
    Effect.provide(NodeHttpClient.layerNodeHttpOptions()),
  );
  const post = Effect.fn("NotificationTransport.post")(function* (request: WebhookRequest) {
    const url = yield* checkDestination(request.url, request.allowLocal);
    const client = request.allowLocal ? open : guarded;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const response = yield* client.execute(
          HttpClientRequest.post(url).pipe(
            HttpClientRequest.setHeaders(request.headers),
            HttpClientRequest.bodyText(request.body, "application/json"),
          ),
        );
        yield* Effect.ignore(response.arrayBuffer);
        return { status: response.status };
      }),
    ).pipe(
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new NotificationTransportError({ kind: "timeout", message: "The request timed out." }),
          ),
      }),
      Effect.catchTags({
        HttpClientError: (error) =>
          Effect.fail(
            new NotificationTransportError({
              kind: "network",
              message: String(error.reason.cause ?? error.message),
            }),
          ),
      }),
    );
  });
  return NotificationTransport.of({ post });
});

export const layer = Layer.effect(NotificationTransport, make);
