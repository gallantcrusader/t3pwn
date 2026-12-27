// oxlint-disable t3code/no-mock-soup-in-tests -- the webhook transport and secret store are doubled so deliveries are recorded without network or keychain access.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- recomputes the signature independently of the service.
import * as NodeCrypto from "node:crypto";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { AssessmentId } from "@t3tools/contracts/assessment";
import { FindingId, type FindingSummary } from "@t3tools/contracts/finding";
import {
  NOTIFICATION_MASKED_SECRET,
  type NotificationChannelUpsertInput,
} from "@t3tools/contracts/notification";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TargetAssetId } from "@t3tools/contracts/targetAsset";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NotificationEvents from "./NotificationEvents.ts";
import * as Notifications from "./NotificationService.ts";
import * as NotificationTransport from "./NotificationTransport.ts";

const projectId = ProjectId.make("project");
const otherProject = ProjectId.make("other");
const assetId = TargetAssetId.make("asset-login");

let findingCount = 0;
const finding = (overrides: Partial<FindingSummary> = {}): FindingSummary => ({
  id: FindingId.make(`finding-${++findingCount}`),
  projectId,
  threadId: null,
  turnId: null,
  severity: "high",
  title: "SQL injection in login",
  status: "open",
  createdAt: "2026-01-01T00:00:00.000Z",
  assetIds: [],
  mergedInto: null,
  duplicateCount: 0,
  ...overrides,
});

type Responder = (
  request: NotificationTransport.WebhookRequest,
) => Effect.Effect<{ readonly status: number }, NotificationTransport.NotificationTransportError>;

const makeHarness = () => {
  const requests: Array<NotificationTransport.WebhookRequest> = [];
  let respond: Responder = () => Effect.succeed({ status: 200 });
  const stored = new Map<string, Uint8Array>();
  const layer = Notifications.layer.pipe(
    Layer.provideMerge(NotificationEvents.layer),
    Layer.provide(
      Layer.mock(NotificationTransport.NotificationTransport)({
        post: (request) =>
          Effect.suspend(() => {
            requests.push(request);
            return respond(request);
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(ServerSecretStore.ServerSecretStore)({
        get: (name) => Effect.sync(() => Option.fromNullishOr(stored.get(name))),
        set: (name, value) => Effect.sync(() => void stored.set(name, value)),
        remove: (name) => Effect.sync(() => void stored.delete(name)),
      }),
    ),
    Layer.provideMerge(PlatformNodeCrypto.layer),
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  );
  return {
    requests,
    stored,
    layer,
    respondWith: (next: Responder) => {
      respond = next;
    },
  };
};

const setup = Effect.gen(function* () {
  yield* runMigrations();
  const sql = yield* SqlClient.SqlClient;
  for (const id of [projectId, otherProject]) {
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${id}, ${id}, '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
  }
  return {
    service: yield* Notifications.NotificationService,
    events: yield* NotificationEvents.NotificationEvents,
    sql,
  };
});

const webhook = (
  name: string,
  overrides: Partial<NotificationChannelUpsertInput> = {},
): NotificationChannelUpsertInput => ({
  name,
  config: { kind: "webhook", url: `https://hooks.example.com/${name}?token=abc` },
  ...overrides,
});

const deliveries = (sql: SqlClient.SqlClient) =>
  sql<{
    readonly channel: string;
    readonly status: string;
    readonly attempts: number;
    readonly nextAttemptAt: string;
    readonly lastError: string | null;
  }>`SELECT channel.name AS "channel", delivery.status, delivery.attempts,
      delivery.next_attempt_at AS "nextAttemptAt", delivery.last_error AS "lastError"
    FROM notification_deliveries AS delivery
    JOIN notification_channels AS channel ON channel.id = delivery.channel_id
    ORDER BY channel.name`;

const signBody = (secret: string, body: string) =>
  NodeCrypto.createHmac("sha256", secret).update(body).digest("hex");
const currentMillis = Clock.currentTimeMillis;

const transportError = (kind: "rejected" | "network" | "timeout", message: string) =>
  new NotificationTransport.NotificationTransportError({ kind, message });

describe("NotificationService", () => {
  it.effect("fans an event out to the enabled channels whose filters match", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const { service, events, sql } = yield* setup;
      const assessmentThread = ThreadId.make("worker-thread");
      yield* sql`INSERT INTO assessments (id, project_id, title, created_at, updated_at)
        VALUES ('assessment', ${projectId}, 'Lab', '2026-01-01', '2026-01-01')`;
      yield* sql`INSERT INTO assessment_workers (assessment_id, slot, thread_id, created_at, updated_at)
        VALUES ('assessment', 0, ${assessmentThread}, '2026-01-01', '2026-01-01')`;
      for (const channel of [
        webhook("a-everything"),
        webhook("b-high-and-up", { projectId, filters: { minSeverity: "high" } }),
        webhook("c-critical", { filters: { minSeverity: "critical" } }),
        webhook("d-asset", { filters: { assetIds: [assetId] } }),
        webhook("e-sqli", { filters: { vulnClassInclude: ["SQL"] } }),
        webhook("f-no-injection", { filters: { vulnClassExclude: ["injection"] } }),
        webhook("g-disabled", { enabled: false }),
        webhook("h-other-project", { projectId: otherProject }),
        webhook("i-assessment", { filters: { assessmentIds: ["assessment" as never] } }),
        webhook("j-fixed", { filters: { statusChanges: ["fixed"] } }),
        webhook("k-malformed", { filters: { minSeverity: "critical" } }),
      ])
        yield* service.upsertChannel(channel);
      // A row that no longer decodes counts as unfiltered rather than silently dropping events.
      yield* sql`UPDATE notification_channels SET filters_json = '{"minSeverity":"severe"'
        WHERE name = 'k-malformed'`;

      yield* events.recordFindingCreated(
        finding({ threadId: assessmentThread, assetIds: [assetId] }),
      );
      expect(yield* service.fanOutPending).toBe(7);
      expect(yield* service.fanOutPending).toBe(0);
      expect((yield* deliveries(sql)).map((row) => row.channel)).toEqual([
        "a-everything",
        "b-high-and-up",
        "d-asset",
        "e-sqli",
        "i-assessment",
        "j-fixed",
        "k-malformed",
      ]);
      const [event] = (yield* service.listEvents({ projectId })).events;
      expect(event).toMatchObject({ assessmentId: "assessment", type: "finding.created" });

      // Status changes reach only the channels that opted in to that change.
      yield* sql`DELETE FROM notification_deliveries`;
      const fixed = finding({ status: "fixed", severity: "low" });
      yield* events.recordFindingStatusChanged(fixed, { from: "open" });
      yield* events.recordFindingStatusChanged(finding({ status: "confirmed" }), { from: "open" });
      expect(yield* service.fanOutPending).toBe(1);
      expect((yield* deliveries(sql)).map((row) => row.channel)).toEqual(["j-fixed"]);
    }).pipe(Effect.provide(harness.layer));
  });
  it.effect("records approval, retest and blocked assessment events", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const { service, events, sql } = yield* setup;
      yield* sql`INSERT INTO assessments (id, project_id, title, created_at, updated_at)
        VALUES ('assessment', ${projectId}, 'Lab', '2026-01-01', '2026-01-01')`;
      yield* service.upsertChannel(webhook("all"));
      yield* events.recordApprovalPending({
        projectId,
        assessmentId: null,
        approvalId: "approval-1",
        toolName: "Bash",
      });
      yield* events.recordRetestCompleted({
        finding: finding(),
        assessmentId: null,
        retestId: "retest-1",
        verdict: "fixed",
      });
      yield* events.recordAssessmentBlocked({
        projectId,
        assessmentId: AssessmentId.make("assessment"),
        title: "Lab",
        intentId: "intent-1",
        reason: "needs credentials",
      });
      expect(yield* service.fanOutPending).toBe(3);
      const eventsList = (yield* service.listEvents({ projectId })).events;
      expect(eventsList.map((event) => event.type).toSorted()).toEqual([
        "approval.pending",
        "assessment.blocked",
        "retest.completed",
      ]);
      expect(eventsList.find((event) => event.type === "retest.completed")?.snapshot).toMatchObject(
        {
          verdict: "fixed",
          retestId: "retest-1",
        },
      );
      expect(eventsList.find((event) => event.type === "approval.pending")?.snapshot).toMatchObject(
        {
          toolName: "Bash",
          approvalId: "approval-1",
        },
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("sends a signed webhook once and records it as sent", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const { service, events, sql } = yield* setup;
      yield* service.upsertChannel(
        webhook("signed", {
          config: { kind: "webhook", url: "https://hooks.example.com/x", secret: "s3cret-value" },
        }),
      );
      yield* events.recordFindingCreated(finding());
      yield* service.fanOutPending;
      expect(yield* service.dispatchDue).toEqual({ sent: 1, retried: 0, failed: 0, skipped: 0 });
      expect(yield* service.dispatchDue).toEqual({ sent: 0, retried: 0, failed: 0, skipped: 0 });
      expect(harness.requests).toHaveLength(1);
      const [request] = harness.requests;
      const body = JSON.parse(request!.body);
      expect(body).toMatchObject({
        type: "finding.created",
        event: { projectId, severity: "high", snapshot: { title: "SQL injection in login" } },
      });
      const expected = signBody("s3cret-value", request!.body);
      expect(request!.headers["x-t3-signature"]).toBe(`sha256=${expected}`);
      expect(request!.allowLocal).toBe(false);
      expect(yield* deliveries(sql)).toMatchObject([
        { status: "sent", attempts: 1, lastError: null },
      ]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("sends Telegram and chat-bot channels with their own payloads", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const { service, events, sql } = yield* setup;
      const telegram = yield* service.upsertChannel({
        name: "tg",
        config: { kind: "telegram", chatId: "42", secret: "bot-token" },
      });
      expect(telegram.config).toMatchObject({
        kind: "telegram",
        secret: NOTIFICATION_MASKED_SECRET,
      });
      yield* service.upsertChannel({
        name: "ding",
        config: { kind: "dingtalk", url: "https://oapi.dingtalk.com/robot/send" },
      });
      yield* events.recordFindingCreated(finding());
      yield* service.fanOutPending;
      expect(yield* service.dispatchDue).toEqual({ sent: 2, retried: 0, failed: 0, skipped: 0 });
      const byBody = harness.requests.map((request) => ({
        url: request.url,
        body: JSON.parse(request.body),
      }));
      expect(byBody.find((request) => request.url.includes("telegram"))).toMatchObject({
        url: "https://api.telegram.org/botbot-token/sendMessage",
        body: { chat_id: "42" },
      });
      expect(byBody.find((request) => request.body.msgtype === "text")).toMatchObject({
        body: { msgtype: "text", text: { content: expect.any(String) } },
      });
      expect(
        harness.requests.find((request) => request.url.includes("telegram"))?.headers[
          "x-t3-signature"
        ],
      ).toBeUndefined();
      expect(yield* deliveries(sql)).toHaveLength(2);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("retries outages with backoff until the attempt limit, then fails", () => {
    const harness = makeHarness();
    harness.respondWith(() => Effect.succeed({ status: 503 }));
    return Effect.gen(function* () {
      const { service, events, sql } = yield* setup;
      yield* service.upsertChannel(webhook("flaky"));
      yield* events.recordFindingCreated(finding());
      yield* service.fanOutPending;
      for (let attempt = 1; attempt < Notifications.MAX_ATTEMPTS; attempt++) {
        expect((yield* service.dispatchDue).retried).toBe(1);
        const [row] = yield* deliveries(sql);
        expect(row).toMatchObject({ status: "pending", attempts: attempt });
        expect(Date.parse(row!.nextAttemptAt)).toBe(
          (yield* currentMillis) + Notifications.backoffMs(attempt),
        );
        // Not due yet: nothing is claimed and no attempt is spent.
        expect((yield* service.dispatchDue).retried).toBe(0);
        yield* TestClock.adjust(Notifications.backoffMs(attempt));
      }
      expect((yield* service.dispatchDue).failed).toBe(1);
      expect(yield* deliveries(sql)).toMatchObject([
        {
          status: "failed",
          attempts: Notifications.MAX_ATTEMPTS,
          lastError: "The receiver answered HTTP 503.",
        },
      ]);
      expect(harness.requests).toHaveLength(Notifications.MAX_ATTEMPTS);

      const [delivery] = (yield* service.listDeliveries({ projectId })).deliveries;
      harness.respondWith(() => Effect.succeed({ status: 204 }));
      expect(yield* service.resendDelivery({ id: delivery!.id })).toMatchObject({
        status: "pending",
        attempts: 0,
        lastError: null,
      });
      expect((yield* service.dispatchDue).sent).toBe(1);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("fails client errors and refused destinations at once, with redacted errors", () => {
    const harness = makeHarness();
    harness.respondWith((request) =>
      request.url.includes("client-error")
        ? Effect.succeed({ status: 404 })
        : request.url.includes("refused")
          ? Effect.fail(transportError("rejected", "127.0.0.1 is a loopback or link-local address"))
          : Effect.fail(
              transportError(
                "network",
                `connect ECONNRESET ${request.url} while signing with s3cret-value`,
              ),
            ),
    );
    return Effect.gen(function* () {
      const { service, events, sql } = yield* setup;
      yield* service.upsertChannel(webhook("client-error"));
      yield* service.upsertChannel(webhook("refused"));
      yield* service.upsertChannel(
        webhook("reset", {
          config: {
            kind: "webhook",
            url: "https://hooks.example.com/T000/B000/XXXX?token=abc",
            secret: "s3cret-value",
          },
        }),
      );
      yield* events.recordFindingCreated(finding());
      yield* service.fanOutPending;
      expect(yield* service.dispatchDue).toEqual({ sent: 0, retried: 1, failed: 2, skipped: 0 });
      const rows = yield* deliveries(sql);
      expect(rows.map((row) => [row.channel, row.status])).toEqual([
        ["client-error", "failed"],
        ["refused", "failed"],
        ["reset", "pending"],
      ]);
      expect(rows[2]!.lastError).toBe(
        "connect ECONNRESET https://hooks.example.com/… while signing with [redacted]",
      );
      expect(rows[2]!.lastError).not.toContain("token=abc");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "claims each delivery once across overlapping ticks and reclaims expired leases",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const { service, events, sql } = yield* setup;
        yield* service.upsertChannel(webhook("leased"));
        yield* events.recordFindingCreated(finding());
        yield* service.fanOutPending;

        const release = yield* Deferred.make<void>();
        harness.respondWith(() => Deferred.await(release).pipe(Effect.as({ status: 200 })));
        const first = yield* Effect.forkChild(service.dispatchDue);
        const second = yield* Effect.forkChild(service.dispatchDue);
        yield* Effect.yieldNow;
        yield* Deferred.succeed(release, undefined);
        const results = [yield* Fiber.join(first), yield* Fiber.join(second)];
        expect(results.map((result) => result.sent).toSorted()).toEqual([0, 1]);
        expect(harness.requests).toHaveLength(1);

        // A sender that died mid-send: its lease runs out and the next tick takes the delivery over.
        harness.respondWith(() => Effect.succeed({ status: 200 }));
        yield* sql`UPDATE notification_deliveries SET status = 'sending', attempts = 1,
        lease_until = '1970-01-01T00:00:00.000Z', next_attempt_at = '1970-01-01T00:00:00.000Z'`;
        expect((yield* service.dispatchDue).sent).toBe(1);
        expect(yield* deliveries(sql)).toMatchObject([{ status: "sent", attempts: 2 }]);

        // At the attempt limit an expired lease fails instead of sending again.
        yield* sql`UPDATE notification_deliveries SET status = 'sending', attempts = ${Notifications.MAX_ATTEMPTS},
        lease_until = '1970-01-01T00:00:00.000Z', next_attempt_at = '1970-01-01T00:00:00.000Z'`;
        expect(yield* service.dispatchDue).toEqual({ sent: 0, retried: 0, failed: 0, skipped: 0 });
        expect(yield* deliveries(sql)).toMatchObject([{ status: "failed" }]);
        expect(harness.requests).toHaveLength(2);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("holds deliveries over a channel's rate without spending attempts", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const { service, events, sql } = yield* setup;
      yield* service.upsertChannel(
        webhook("slow", {
          config: { kind: "webhook", url: "https://hooks.example.com/slow", ratePerMinute: 1 },
        }),
      );
      yield* events.recordFindingCreated(finding());
      yield* events.recordFindingCreated(finding());
      yield* service.fanOutPending;
      expect((yield* service.dispatchDue).sent).toBe(1);
      expect((yield* deliveries(sql)).map((row) => [row.status, row.attempts]).toSorted()).toEqual([
        ["pending", 0],
        ["sent", 1],
      ]);
      expect((yield* service.dispatchDue).sent).toBe(0);
      yield* TestClock.adjust("1 minute");
      expect((yield* service.dispatchDue).sent).toBe(1);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("skips deliveries whose channel was disabled after fan-out", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const { service, events, sql } = yield* setup;
      const channel = yield* service.upsertChannel(webhook("paused"));
      yield* events.recordFindingCreated(finding());
      yield* service.fanOutPending;
      yield* service.upsertChannel({ ...webhook("paused"), id: channel.id, enabled: false });
      expect((yield* service.dispatchDue).skipped).toBe(1);
      expect(yield* deliveries(sql)).toMatchObject([
        { status: "skipped", lastError: "The channel is disabled." },
      ]);
      expect(harness.requests).toEqual([]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "masks secrets, keeps them only for the same destination, and validates filters",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const { service, sql } = yield* setup;
        const url = "https://hooks.example.com/masked";
        const channel = yield* service.upsertChannel(
          webhook("masked", { config: { kind: "webhook", url, secret: "first-secret" } }),
        );
        expect(channel.config.secret).toBe(NOTIFICATION_MASKED_SECRET);
        const [row] = yield* sql<{ readonly config: string }>`
        SELECT config_json AS "config" FROM notification_channels`;
        expect(row!.config).not.toContain("first-secret");
        const secretName = `notification-channel-${channel.id}`;
        expect(new TextDecoder().decode(harness.stored.get(secretName))).toBe("first-secret");
        expect((yield* service.listChannels({ projectId })).channels[0]!.config.secret).toBe(
          NOTIFICATION_MASKED_SECRET,
        );

        const kept = yield* service.upsertChannel({
          ...webhook("renamed"),
          id: channel.id,
          config: { kind: "webhook", url, secret: NOTIFICATION_MASKED_SECRET },
        });
        expect(kept).toMatchObject({
          name: "renamed",
          config: { secret: NOTIFICATION_MASKED_SECRET },
        });
        expect(new TextDecoder().decode(harness.stored.get(secretName))).toBe("first-secret");

        const moved = yield* service
          .upsertChannel({
            ...webhook("renamed"),
            id: channel.id,
            config: {
              kind: "webhook",
              url: "https://elsewhere.example.com/hook",
              secret: NOTIFICATION_MASKED_SECRET,
            },
          })
          .pipe(Effect.flip);
        expect(moved.reason).toBe("credentials-required");

        const cleared = yield* service.upsertChannel({
          ...webhook("renamed"),
          id: channel.id,
          config: { kind: "webhook", url: "https://elsewhere.example.com/hook" },
        });
        expect(cleared.config.secret).toBeUndefined();
        expect(harness.stored.has(secretName)).toBe(false);

        const invalid = yield* service
          .upsertChannel(webhook("bad", { filters: { minSeverity: "severe" as never } }))
          .pipe(Effect.flip);
        expect(invalid.reason).toBe("invalid-config");

        yield* service.deleteChannel({ id: channel.id });
        expect((yield* service.listChannels({})).channels).toEqual([]);
      }).pipe(Effect.provide(harness.layer));
    },
  );
});

describe("NotificationTransport", () => {
  it.each([
    ["127.0.0.1", false],
    ["169.254.169.254", false],
    ["0.0.0.0", false],
    ["::1", false],
    ["fe80::1", false],
    ["::ffff:127.0.0.1", false],
    ["224.0.0.1", false],
    ["10.0.0.1", true],
    ["192.168.1.20", true],
    ["100.64.0.1", true],
    ["fd00::1", true],
    ["8.8.8.8", true],
  ])("treats %s as dialable without the local opt-in: %s", (address, dialable) => {
    expect(NotificationTransport.isDialable(address)).toBe(dialable);
  });

  it.effect("refuses loopback, link-local and malformed destinations unless allowed", () =>
    Effect.gen(function* () {
      const resolveTo = (address: string) => () => Effect.succeed([address]);
      const refused = (url: string, resolve = resolveTo("93.184.216.34")) =>
        NotificationTransport.checkDestination(url, false, resolve).pipe(
          Effect.flip,
          Effect.map((error) => error.kind),
        );
      expect(yield* refused("https://127.0.0.1/hook")).toBe("rejected");
      expect(yield* refused("http://169.254.169.254/latest/meta-data")).toBe("rejected");
      expect(yield* refused("https://[::1]/hook")).toBe("rejected");
      expect(yield* refused("https://rebind.example.com/hook", resolveTo("127.0.0.1"))).toBe(
        "rejected",
      );
      expect(yield* refused("ftp://hooks.example.com/hook")).toBe("rejected");
      expect(yield* refused("https://user:pass@hooks.example.com/hook")).toBe("rejected");
      yield* NotificationTransport.checkDestination("http://192.168.1.20/hook", false);
      yield* NotificationTransport.checkDestination(
        "https://hooks.example.com/hook",
        false,
        resolveTo("93.184.216.34"),
      );
      yield* NotificationTransport.checkDestination("http://127.0.0.1:9/hook", true);
    }),
  );

  it.effect("posts to a local receiver only with the opt-in", () =>
    Effect.gen(function* () {
      const received: Array<{ readonly body: string; readonly event: string | undefined }> = [];
      yield* HttpRouter.serve(
        HttpRouter.add(
          "POST",
          "/hook",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            received.push({ body: yield* request.text, event: request.headers["x-t3-event"] });
            return HttpServerResponse.text("ok", { status: 202 });
          }),
        ),
        { disableListenLog: true, disableLogger: true },
      ).pipe(Layer.build);
      const port = new URL(HttpServer.formatAddress((yield* HttpServer.HttpServer).address)).port;
      const transport = Context.get(
        yield* Layer.build(NotificationTransport.layer),
        NotificationTransport.NotificationTransport,
      );
      const request = {
        url: `http://127.0.0.1:${port}/hook`,
        body: '{"type":"notification.test"}',
        headers: { "x-t3-event": "notification.test" },
      };
      expect(yield* transport.post({ ...request, allowLocal: true })).toEqual({ status: 202 });
      expect(received).toEqual([{ body: request.body, event: "notification.test" }]);
      const refused = yield* transport.post({ ...request, allowLocal: false }).pipe(Effect.flip);
      expect(refused.kind).toBe("rejected");
      expect(received).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );
});
