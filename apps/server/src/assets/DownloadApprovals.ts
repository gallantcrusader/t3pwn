/**
 * Asks before a host file leaves the app. A session other than the host's own requests a
 * download, and a different principal approves it. All of it lives in memory: a request cannot
 * outlive its socket, so a restart has nothing to recover.
 */
import {
  type AssetCreateUrlResult,
  AssetDownloadDecisionError,
  type AssetDownloadDecisionInput,
  type AssetDownloadRequest,
  type AssetDownloadRequestEvent,
  type AssetDownloadRequestsEvent,
  AssetDownloadTooManyRequestsError,
} from "@t3tools/contracts/assets";
import { type AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import { INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT } from "../auth/EnvironmentAuth.ts";
import * as ServerSettings from "../serverSettings.ts";

const DOWNLOAD_REQUEST_TTL = Duration.minutes(5);
const ASK_WINDOW_MS = 5 * 60_000;
const MAX_PENDING_PER_PRINCIPAL = 3;
const MAX_PENDING_TOTAL = 32;
const MAX_ASKS_PER_PRINCIPAL = 10;
const REQUESTER_LABEL_MAX_LENGTH = 80;

// Only the server and the host's OS account can set a session's subject. The desktop reaches its
// own backend on any route; a startup link or dev credential is the host's only from this machine.
const HOST_SUBJECT = "desktop-bootstrap";
const LOCAL_HOST_SUBJECTS: ReadonlySet<string> = new Set([
  INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
  "reusable-dev-token",
  "reusable-dev-token-child",
]);

interface Caller {
  readonly sessionId: AuthSessionId;
  readonly subject: string;
  readonly proofKeyThumbprint?: string | undefined;
  /** The socket's peer is this machine: loopback, not proxied. */
  readonly local: boolean;
}

interface IssuedDownload {
  readonly url: AssetCreateUrlResult;
  /** Canonical absolute path. */
  readonly filePath: string;
  readonly fileName: string;
  readonly byteLength: number;
  /** `device:inode`, so a rebuilt file is a different file. */
  readonly identity: string;
}

type Settlement =
  | { readonly outcome: "approved" | "denied"; readonly deciderSessionId: AuthSessionId }
  | { readonly outcome: "expired" | "released" };

interface PendingRequest {
  readonly request: AssetDownloadRequest;
  readonly principal: string;
  readonly requesterSessionId: AuthSessionId;
  readonly issued: IssuedDownload;
  readonly settlement: Deferred.Deferred<Settlement>;
}

/** A T3 Connect device opens a new session every hour; its key is what stays the same. */
const principalOf = (caller: Caller) => caller.proofKeyThumbprint ?? caller.sessionId;

const grantKey = (principal: string, issued: IssuedDownload) =>
  JSON.stringify([principal, issued.filePath, issued.identity]);

// The label is whatever the device reported at sign-in, with no length limit on the wire.
const clampLabel = (label: string) =>
  Array.from(label.replace(/[\p{Cc}\s]+/gu, " ").trim())
    .slice(0, REQUESTER_LABEL_MAX_LENGTH)
    .join("")
    .trim() || "Unnamed device";

const approved = (url: AssetCreateUrlResult, issued: IssuedDownload) =>
  ({
    type: "approved",
    relativeUrl: url.relativeUrl,
    expiresAt: url.expiresAt,
    fileName: issued.fileName,
    byteLength: issued.byteLength,
  }) satisfies AssetDownloadRequestEvent;

export class DownloadApprovals extends Context.Service<
  DownloadApprovals,
  {
    /** Whether `caller` may be given a download-disposition URL without asking. */
    readonly direct: (caller: Caller) => Effect.Effect<boolean>;
    /** One ask. Ends after `approved`, `denied` or `expired`; ending the stream early withdraws it. */
    readonly request: <E, R>(input: {
      readonly requester: Caller;
      readonly label: Effect.Effect<string>;
      /** Mints the URL and reports the file it names. Runs before anyone is asked. */
      readonly issue: Effect.Effect<IssuedDownload, E, R>;
    }) => Stream.Stream<AssetDownloadRequestEvent, E | AssetDownloadTooManyRequestsError, R>;
    /** Pending requests other principals made, then one event per change. */
    readonly subscribe: (caller: Caller) => Stream.Stream<AssetDownloadRequestsEvent>;
    readonly decide: (
      input: AssetDownloadDecisionInput & { readonly decider: Caller },
    ) => Effect.Effect<void, AssetDownloadDecisionError>;
  }
>()("t3/assets/DownloadApprovals") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const changes = yield* PubSub.unbounded<{
    readonly principal: string;
    readonly event: Exclude<AssetDownloadRequestsEvent, { readonly type: "snapshot" }>;
  }>();
  const pending = new Map<string, PendingRequest>();
  /** The URL an approval released, kept so the same file does not ask again while it is valid. */
  const grants = new Map<string, AssetCreateUrlResult>();
  const asks = new Map<string, ReadonlyArray<number>>();

  const prune = (now: number) => {
    for (const [key, url] of grants) {
      if (url.expiresAt <= now) grants.delete(key);
    }
    for (const [principal, times] of asks) {
      const recent = times.filter((time) => time > now - ASK_WINDOW_MS);
      if (recent.length === 0) asks.delete(principal);
      else asks.set(principal, recent);
    }
  };

  // An unreadable setting counts as on.
  const required = settings.getSettings.pipe(
    Effect.map((current) => current.requireDownloadApproval),
    Effect.orElseSucceed(() => true),
  );

  const direct: DownloadApprovals["Service"]["direct"] = Effect.fn("DownloadApprovals.direct")(
    function* (caller) {
      if (caller.subject === HOST_SUBJECT) return true;
      if (caller.local && LOCAL_HOST_SUBJECTS.has(caller.subject)) return true;
      return !(yield* required);
    },
  );

  // Whoever takes the entry out of `pending` ends the request, so a decision, the time limit, the
  // setting and the end of the stream cannot disagree, and approvers hear `removed` once. It does
  // not wait for the requester's stream: a socket that stops reading would hold the prompt open.
  const end = (entry: PendingRequest, settlement?: Settlement) =>
    Effect.suspend(() => {
      if (!pending.delete(entry.request.requestId)) return Effect.succeed(false);
      if (settlement !== undefined) {
        Deferred.doneUnsafe(entry.settlement, Effect.succeed(settlement));
      }
      return PubSub.publish(changes, {
        principal: entry.principal,
        event: { type: "removed", requestId: entry.request.requestId },
      }).pipe(
        Effect.andThen(
          Effect.logInfo("Download request settled", {
            outcome: settlement?.outcome ?? "withdrawn",
            requesterSessionId: entry.requesterSessionId,
            ...(settlement !== undefined && "deciderSessionId" in settlement
              ? { deciderSessionId: settlement.deciderSessionId }
              : {}),
            filePath: entry.issued.filePath,
            byteLength: entry.issued.byteLength,
          }),
        ),
        Effect.as(true),
      );
    }).pipe(Effect.uninterruptible);

  const register = (input: {
    readonly requester: Caller;
    readonly requesterLabel: string;
    readonly issued: IssuedDownload;
    readonly now: number;
  }) =>
    Effect.acquireRelease(
      Effect.suspend(() => {
        const principal = principalOf(input.requester);
        const recent = asks.get(principal) ?? [];
        let own = 0;
        for (const entry of pending.values()) {
          if (entry.principal === principal) own++;
        }
        if (
          own >= MAX_PENDING_PER_PRINCIPAL ||
          pending.size >= MAX_PENDING_TOTAL ||
          recent.length >= MAX_ASKS_PER_PRINCIPAL
        ) {
          return Effect.fail(new AssetDownloadTooManyRequestsError({}));
        }
        const entry: PendingRequest = {
          request: {
            requestId: SecureRandom.uuidV4Unsafe(),
            requesterLabel: input.requesterLabel,
            fileName: input.issued.fileName,
            path: input.issued.filePath,
            byteLength: input.issued.byteLength,
          },
          principal,
          requesterSessionId: input.requester.sessionId,
          issued: input.issued,
          settlement: Deferred.makeUnsafe(),
        };
        pending.set(entry.request.requestId, entry);
        asks.set(principal, [...recent, input.now]);
        return Effect.as(
          PubSub.publish(changes, {
            principal,
            event: { type: "upsert", request: entry.request },
          }),
          entry,
        );
      }),
      // Runs however the stream ends, and withdraws a request that Cancel, a lost socket or a
      // revoked session ended before anything settled it.
      (entry) => end(entry),
    );

  const request: DownloadApprovals["Service"]["request"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribed before the requirement is read, so turning it off meanwhile is not missed.
        const settingsChanges = yield* settings.subscribeChanges;
        const issued = yield* input.issue;
        if (yield* direct(input.requester)) return Stream.make(approved(issued.url, issued));

        const now = yield* Clock.currentTimeMillis;
        prune(now);
        const grant = grants.get(grantKey(principalOf(input.requester), issued));
        if (grant !== undefined) return Stream.make(approved(grant, issued));

        const entry = yield* register({
          requester: input.requester,
          requesterLabel: clampLabel(yield* input.label),
          issued,
          now,
        });
        yield* Effect.sleep(DOWNLOAD_REQUEST_TTL).pipe(
          Effect.andThen(end(entry, { outcome: "expired" })),
          Effect.forkScoped,
        );
        yield* settingsChanges.pipe(
          Stream.filter((next) => !next.requireDownloadApproval),
          Stream.take(1),
          Stream.runForEach(() => end(entry, { outcome: "released" })),
          Effect.forkScoped,
        );
        return Stream.concat(
          Stream.make({ type: "pending" } satisfies AssetDownloadRequestEvent),
          Stream.fromEffect(
            Effect.map(Deferred.await(entry.settlement), (settlement) =>
              settlement.outcome === "approved" || settlement.outcome === "released"
                ? approved(issued.url, issued)
                : ({ type: settlement.outcome } satisfies AssetDownloadRequestEvent),
            ),
          ),
        );
      }).pipe(Effect.withSpan("DownloadApprovals.request")),
    );

  const subscribe: DownloadApprovals["Service"]["subscribe"] = (caller) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const principal = principalOf(caller);
        // Subscribe before reading, so a request made meanwhile is buffered rather than lost.
        const subscription = yield* PubSub.subscribe(changes);
        const requests = Array.from(pending.values())
          .filter((entry) => entry.principal !== principal)
          .map((entry) => entry.request);
        return Stream.concat(
          Stream.make({ type: "snapshot", requests } satisfies AssetDownloadRequestsEvent),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((change) => change.principal !== principal),
            Stream.map((change) => change.event),
          ),
        );
      }),
    );

  const decide: DownloadApprovals["Service"]["decide"] = Effect.fn("DownloadApprovals.decide")(
    function* (input) {
      const entry = pending.get(input.requestId);
      if (entry === undefined) {
        return yield* new AssetDownloadDecisionError({ reason: "not_found" });
      }
      if (entry.principal === principalOf(input.decider)) {
        return yield* new AssetDownloadDecisionError({ reason: "own_request" });
      }
      const approve = input.decision === "approve";
      const won = yield* end(entry, {
        outcome: approve ? "approved" : "denied",
        deciderSessionId: input.decider.sessionId,
      });
      if (!won) return yield* new AssetDownloadDecisionError({ reason: "not_found" });
      if (approve) grants.set(grantKey(entry.principal, entry.issued), entry.issued.url);
    },
  );

  return DownloadApprovals.of({ direct, request, subscribe, decide });
});

export const layer = Layer.effect(DownloadApprovals, make);
