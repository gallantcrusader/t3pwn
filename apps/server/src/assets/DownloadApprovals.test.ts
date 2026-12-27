import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT } from "../auth/EnvironmentAuth.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DownloadApprovals from "./DownloadApprovals.ts";

const layer = DownloadApprovals.layer.pipe(
  Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest()),
);

const session = (
  id: string,
  subject = "one-time-token",
  extra: { readonly proofKeyThumbprint?: string; readonly local?: boolean } = {},
) => ({ sessionId: AuthSessionId.make(id), subject, local: false, ...extra });

const issued = (fileName: string, identity = "1:1", token = "first") => ({
  url: { relativeUrl: `/api/assets/${token}.sig/${fileName}`, expiresAt: 60 * 60_000 },
  filePath: `/host/build/${fileName}`,
  fileName,
  byteLength: 42,
  identity,
});

// The transport pulls the next event only once the client acknowledges the last one.
const watch = <A, E>(stream: Stream.Stream<A, E>, acknowledge: Effect.Effect<void> = Effect.void) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<A>();
    const fiber = yield* stream.pipe(
      Stream.runForEach((event) => Effect.andThen(Queue.offer(events, event), acknowledge)),
      Effect.forkScoped,
    );
    return { next: Queue.take(events), fiber };
  });

describe("DownloadApprovals", () => {
  it.effect("asks another principal, never the requester, and remembers the approval", () =>
    Effect.gen(function* () {
      const approvals = yield* DownloadApprovals.DownloadApprovals;
      const phone = session("phone", "cloud-connect", { proofKeyThumbprint: "phone-key" });
      const phoneNextHour = session("phone-2", "cloud-connect", {
        proofKeyThumbprint: "phone-key",
      });
      const laptop = session("laptop");
      const build = issued("app.ipa");
      const ask = (issue: ReturnType<typeof issued>) =>
        approvals.request({
          requester: phone,
          label: Effect.succeed(`  Pixel\n8 ${"x".repeat(200)}`),
          issue: Effect.succeed(issue),
        });

      expect(yield* approvals.direct(phone)).toBe(false);
      const approver = yield* watch(approvals.subscribe(laptop));
      expect(yield* approver.next).toEqual({ type: "snapshot", requests: [] });

      const requester = yield* watch(ask(build));
      expect(yield* requester.next).toEqual({ type: "pending" });
      const upsert = yield* approver.next;
      if (upsert.type !== "upsert") throw new Error("Expected the request to be published");
      expect(upsert.request).toEqual({
        requestId: upsert.request.requestId,
        requesterLabel: `Pixel 8 ${"x".repeat(72)}`,
        fileName: "app.ipa",
        path: "/host/build/app.ipa",
        byteLength: 42,
      });
      const { requestId } = upsert.request;
      expect(yield* approvals.subscribe(session("tablet")).pipe(Stream.runHead)).toMatchObject({
        value: { type: "snapshot", requests: [{ requestId }] },
      });
      expect(yield* approvals.subscribe(phoneNextHour).pipe(Stream.runHead)).toMatchObject({
        value: { type: "snapshot", requests: [] },
      });

      for (const decider of [phone, phoneNextHour]) {
        expect(
          yield* approvals.decide({ requestId, decision: "approve", decider }).pipe(Effect.flip),
        ).toMatchObject({ reason: "own_request" });
      }
      yield* approvals.decide({ requestId, decision: "approve", decider: laptop });
      expect(yield* requester.next).toEqual({
        type: "approved",
        relativeUrl: build.url.relativeUrl,
        expiresAt: build.url.expiresAt,
        fileName: "app.ipa",
        byteLength: 42,
      });
      expect(yield* approver.next).toEqual({ type: "removed", requestId });
      expect(
        yield* approvals
          .decide({ requestId, decision: "deny", decider: session("tablet") })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "not_found" });

      // The same file again is the same link, on the device's next session too, and asks nobody.
      expect(
        yield* Stream.runCollect(
          approvals.request({
            requester: phoneNextHour,
            label: Effect.succeed("Pixel 8"),
            issue: Effect.succeed(issued("app.ipa", "1:1", "second")),
          }),
        ),
      ).toEqual([{ type: "approved", ...build.url, fileName: "app.ipa", byteLength: 42 }]);
      // A rebuilt file is a different file. Its ask is the next thing an approver hears.
      const rebuilt = yield* watch(ask(issued("app.ipa", "1:2", "third")));
      expect(yield* rebuilt.next).toEqual({ type: "pending" });
      expect(yield* approver.next).toMatchObject({
        type: "upsert",
        request: { requesterLabel: `Pixel 8 ${"x".repeat(72)}` },
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("asks only sessions that are not the host's own, and only while required", () =>
    Effect.gen(function* () {
      const approvals = yield* DownloadApprovals.DownloadApprovals;
      const settings = yield* ServerSettings.ServerSettingsService;
      const desktop = session("desktop", "desktop-bootstrap");
      const startupHere = session("browser", INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT, {
        local: true,
      });
      const startupElsewhere = session("qr-phone", INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT);
      const paired = session("paired");
      // One file per ask, so an approver's event names the ask it came from.
      const ask = (requester: ReturnType<typeof session>, fileName: string) =>
        approvals.request({
          requester,
          label: Effect.succeed("Device"),
          issue: Effect.succeed(issued(fileName)),
        });
      const approvedAtOnce = (fileName: string) => [
        { type: "approved", ...issued(fileName).url, fileName, byteLength: 42 },
      ];

      const approver = yield* watch(approvals.subscribe(session("laptop")));
      expect(yield* approver.next).toEqual({ type: "snapshot", requests: [] });

      for (const [host, fileName] of [
        [desktop, "desktop.ipa"],
        [startupHere, "here.ipa"],
      ] as const) {
        expect(yield* approvals.direct(host)).toBe(true);
        expect(yield* Stream.runCollect(ask(host, fileName))).toEqual(approvedAtOnce(fileName));
      }
      // The startup link opened on another device asks, and is the first thing an approver hears.
      expect(yield* approvals.direct(startupElsewhere)).toBe(false);
      const asking = yield* watch(ask(startupElsewhere, "elsewhere.ipa"));
      expect(yield* asking.next).toEqual({ type: "pending" });
      const upsert = yield* approver.next;
      if (upsert.type !== "upsert") throw new Error("Expected the request to be published");
      expect(upsert.request.fileName).toBe("elsewhere.ipa");
      yield* Fiber.interrupt(asking.fiber);
      expect(yield* approver.next).toEqual({
        type: "removed",
        requestId: upsert.request.requestId,
      });

      yield* settings.updateSettings({ requireDownloadApproval: false });
      expect(yield* approvals.direct(paired)).toBe(true);
      expect(yield* Stream.runCollect(ask(paired, "off.ipa"))).toEqual(approvedAtOnce("off.ipa"));
      yield* settings.updateSettings({ requireDownloadApproval: true });
      const askingAgain = yield* watch(ask(paired, "paired.ipa"));
      expect(yield* askingAgain.next).toEqual({ type: "pending" });
      expect(yield* approver.next).toMatchObject({
        type: "upsert",
        request: { fileName: "paired.ipa" },
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("ends a request when it is withdrawn, times out, or is no longer required", () =>
    Effect.gen(function* () {
      const approvals = yield* DownloadApprovals.DownloadApprovals;
      const settings = yield* ServerSettings.ServerSettingsService;
      const laptop = session("laptop");
      const approver = yield* watch(approvals.subscribe(laptop));
      expect(yield* approver.next).toEqual({ type: "snapshot", requests: [] });
      const ask = (fileName: string, acknowledge?: Effect.Effect<void>) =>
        Effect.gen(function* () {
          const requester = yield* watch(
            approvals.request({
              requester: session("phone"),
              label: Effect.succeed("Phone"),
              issue: Effect.succeed(issued(fileName)),
            }),
            acknowledge,
          );
          expect(yield* requester.next).toEqual({ type: "pending" });
          const upsert = yield* approver.next;
          if (upsert.type !== "upsert") throw new Error("Expected the request to be published");
          return { ...requester, requestId: upsert.request.requestId };
        });

      const withdrawn = yield* ask("withdrawn.zip");
      yield* Fiber.interrupt(withdrawn.fiber);
      expect(yield* approver.next).toEqual({ type: "removed", requestId: withdrawn.requestId });

      const expired = yield* ask("expired.zip");
      yield* TestClock.adjust("5 minutes");
      expect(yield* expired.next).toEqual({ type: "expired" });
      expect(yield* approver.next).toEqual({ type: "removed", requestId: expired.requestId });
      expect(
        yield* approvals
          .decide({ requestId: expired.requestId, decision: "approve", decider: laptop })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "not_found" });

      // A requester that stops reading after `pending` does not keep its request in front of anyone.
      const newApprover = approvals.subscribe(session("tablet")).pipe(Stream.runHead);
      const unread = yield* ask("unread.zip", Effect.never);
      yield* TestClock.adjust("5 minutes");
      expect(yield* approver.next).toEqual({ type: "removed", requestId: unread.requestId });
      expect(yield* newApprover).toMatchObject({ value: { type: "snapshot", requests: [] } });
      const unheard = yield* ask("unheard.zip", Effect.never);
      yield* approvals.decide({ requestId: unheard.requestId, decision: "deny", decider: laptop });
      expect(yield* approver.next).toEqual({ type: "removed", requestId: unheard.requestId });
      expect(yield* newApprover).toMatchObject({ value: { type: "snapshot", requests: [] } });

      const released = yield* ask("released.zip");
      yield* settings.updateSettings({ requireDownloadApproval: false });
      expect(yield* released.next).toMatchObject({
        type: "approved",
        relativeUrl: "/api/assets/first.sig/released.zip",
      });
      expect(yield* approver.next).toEqual({ type: "removed", requestId: released.requestId });
    }).pipe(Effect.provide(layer)),
  );
});
