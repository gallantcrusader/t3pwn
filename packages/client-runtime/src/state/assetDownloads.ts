import {
  AssetDownloadDecisionError,
  AssetDownloadTooManyRequestsError,
  AssetWorkspaceAssetNotFoundError,
  type AssetDownloadRequest,
  type AssetDownloadRequestsEvent,
  type AssetDownloadResource,
} from "@t3tools/contracts/assets";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { requiredScopesForServerSettingsPatch } from "@t3tools/contracts/settings";
import { sessionGrantsScope } from "@t3tools/contracts/auth";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ServerConfig } from "@t3tools/contracts/server";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { fileBasename } from "@t3tools/shared/path";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource, msg, type M } from "gt-i18n";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { errorDisplayMessage, thrownErrorMessage } from "../errors/translatable.ts";
import { isLostTransportCause, request, runStream } from "../rpc/client.ts";
import {
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  type AtomCommandResult,
} from "./runtime.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

/** A signed asset URL that serves the file with the download disposition. */
export interface DownloadGrant {
  readonly relativeUrl: string;
  readonly expiresAt: number;
  readonly fileName: string;
  /** Absent when a server without `downloadApproval` minted the URL. */
  readonly byteLength?: number;
}

export interface ActiveDownload {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly fileName: string;
  /** `waiting`: someone on another session has to approve. */
  readonly phase: "transferring" | "waiting";
  /** Withdraws the request, or aborts the transfer. */
  readonly cancel: () => void;
}

interface DownloadInput {
  readonly resource: AssetDownloadResource;
  readonly fileName: string;
  /**
   * Fetches the granted URL and hands the file to the platform. It outlives the view that
   * started the download, so it must not depend on a mounted component. The download stays
   * active until it resolves: resolve once the bytes are held, not when a share sheet closes.
   */
  readonly save: (grant: DownloadGrant, signal: AbortSignal) => Promise<void>;
}

/** `disconnected`: the connection ended before the request was answered. */
class AssetDownloadRefusedError extends Schema.TaggedError<AssetDownloadRefusedError>()(
  "AssetDownloadRefusedError",
  { reason: Schema.Literals(["denied", "expired", "disconnected"]) },
) {
  override get message(): string {
    return `Download request ${this.reason}.`;
  }
}

class AssetDownloadSaveError extends Schema.TaggedError<AssetDownloadSaveError>()(
  "AssetDownloadSaveError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not save the downloaded file.";
  }
}

const isRefused = Schema.is(AssetDownloadRefusedError);
const isSaveError = Schema.is(AssetDownloadSaveError);
const isTooManyRequests = Schema.is(AssetDownloadTooManyRequestsError);
const isNotFound = Schema.is(AssetWorkspaceAssetNotFoundError);
const isDecisionError = Schema.is(AssetDownloadDecisionError);

const NO_REQUESTS: ReadonlyArray<AssetDownloadRequest> = [];

function applyDownloadRequestsEvent(
  requests: ReadonlyArray<AssetDownloadRequest>,
  event: AssetDownloadRequestsEvent,
): ReadonlyArray<AssetDownloadRequest> {
  switch (event.type) {
    case "snapshot":
      return event.requests;
    case "upsert":
      return requests.some((held) => held.requestId === event.request.requestId)
        ? requests.map((held) =>
            held.requestId === event.request.requestId ? event.request : held,
          )
        : [...requests, event.request];
    case "removed":
      return requests.some((held) => held.requestId === event.requestId)
        ? requests.filter((held) => held.requestId !== event.requestId)
        : requests;
  }
}

// One key whatever order a caller wrote the resource's fields in.
const resourceKey = (resource: AssetDownloadResource) =>
  resource._tag === "media-file"
    ? [resource._tag, resource.threadId, resource.path]
    : [resource._tag, resource.cwd, resource.path];

let lastDownloadId = 0;

export function createAssetDownloadState<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options: {
    /** Read for the `downloadApproval` capability: a server without it mints with `assets.createUrl`. */
    readonly serverConfigValueAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ServerConfig | null>;
  },
) {
  const entries = Atom.make<ReadonlyArray<ActiveDownload>>([]).pipe(
    Atom.keepAlive,
    Atom.withLabel("environment-data:assets:downloads-active"),
  );
  const active: Atom.Atom<ReadonlyArray<ActiveDownload>> = entries;
  const available = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(options.serverConfigValueAtom(environmentId))?.environment.capabilities
          .downloadApproval === true,
    ),
  );
  const requestsStream = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:assets:download-requests",
    tag: WS_METHODS.assetsSubscribeDownloadRequests,
    transform: (events) =>
      Stream.merge(
        events,
        // Losing the session empties the list: its requests may be gone before the next snapshot.
        // A direct swap to a new session keeps it, so a prompt on screen does not close and reopen.
        Stream.unwrap(
          EnvironmentSupervisor.EnvironmentSupervisor.pipe(
            Effect.map((supervisor) => SubscriptionRef.changes(supervisor.session)),
          ),
        ).pipe(
          Stream.filter(Option.isNone),
          Stream.map((): AssetDownloadRequestsEvent => ({
            type: "snapshot",
            requests: NO_REQUESTS,
          })),
        ),
      ).pipe(
        Stream.mapAccum(
          () => NO_REQUESTS,
          (requests, event) => {
            const next = applyDownloadRequestsEvent(requests, event);
            return [next, next === requests ? [] : [next]] as const;
          },
        ),
      ),
  });
  // Reading this opens the environment's request stream, which the server grants only to a
  // session that may decide: read it only where `decide.permissionAtom` is true.
  const pending = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyArray<AssetDownloadRequest> =>
      get(available(environmentId))
        ? AsyncResult.getOrElse(
            get(requestsStream({ environmentId, input: {} })),
            () => NO_REQUESTS,
          )
        : NO_REQUESTS,
    ).pipe(Atom.withLabel(`environment-data:assets:download-requests-value:${environmentId}`)),
  );
  const sessions = createEnvironmentSessionAtoms(runtime);
  const turnOffScopes = requiredScopesForServerSettingsPatch({ requireDownloadApproval: false });
  const canTurnOff = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const result = get(sessions.sessionStateAtom(environmentId));
      const session = AsyncResult.getOrElse(result, () => null);
      return (
        result._tag !== "Failure" &&
        session !== null &&
        turnOffScopes.every((scope) => sessionGrantsScope(session, scope)) &&
        !isManagedSettingPath(
          get(options.serverConfigValueAtom(environmentId))?.managedPolicy,
          "requireDownloadApproval",
        )
      );
    }),
  );

  const download = createEnvironmentCommand(runtime, {
    label: "environment-data:assets:download",
    concurrency: {
      mode: "singleFlight",
      key: (target: { readonly environmentId: EnvironmentId; readonly input: DownloadInput }) =>
        JSON.stringify([target.environmentId, ...resourceKey(target.input.resource)]),
    },
    execute: Effect.fn("AssetDownloads.download")(function* (
      input: DownloadInput,
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
    ) {
      const fiber = yield* Effect.fiber;
      const id = `download:${++lastDownloadId}`;
      let cancelled = false;
      const update = (
        change: (held: ReadonlyArray<ActiveDownload>) => ReadonlyArray<ActiveDownload>,
      ) => Effect.sync(() => registry.set(entries, change(registry.get(entries))));
      const setPhase = (phase: ActiveDownload["phase"]) =>
        update((held) =>
          held.some((entry) => entry.id === id && entry.phase !== phase)
            ? held.map((entry) => (entry.id === id ? { ...entry, phase } : entry))
            : held,
        );
      const refused = (reason: AssetDownloadRefusedError["reason"]) =>
        Effect.fail(new AssetDownloadRefusedError({ reason }));

      const minted = request(WS_METHODS.assetsCreateUrl, {
        resource: { ...input.resource, disposition: "attachment" },
      }).pipe(
        Effect.map((url): DownloadGrant => ({
          relativeUrl: url.relativeUrl,
          expiresAt: url.expiresAt,
          fileName: input.fileName,
        })),
      );
      const requested = runStream(WS_METHODS.assetsRequestDownload, {
        resource: input.resource,
      }).pipe(
        Stream.tap((event) => (event.type === "pending" ? setPhase("waiting") : Effect.void)),
        Stream.filter((event) => event.type !== "pending"),
        Stream.runHead,
        Effect.flatMap((answer) => {
          if (Option.isNone(answer)) return refused("disconnected");
          const event = answer.value;
          if (event.type !== "approved") return refused(event.type);
          const grant: DownloadGrant = {
            relativeUrl: event.relativeUrl,
            expiresAt: event.expiresAt,
            fileName: event.fileName,
            byteLength: event.byteLength,
          };
          return Effect.as(setPhase("transferring"), grant);
        }),
      );

      // The entry is added inside the region `ensuring` covers, so no interrupt can leave it behind.
      return yield* update((held) => [
        ...held,
        {
          id,
          environmentId,
          fileName: input.fileName,
          phase: "transferring",
          cancel: () => {
            cancelled = true;
            fiber.interruptUnsafe();
          },
        },
      ]).pipe(
        Effect.andThen(
          (registry.get(available(environmentId)) ? requested : minted).pipe(
            // Closing a session can end the request with an interrupt, which is not this run's Cancel.
            Effect.catchCauseIf(
              (cause) => isLostTransportCause(cause) && !cancelled,
              () => refused("disconnected"),
            ),
          ),
        ),
        Effect.flatMap((grant) =>
          Effect.tryPromise({
            try: (signal) => input.save(grant, signal),
            catch: (cause) => new AssetDownloadSaveError({ cause }),
          }),
        ),
        Effect.ensuring(update((held) => held.filter((entry) => entry.id !== id))),
      );
    }),
  });

  return {
    /**
     * Takes a host file out of the app: asks when the server requires it, then runs `save`.
     * Two calls for one file share a run, and the run ends only by `cancel`, an answer or a
     * lost connection, never because the calling view went away.
     */
    download,
    /** Every download in progress. Each client draws its waiting and progress UI from it. */
    active,
    /** Whether the environment serves `assets.requestDownload`. */
    available,
    pending,
    /**
     * Whether this session may turn the requirement off: it holds the scope the server asks
     * for and managed policy has not locked the setting. Only then does requester copy name it.
     */
    canTurnOff,
    decide: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:assets:download-decide",
      tag: WS_METHODS.assetsDecideDownloadRequest,
    }),
  };
}

interface DownloadCopyContext {
  readonly environmentLabel: string;
  /** The setting's translated label, `downloadSettingCopy(…).label`, so the copy matches its row. */
  readonly settingLabel: string;
  /** Whether this session may turn the requirement off; only then does the copy name the setting. */
  readonly canChangeSetting: boolean;
}

/** What a download in progress shows. `body` is null while the bytes move. */
export function activeDownloadCopy(
  entry: Pick<ActiveDownload, "fileName" | "phase">,
  context: DownloadCopyContext,
  resolve: M = mSource,
): { readonly title: string; readonly body: string | null } {
  const file = entry.fileName;
  if (entry.phase === "transferring") {
    return { title: resolve(msg`Downloading ${{ file }}…`), body: null };
  }
  const environment = context.environmentLabel;
  return {
    title: resolve(msg`Waiting for approval to download ${{ file }}`),
    body: context.canChangeSetting
      ? resolve(
          msg`Approve it in T3 Code on ${{ environment }}, or on another device connected to it, or turn off "${{ setting: context.settingLabel }}" for ${{ environment }}. Keep T3 Code open here until then.`,
        )
      : resolve(
          msg`Approve it in T3 Code on ${{ environment }}, or on another device connected to it. Keep T3 Code open here until then.`,
        ),
  };
}

/**
 * What an approver is asked. `title` and `description` are the web toast, `notificationBody`
 * goes with `title` in a desktop notification, and `alertTitle` and `alertMessage` are the
 * mobile alert. The file comes first; the device name is what that device reports.
 */
export function downloadRequestPrompt(
  request: AssetDownloadRequest,
  environmentLabel: string,
  resolve: M = mSource,
) {
  const file = request.fileName;
  const size = formatBytes(request.byteLength);
  const path = request.path;
  const environment = environmentLabel;
  const device = request.requesterLabel;
  return {
    title: resolve(msg`Allow download of ${{ file }} (${{ size }})?`),
    description: resolve(
      msg`${{ path }} on ${{ environment }}. Requested by "${{ device }}", the name that device reports.`,
    ),
    notificationBody: resolve(msg`${{ environment }}: requested by "${{ device }}"`),
    alertTitle: resolve(msg("Allow this download?")),
    alertMessage: [
      `${file} (${size})`,
      path,
      resolve(
        msg`On ${{ environment }}, requested by "${{ device }}", the name that device reports.`,
      ),
    ].join("\n"),
    approveFailure: resolve(msg("Could not approve the download")),
    denyFailure: resolve(msg("Could not deny the download")),
  };
}

/** Why `download` failed. An interrupted run was cancelled and shows nothing. */
export function downloadFailureCopy(
  error: unknown,
  context: DownloadCopyContext & { readonly fileName: string },
  resolve: M = mSource,
): { readonly title: string; readonly body: string } {
  const file = context.fileName;
  const environment = context.environmentLabel;
  if (isRefused(error) && error.reason === "denied") {
    return {
      title: resolve(msg("Download denied")),
      body: resolve(msg`The request to download ${{ file }} was denied.`),
    };
  }
  if (isRefused(error) && error.reason === "expired") {
    return {
      title: resolve(msg("Download request expired")),
      body: context.canChangeSetting
        ? resolve(
            msg`Nobody approved ${{ file }} in time. Ask again, or turn off "${{ setting: context.settingLabel }}" for ${{ environment }}.`,
          )
        : resolve(msg`Nobody approved ${{ file }} in time. Ask again.`),
    };
  }
  const body = isRefused(error)
    ? resolve(msg("The connection dropped while waiting for approval. Ask again."))
    : isTooManyRequests(error)
      ? resolve(msg("Too many download requests. Try again in a few minutes."))
      : isNotFound(error)
        ? resolve(msg`${{ file }} is missing or is a folder.`)
        : isSaveError(error)
          ? thrownErrorMessage(error.cause, resolve)
          : errorDisplayMessage(error, resolve);
  return {
    title: resolve(msg("Could not download file")),
    body: body || resolve(msg("Try again.")),
  };
}

/** The setting's row: `requireDownloadApproval` on the environment's server settings. */
export function downloadSettingCopy(environmentLabel: string, resolve: M = mSource) {
  const environment = environmentLabel;
  return {
    label: resolve(msg("Ask before downloads")),
    description: resolve(
      msg`Devices connected to ${{ environment }} ask before downloading a file from it, and someone on another connected device approves each request. Downloads made in T3 Code on ${{ environment }} itself need no approval. Any device with full access can turn this off. This is a confirmation step, not a limit on what a connected device can read.`,
    ),
  };
}

/** `gone`: the request was answered elsewhere, cancelled or expired before this answer landed. */
export function downloadDecisionOutcome(
  result: AtomCommandResult<unknown, unknown>,
): "done" | "gone" | "failed" {
  if (result._tag === "Success") return "done";
  const error = Cause.squash(result.cause);
  return isDecisionError(error) && error.reason === "not_found" ? "gone" : "failed";
}

/**
 * What saving a linked file needs, or null when the link has no path or names a folder.
 * `media` is set for an image or a video, which never asks: the caller keeps its media path
 * and mints `resource` as it is. Everything else goes through `download`.
 */
export function fileLinkDownload(
  target: {
    readonly fullPath?: string | null | undefined;
    readonly relativePath?: string | null | undefined;
  } & ({ readonly threadId: ThreadId } | { readonly cwd: string }),
  kind?: "file" | "directory" | "other",
): {
  readonly resource: AssetDownloadResource;
  readonly fileName: string;
  readonly mimeType: string;
  readonly media: "image" | "video" | null;
} | null {
  if (kind === "directory") return null;
  // A draft's file is read under its folder; a thread's host resolves the literal path.
  const path =
    "cwd" in target
      ? target.relativePath || target.fullPath
      : target.fullPath || target.relativePath;
  if (!path) return null;
  const fileName = fileBasename(path) || path;
  const dot = fileName.lastIndexOf(".");
  const mimeType =
    (dot < 0 ? null : hostPreviewMimeTypeFromExtension(fileName.slice(dot))) ??
    "application/octet-stream";
  return {
    resource:
      "cwd" in target
        ? { _tag: "draft-workspace-file", cwd: target.cwd, path }
        : { _tag: "media-file", threadId: target.threadId, path },
    fileName,
    mimeType,
    media: mimeType.startsWith("image/") ? "image" : mimeType.startsWith("video/") ? "video" : null,
  };
}
