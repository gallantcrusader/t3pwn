import {
  isSwarmError,
  SWARM_GOAL_MAX_LENGTH,
  SWARM_MAX_MEMBERS,
  swarmIdFromGroupId,
  swarmIdFromTags,
  type Swarm,
  type SwarmDirectoryEntry,
  type SwarmDirectoryEvent,
  type SwarmForumEvent,
  type SwarmForumPost,
  type SwarmId,
  type SwarmMemberState,
  type SwarmStartInput,
  type SwarmSummary,
} from "@t3tools/contracts/swarm";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { type ServerConfig } from "@t3tools/contracts/server";
import { type ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource, msg, type M, type Msg } from "gt-i18n";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { errorDisplayMessage } from "../errors/translatable.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import { sameData } from "./sameData.ts";
import { applySwarmBoardEvent, EMPTY_SWARM_BOARD, type SwarmBoardResult } from "./swarmBoard.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
} from "./threadStatus.ts";

export interface SwarmForumState {
  readonly swarm: Swarm;
  /** Oldest first. */
  readonly posts: ReadonlyArray<SwarmForumPost>;
  /** The newest post when this client first opened the forum; later ones arrived while it watched. */
  readonly openedAt: number;
}

type SwarmForumResult = SwarmForumState | "deleted";

export function swarmDeleteFailureMessage(error: unknown, resolve: M = mSource) {
  return isSwarmError(error) && error.reason === "running"
    ? resolve(msg("Stop the swarm before deleting it."))
    : errorDisplayMessage(error, resolve);
}

export function swarmPostFailureMessage(error: unknown, resolve: M = mSource) {
  return isSwarmError(error) && error.reason === "resume-first"
    ? resolve(msg("This swarm is stopped. Resume the swarm first."))
    : errorDisplayMessage(error, resolve);
}

/** Why a swarm command (start, stop, resume, delete, post, a board change) failed, in the client's language. */
export function swarmFailureMessage(error: unknown, resolve: M = mSource): string {
  if (isSwarmError(error)) {
    const subject = error.subject ?? "";
    switch (error.reason) {
      case "not-found":
        return resolve(msg("The project or swarm was not found."));
      case "not-a-member":
        return resolve(msg("This thread is not in a swarm."));
      case "stopped":
      case "resume-first":
        return resolve(msg("This swarm is stopped. Resume the swarm first."));
      case "running":
        return resolve(msg("Stop the swarm before deleting it."));
      case "invalid-members":
        return resolve(
          msg`A swarm needs 1 to ${{ max: SWARM_MAX_MEMBERS }} agents with distinct handles.`,
        );
      case "invalid-reply":
        return resolve(msg("The post this replies to is not in this forum."));
      case "provider-unavailable":
        return resolve(
          msg`${{ provider: subject }} cannot join a swarm: it has no agent here that can use T3 Code's tools.`,
        );
      case "launch-failed":
        return resolve(msg`The thread for ${{ handle: subject }} could not be started.`);
      case "storage":
        return resolve(msg("The swarm could not be saved or loaded."));
      case "invalid-file":
        return resolve(msg`${{ name: subject }} could not be attached. Attach it again.`);
      case "claim-not-found":
        return resolve(msg("That claim is no longer on the board."));
      case "board-full":
        return resolve(
          msg("The board is full (200 claims). Delete claims that are settled or repeated."),
        );
      case "evidence-full":
        return resolve(msg("This claim already has 10 evidence items on that side."));
      case "duplicate-claim":
        return resolve(msg`Claim ${{ number: subject }} already says this.`);
      case "claim-changed":
        return resolve(msg("This claim changed while you were looking. Check it and try again."));
      case "needs-evidence":
        return resolve(msg("This claim's evidence changed. Add evidence before moving it."));
      case "last-evidence":
        return resolve(
          msg(
            "This is the only evidence that keeps the claim in its column. Move the claim to Dubious first.",
          ),
        );
      case "invalid-evidence":
        return resolve(
          msg("Evidence needs a source: a post in this forum, a file, a link or pasted output."),
        );
    }
  }
  return (
    errorDisplayMessage(error, resolve) ??
    resolve(msg("The swarm did not respond. Check the connection and try again."))
  );
}

/** The filter that shows the posts people wrote, which carry no handle. */
export const SWARM_PEOPLE: unique symbol = Symbol("swarm people");
/** Everyone's posts, one agent's by handle, or people's. */
export type SwarmForumFilter = string | typeof SWARM_PEOPLE | null;

/**
 * Whether the client whose session on the swarm's environment is `sessionId` wrote `post`. Decided
 * by session, never by label: two browsers share "Chrome on Linux".
 */
export const isOwnSwarmPost = (
  post: Pick<SwarmForumPost, "authorSession">,
  sessionId: string | null | undefined,
): boolean => post.authorSession !== null && post.authorSession === sessionId;

export interface SwarmForumRow {
  readonly post: SwarmForumPost;
  /** How far the post nests under the posts it replies to. */
  readonly depth: number;
  readonly isNew: boolean;
}

/** One colour per member, by the order it joined, the same on every client. */
const MEMBER_COLORS = [
  "#2563eb",
  "#059669",
  "#d97706",
  "#e11d48",
  "#7c3aed",
  "#0d9488",
  "#c2410c",
  "#a21caf",
];
export const swarmMemberColor = (ordinal: number) =>
  MEMBER_COLORS[ordinal % MEMBER_COLORS.length] ?? "#2563eb";

export const swarmIsWorking = (swarm: Pick<Swarm, "status" | "members"> | SwarmSummary) =>
  swarm.status === "running" &&
  ("members" in swarm
    ? swarm.members.some((member) => member.state === "working" || member.state === "waiting")
    : swarm.working);

export type SwarmStatusKind = "stopped" | "working" | "idle";
export const swarmStatusKind = (
  swarm: Pick<Swarm, "status" | "members"> | SwarmSummary,
): SwarmStatusKind =>
  swarm.status === "stopped" ? "stopped" : swarmIsWorking(swarm) ? "working" : "idle";

const SWARM_STATUS_LABELS: Record<SwarmStatusKind, string | Msg> = {
  stopped: msg({ context: "a swarm of agents was stopped" })`Stopped`,
  working: msg({ context: "a swarm of agents is running" })`Working`,
  idle: msg({ context: "a swarm of agents is not running" })`Idle`,
};
export const swarmStatusLabel = (
  swarm: Pick<Swarm, "status" | "members"> | SwarmSummary,
  resolve: M = mSource,
) => resolve(SWARM_STATUS_LABELS[swarmStatusKind(swarm)]);

const MEMBER_STATE_LABELS: Record<SwarmMemberState, string | Msg> = {
  working: msg({ context: "an agent is running a turn" })`working`,
  waiting: msg({ context: "an agent needs an approval or answer" })`waiting for you`,
  idle: msg({ context: "an agent is not running" })`idle`,
  missing: msg`thread deleted`,
};
export const swarmStateLabel = (state: SwarmMemberState, resolve: M = mSource) =>
  resolve(MEMBER_STATE_LABELS[state]);

/** An agent's state as thread lists colour it: the same words and meaning on every client. */
export type SwarmAgentTone = "working" | "attention" | "failed" | "done" | "idle" | "missing";

const AGENT_TONE_LABELS: Record<SwarmAgentTone, string | Msg> = {
  working: MEMBER_STATE_LABELS.working,
  attention: MEMBER_STATE_LABELS.waiting,
  failed: msg({ context: "an agent's last run failed" })`failed`,
  done: msg({ context: "an agent finished and its result is unread" })`done`,
  idle: MEMBER_STATE_LABELS.idle,
  missing: MEMBER_STATE_LABELS.missing,
};
export const swarmAgentToneLabel = (tone: SwarmAgentTone, resolve: M = mSource) =>
  resolve(AGENT_TONE_LABELS[tone]);

const MEMBER_STATE_TONES: Record<SwarmMemberState, SwarmAgentTone> = {
  working: "working",
  waiting: "attention",
  idle: "idle",
  missing: "missing",
};
/** A forum avatar's tone, so it is coloured like the agent's icon in thread lists. */
export const swarmMemberTone = (state: SwarmMemberState) => MEMBER_STATE_TONES[state];

/** What an agent's tone reads from its thread's shell. */
export type SwarmAgentThread = ThreadListRowStatusInput &
  Pick<EnvironmentThreadShell, "deletedAt" | "runningSubagentCount">;

/** A member whose shell this client has not loaded reads idle: absence does not prove deletion. */
export function swarmAgentTone(thread: SwarmAgentThread | undefined): SwarmAgentTone {
  if (thread === undefined) return "idle";
  if (thread.deletedAt != null) return "missing";
  switch (resolveThreadListRowStatus(thread)) {
    case "preparing":
    case "working":
    case "waiting":
      return "working";
    case "approval":
    case "input":
    case "action":
    case "request":
    case "limited":
      return "attention";
    case "failed":
      return "failed";
    case "ready":
      // Its own turn ended, but the subagents it started are still at work.
      if ((thread.runningSubagentCount ?? 0) > 0) return "working";
      return hasUnseenCompletion(thread) ? "done" : "idle";
    default:
      return "idle";
  }
}

export interface SwarmAgent {
  readonly handle: string;
  readonly ordinal: number;
  readonly threadId: ThreadId;
  readonly instanceId: ProviderInstanceId;
  /** Undefined when this client does not know the member's provider instance. */
  readonly driverKind: ProviderDriverKind | undefined;
  readonly tone: SwarmAgentTone;
}

/**
 * A swarm's agents in the order every client lists them: by provider, in the order each
 * provider's first agent was spawned, then by spawn order. Instances of one driver stay together.
 */
export function swarmAgents(
  entry: Pick<SwarmDirectoryEntry, "members">,
  lookup: {
    readonly threadOf: (threadId: ThreadId) => SwarmAgentThread | undefined;
    readonly driverKindOf: (instanceId: ProviderInstanceId) => ProviderDriverKind | undefined;
  },
): ReadonlyArray<SwarmAgent> {
  const agents = entry.members.map((member): SwarmAgent => ({
    handle: member.handle,
    ordinal: member.ordinal,
    threadId: member.threadId,
    instanceId: member.instanceId,
    driverKind: lookup.driverKindOf(member.instanceId),
    tone: swarmAgentTone(lookup.threadOf(member.threadId)),
  }));
  const firstOfDriver = new Map<string, number>();
  const firstOfInstance = new Map<string, number>();
  const driverOf = (agent: SwarmAgent) => agent.driverKind ?? agent.instanceId;
  for (const agent of agents) {
    const driver = driverOf(agent);
    firstOfDriver.set(driver, Math.min(firstOfDriver.get(driver) ?? Infinity, agent.ordinal));
    firstOfInstance.set(
      agent.instanceId,
      Math.min(firstOfInstance.get(agent.instanceId) ?? Infinity, agent.ordinal),
    );
  }
  return agents.sort(
    (left, right) =>
      firstOfDriver.get(driverOf(left))! - firstOfDriver.get(driverOf(right))! ||
      firstOfInstance.get(left.instanceId)! - firstOfInstance.get(right.instanceId)! ||
      left.ordinal - right.ordinal,
  );
}

export function swarmAgentsEqual(a: ReadonlyArray<SwarmAgent>, b: ReadonlyArray<SwarmAgent>) {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((agent, index) => {
        const other = b[index]!;
        return (
          agent.threadId === other.threadId &&
          agent.tone === other.tone &&
          agent.handle === other.handle &&
          agent.ordinal === other.ordinal &&
          agent.instanceId === other.instanceId &&
          agent.driverKind === other.driverKind
        );
      }))
  );
}

/**
 * A member's row title under its swarm's folder: the folder already names the swarm, so a thread
 * that still has the title it was started with shows its handle. A renamed thread keeps its title.
 */
export const swarmMemberRowTitle = (
  threadTitle: string,
  swarm: { readonly handle: string; readonly title: string },
) => (threadTitle === `${swarm.handle} · ${swarm.title}` ? swarm.handle : threadTitle);

export interface SwarmDirectory {
  /** By swarm id, newest first. */
  readonly swarms: ReadonlyMap<string, SwarmDirectoryEntry>;
  /** Each member thread's swarm. A member's subagents carry its tag but are not listed here. */
  readonly byThreadId: ReadonlyMap<ThreadId, SwarmDirectoryEntry>;
  /** Counts the changes after the first snapshot, so a reader tells a change from a first load. */
  readonly revision: number;
}

export const EMPTY_SWARM_DIRECTORY: SwarmDirectory = {
  swarms: new Map(),
  byThreadId: new Map(),
  revision: 0,
};

function swarmDirectoryOf(
  entries: ReadonlyArray<SwarmDirectoryEntry>,
  revision: number,
): SwarmDirectory {
  const swarms = new Map<string, SwarmDirectoryEntry>();
  const byThreadId = new Map<ThreadId, SwarmDirectoryEntry>();
  for (const entry of entries) {
    swarms.set(entry.id, entry);
    for (const member of entry.members) byThreadId.set(member.threadId, entry);
  }
  return { swarms, byThreadId, revision };
}

/**
 * A swarm that did not change keeps its entry object, and a directory nothing changed in is
 * returned as it was, so the lists built from it do not re-render.
 */
export function applySwarmDirectoryEvent(
  state: SwarmDirectory | undefined,
  event: SwarmDirectoryEvent,
): SwarmDirectory | undefined {
  if (event.type === "snapshot") {
    const entries = event.swarms.map((swarm) => {
      const held = state?.swarms.get(swarm.id);
      return held !== undefined && sameData(held, swarm) ? held : swarm;
    });
    if (state === undefined) return swarmDirectoryOf(entries, 0);
    const held = [...state.swarms.values()];
    return held.length === entries.length && held.every((entry, index) => entry === entries[index])
      ? state
      : swarmDirectoryOf(entries, state.revision + 1);
  }
  if (state === undefined) return undefined;
  const held = [...state.swarms.values()];
  if (event.type === "removed") {
    return state.swarms.has(event.swarmId)
      ? swarmDirectoryOf(
          held.filter((entry) => entry.id !== event.swarmId),
          state.revision + 1,
        )
      : state;
  }
  const previous = state.swarms.get(event.swarm.id);
  if (previous === undefined) return swarmDirectoryOf([event.swarm, ...held], state.revision + 1);
  return sameData(previous, event.swarm)
    ? state
    : swarmDirectoryOf(
        held.map((entry) => (entry === previous ? event.swarm : entry)),
        state.revision + 1,
      );
}

// By swarm id, not by thread: a member's subagents carry its tag and open the same forum.
const heldSwarmId = (
  swarmId: string | undefined,
  directory: Pick<SwarmDirectory, "swarms"> | undefined,
) =>
  swarmId === undefined || directory === undefined || directory.swarms.has(swarmId)
    ? swarmId
    : undefined;

/** What thread lists read to draw swarm folders, across the environments they list. */
export interface SwarmLookup {
  readonly entryOf: (
    environmentId: EnvironmentId,
    swarmId: string,
  ) => SwarmDirectoryEntry | undefined;
  /** The loaded shell of a member's thread, or undefined while this client has not loaded it. */
  readonly threadOf: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => SwarmAgentThread | undefined;
  readonly driverKindOf: (
    environmentId: EnvironmentId,
    instanceId: ProviderInstanceId,
  ) => ProviderDriverKind | undefined;
}

/** Undefined while no listed environment has a swarm, so lists without one do no swarm work. */
export function swarmLookup(input: {
  readonly directories: ReadonlyMap<EnvironmentId, SwarmDirectory>;
  /** Every loaded thread shell, also the ones a list filters out. */
  readonly threads: ReadonlyArray<
    SwarmAgentThread & Pick<EnvironmentThreadShell, "environmentId" | "id">
  >;
  readonly driverKindOf: SwarmLookup["driverKindOf"];
}): SwarmLookup | undefined {
  if (input.directories.size === 0) return undefined;
  let threads: Map<string, SwarmAgentThread> | undefined;
  return {
    entryOf: (environmentId, swarmId) => input.directories.get(environmentId)?.swarms.get(swarmId),
    threadOf: (environmentId, threadId) => {
      threads ??= new Map(
        input.threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread]),
      );
      return threads.get(`${environmentId}:${threadId}`);
    },
    driverKindOf: input.driverKindOf,
  };
}

/** The swarm whose folder `group` is, when its directory is loaded. */
function swarmEntryOf(
  swarms: SwarmLookup | undefined,
  environmentId: EnvironmentId,
  group: Pick<ThreadGroup, "id"> | null | undefined,
): SwarmDirectoryEntry | undefined {
  if (swarms === undefined) return undefined;
  const swarmId = swarmIdFromGroupId(group?.id);
  return swarmId === undefined ? undefined : swarms.entryOf(environmentId, swarmId);
}

/** What a swarm folder's heading shows beside its name. */
export interface SwarmHeading {
  readonly id: SwarmDirectoryEntry["id"];
  readonly status: SwarmDirectoryEntry["status"];
  /** Every agent of the swarm, also those whose threads the heading does not list. */
  readonly agents: ReadonlyArray<SwarmAgent>;
}

/** Null for a group that is not a swarm folder, or whose swarm this client has not loaded. */
export function swarmHeading(
  swarms: SwarmLookup | undefined,
  environmentId: EnvironmentId,
  group: Pick<ThreadGroup, "id"> | null | undefined,
): SwarmHeading | null {
  const entry = swarmEntryOf(swarms, environmentId, group);
  if (entry === undefined || swarms === undefined) return null;
  return {
    id: entry.id,
    status: entry.status,
    agents: swarmAgents(entry, {
      threadOf: (threadId) => swarms.threadOf(environmentId, threadId),
      driverKindOf: (instanceId) => swarms.driverKindOf(environmentId, instanceId),
    }),
  };
}

export const swarmHeadingsEqual = (a: SwarmHeading | null, b: SwarmHeading | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.id === b.id &&
    a.status === b.status &&
    swarmAgentsEqual(a.agents, b.agents));

/** The title a thread's row shows: `swarmMemberRowTitle` for a swarm's member, else its own. */
export function swarmThreadTitle(
  swarms: SwarmLookup | undefined,
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id" | "title" | "group">,
): string {
  const entry = swarmEntryOf(swarms, thread.environmentId, thread.group);
  const member = entry?.members.find((candidate) => candidate.threadId === thread.id);
  return entry === undefined || member === undefined
    ? thread.title
    : swarmMemberRowTitle(thread.title, { handle: member.handle, title: entry.title });
}

/** A snapshot brings the swarm and its newest posts; every other event changes one thing. */
export function applySwarmForumEvent(
  state: SwarmForumResult | undefined,
  event: SwarmForumEvent,
): SwarmForumResult | undefined {
  if (state === "deleted" || event.type === "deleted") return "deleted";
  if (event.type === "snapshot") {
    return {
      swarm: event.swarm,
      // A reconnect sends a new snapshot. The posts held stay while they reach its window, so
      // the older pages a client loaded in front of them keep their place.
      posts: state === undefined ? event.posts : withOlderSwarmPosts(event.posts, state.posts),
      // What was new before the reconnect still is.
      openedAt: state?.openedAt ?? event.posts.at(-1)?.number ?? 0,
    };
  }
  if (state === undefined) return undefined;
  switch (event.type) {
    case "post": {
      const newest = state.posts.at(-1)?.number ?? 0;
      if (event.post.number <= newest) return state;
      return {
        ...state,
        swarm: { ...state.swarm, postCount: Math.max(state.swarm.postCount, event.post.number) },
        posts: [...state.posts, event.post],
      };
    }
    case "member":
      return {
        ...state,
        swarm: {
          ...state.swarm,
          members: state.swarm.members.map((member) =>
            member.handle === event.handle
              ? {
                  ...member,
                  state: event.state,
                  ...(event.root === undefined ? {} : { root: event.root }),
                }
              : member,
          ),
        },
      };
    case "status":
      return {
        ...state,
        swarm: { ...state.swarm, status: event.status, updatedAt: event.updatedAt },
      };
  }
}

/**
 * Whether the forum has posts older than the loaded ones. Posts are numbered from 1 without
 * holes and never deleted, so the first loaded number says it.
 */
export const swarmForumHasUnloaded = (posts: ReadonlyArray<Pick<SwarmForumPost, "number">>) =>
  (posts[0]?.number ?? 1) > 1;

/**
 * Whether `forumPage` can load those older posts. `pagingAvailable` is the environment's
 * `forumPageAvailable`: an older server has no `forumPage` to ask.
 */
export const swarmForumHasOlder = (
  posts: ReadonlyArray<Pick<SwarmForumPost, "number">>,
  pagingAvailable: boolean,
) => pagingAvailable && swarmForumHasUnloaded(posts);

/**
 * Both lists as one run of consecutive numbers that ends at the newest post: each post once,
 * oldest first. Posts below a missing number are left out, so the next page, asked for before
 * the first post of the result, fills the hole. Either list may be the older one.
 */
export function withOlderSwarmPosts(
  posts: ReadonlyArray<SwarmForumPost>,
  older: ReadonlyArray<SwarmForumPost>,
): ReadonlyArray<SwarmForumPost> {
  if (older.length === 0) return posts;
  const byNumber = new Map<number, SwarmForumPost>();
  for (const post of older) byNumber.set(post.number, post);
  for (const post of posts) byNumber.set(post.number, post);
  let newest = 0;
  for (const number of byNumber.keys()) newest = Math.max(newest, number);
  const run: Array<SwarmForumPost> = [];
  for (let post = byNumber.get(newest); post !== undefined; post = byNumber.get(post.number - 1)) {
    run.push(post);
  }
  run.reverse();
  return run.length === posts.length && run[0] === posts[0] ? posts : run;
}

/** Which sentence an empty forum shows. `unloaded`: only the loaded posts are known not to match. */
export type SwarmForumEmptyKind = "unloaded" | "none" | "people" | "agent";
export const swarmForumEmptyKind = (
  author: SwarmForumFilter,
  hasUnloaded: boolean,
): SwarmForumEmptyKind =>
  hasUnloaded
    ? "unloaded"
    : author === null
      ? "none"
      : author === SWARM_PEOPLE
        ? "people"
        : "agent";

const MAX_DEPTH = 4;

/**
 * The forum as rows: conversations with the latest activity first, each reply under the post it
 * answers. One author's posts are a flat list, newest first, since their parents may be hidden.
 */
export function swarmForumRows(
  posts: ReadonlyArray<SwarmForumPost>,
  options: { readonly author: SwarmForumFilter; readonly seenThrough: number },
): ReadonlyArray<SwarmForumRow> {
  const isNew = (post: SwarmForumPost) => post.number > options.seenThrough;
  if (options.author !== null) {
    return posts
      .filter((post) => (post.authorHandle ?? SWARM_PEOPLE) === options.author)
      .reverse()
      .map((post) => ({ post, depth: 0, isNew: isNew(post) }));
  }
  const loaded = new Set(posts.map((post) => post.number));
  const replies = new Map<number, Array<SwarmForumPost>>();
  const roots: Array<SwarmForumPost> = [];
  for (const post of posts) {
    // A reply whose parent is older than the loaded window starts its own conversation.
    if (post.replyTo === null || !loaded.has(post.replyTo)) roots.push(post);
    else replies.set(post.replyTo, [...(replies.get(post.replyTo) ?? []), post]);
  }
  const latest = new Map<number, number>();
  // Posts arrive oldest first, so walking backwards sees every reply before its parent.
  for (const post of [...posts].reverse()) {
    const own = Math.max(post.number, latest.get(post.number) ?? 0);
    latest.set(post.number, own);
    if (post.replyTo !== null && loaded.has(post.replyTo))
      latest.set(post.replyTo, Math.max(latest.get(post.replyTo) ?? 0, own));
  }
  const rows: Array<SwarmForumRow> = [];
  const visit = (post: SwarmForumPost, depth: number) => {
    rows.push({ post, depth: Math.min(depth, MAX_DEPTH), isNew: isNew(post) });
    for (const reply of replies.get(post.number) ?? []) visit(reply, depth + 1);
  };
  roots.sort((left, right) => (latest.get(right.number) ?? 0) - (latest.get(left.number) ?? 0));
  for (const root of roots) visit(root, 0);
  return rows;
}

/** What a start form holds until it is sent. */
export interface SwarmStartDraft {
  readonly goal: string;
  /** One per agent. Null follows the project's default model, so a default that loads late still applies. */
  readonly models: ReadonlyArray<ModelSelection | null>;
  /** Null follows the environment's default. */
  readonly runtimeMode: RuntimeMode | null;
  readonly workspace: "worktree" | "root";
}

export const SWARM_START_DRAFT: SwarmStartDraft = {
  goal: "",
  models: [null, null, null],
  runtimeMode: null,
  workspace: "worktree",
};

/** A new agent starts on the model of the one before it; the agents already there keep theirs. */
export const withSwarmAgentCount = (draft: SwarmStartDraft, count: number): SwarmStartDraft => ({
  ...draft,
  models: Array.from(
    { length: Math.min(Math.max(count, 1), SWARM_MAX_MEMBERS) },
    (_, index) => (index < draft.models.length ? draft.models[index] : draft.models.at(-1)) ?? null,
  ),
});

/** Each agent's model: its own, else `fallback`, the project's default. */
export const swarmStartModels = (
  draft: Pick<SwarmStartDraft, "models">,
  fallback: ModelSelection | null,
) => draft.models.map((selection) => selection ?? fallback);

/** A goal the server accepts, and a model for every agent. */
export function swarmStartReady(
  draft: Pick<SwarmStartDraft, "goal" | "models">,
  fallback: ModelSelection | null,
) {
  const goal = draft.goal.trim();
  return (
    goal !== "" &&
    goal.length <= SWARM_GOAL_MAX_LENGTH &&
    swarmStartModels(draft, fallback).every((selection) => selection !== null)
  );
}

/** Null while the draft is not ready. `runtimeMode` is the mode the form shows as chosen. */
export function swarmStartInput(
  draft: SwarmStartDraft,
  options: Pick<SwarmStartInput, "commandId" | "projectId" | "runtimeMode" | "creationSource"> & {
    readonly fallback: ModelSelection | null;
  },
): SwarmStartInput | null {
  const { fallback, ...sent } = options;
  if (!swarmStartReady(draft, fallback)) return null;
  return {
    ...sent,
    goal: draft.goal.trim(),
    members: swarmStartModels(draft, fallback).flatMap((modelSelection) =>
      modelSelection === null ? [] : [{ modelSelection }],
    ),
    interactionMode: "default",
    ...(draft.workspace === "root" ? { workspaceStrategy: { type: "root" } } : {}),
  };
}

export function createSwarmState<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options: {
    /** Read for the `swarmDirectory` capability: a server without it is never asked for one. */
    readonly serverConfigValueAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ServerConfig | null>;
  },
) {
  const directoryStream = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:swarms:directory",
    tag: WS_METHODS.swarmsSubscribe,
    transform: (events) =>
      events.pipe(
        Stream.mapAccum(
          (): SwarmDirectory | undefined => undefined,
          (state, event) => {
            const next = applySwarmDirectoryEvent(state, event);
            return [next, next === undefined || next === state ? [] : [next]] as const;
          },
        ),
      ),
  });
  const directoryAvailable = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(options.serverConfigValueAtom(environmentId))?.environment.capabilities
          .swarmDirectory === true,
    ),
  );
  // Reading this opens the environment's one directory stream, so read it only where a swarm
  // shows: thread lists do once a loaded thread carries a swarm tag.
  const directory = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): SwarmDirectory =>
      get(directoryAvailable(environmentId))
        ? AsyncResult.getOrElse(
            get(directoryStream({ environmentId, input: {} })),
            () => EMPTY_SWARM_DIRECTORY,
          )
        : EMPTY_SWARM_DIRECTORY,
    ).pipe(Atom.withLabel(`environment-data:swarms:directory-value:${environmentId}`)),
  );
  const noThreadSwarm = Atom.make((): string | undefined => undefined);
  const threadSwarm = Atom.family((environmentId: EnvironmentId) =>
    Atom.family((swarmId: string) =>
      Atom.make((get) =>
        heldSwarmId(
          swarmId,
          get(directoryAvailable(environmentId)) ? get(directory(environmentId)) : undefined,
        ),
      ),
    ),
  );
  const directoryRevision = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(directory(environmentId)).revision),
  );
  const boardAvailable = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(options.serverConfigValueAtom(environmentId))?.environment.capabilities.swarmBoard ===
        true,
    ),
  );
  const boardStream = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:swarms:board",
    tag: WS_METHODS.swarmsBoardSubscribe,
    completeWhen: (state: SwarmBoardResult) => state === "deleted",
    transform: (events) =>
      events.pipe(
        Stream.mapAccum(
          (): SwarmBoardResult | undefined => undefined,
          (state, event) => {
            const next = applySwarmBoardEvent(state, event);
            return [next, next === undefined || next === state ? [] : [next]] as const;
          },
        ),
      ),
  });
  const noBoard = AsyncResult.success(EMPTY_SWARM_BOARD);
  const boardOfSwarm = Atom.family((environmentId: EnvironmentId) =>
    Atom.family((swarmId: SwarmId) => {
      const stream = boardStream({ environmentId, input: { swarmId } });
      return Atom.readable(
        (get) =>
          get(boardAvailable(environmentId))
            ? AsyncResult.map(get(stream), (held) =>
                held === "deleted" ? EMPTY_SWARM_BOARD : held,
              )
            : noBoard,
        (refresh) => refresh(stream),
      ).pipe(Atom.withLabel(`environment-data:swarms:board-value:${environmentId}:${swarmId}`));
    }),
  );
  const board = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly swarmId: SwarmId };
  }) => boardOfSwarm(target.environmentId)(target.input.swarmId);
  const forumPosts = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:swarms:forum-posts",
    tag: WS_METHODS.swarmsForumPage,
    // Posts never change.
    staleTimeMs: Number.POSITIVE_INFINITY,
  });
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:swarms:list",
    tag: WS_METHODS.swarmsList,
    staleTimeMs: 0,
    idleTtlMs: 60_000,
    // A swarm another client or an agent starts, stops or deletes reaches a list on screen.
    refreshTrigger: ({ environmentId }) => directoryRevision(environmentId),
  });
  const refreshList = (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
    { projectId }: Pick<Swarm, "projectId">,
  ) => Effect.sync(() => registry.refresh(list({ environmentId, input: { projectId } })));
  return {
    list,
    directory,
    /** Whether the server pages forums (`swarms.forumPage`): pass it to `swarmForumHasOlder`. */
    forumPageAvailable: directoryAvailable,
    /**
     * The swarm whose forum a thread with these tags opens. A deleted swarm leaves its tag on its
     * threads, so the directory must still hold the swarm; a server that streams no directory lets
     * the tag alone decide. The directory is read only for a tagged thread.
     */
    threadSwarmIdAtom: (
      environmentId: EnvironmentId | null | undefined,
      tags: ReadonlyArray<string> | null | undefined,
    ) => {
      const swarmId = swarmIdFromTags(tags);
      return environmentId == null || swarmId === undefined
        ? noThreadSwarm
        : threadSwarm(environmentId)(swarmId);
    },
    forum: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:swarms:forum",
      tag: WS_METHODS.swarmsForumSubscribe,
      completeWhen: (state: SwarmForumResult) => state === "deleted",
      transform: (events) =>
        events.pipe(
          Stream.mapAccum(
            (): SwarmForumResult | undefined => undefined,
            (state, event) => {
              const next = applySwarmForumEvent(state, event);
              return [next, next === undefined || next === state ? [] : [next]] as const;
            },
          ),
        ),
    }),
    /** Whether the server keeps uploads on posts and serves the evidence board (`swarmBoard`). */
    boardAvailable,
    /**
     * A swarm's board, read like `forum`. A server without the board is never asked and reads as
     * the empty board, and so does a deleted swarm, which the forum reports.
     */
    board,
    /** One claim with its evidence and history, fetched again when the board reports it changed. */
    boardClaim: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:swarms:board-claim",
      tag: WS_METHODS.swarmsBoardClaim,
      staleTimeMs: 0,
      idleTtlMs: 60_000,
      refreshTrigger: ({ environmentId, input }) =>
        Atom.make(
          (get) =>
            AsyncResult.getOrElse(
              get(board({ environmentId, input: { swarmId: input.swarmId } })),
              () => EMPTY_SWARM_BOARD,
            ).byNumber.get(input.claim)?.revision,
        ),
    }),
    boardWrite: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarms:board-write",
      tag: WS_METHODS.swarmsBoardWrite,
    }),
    boardDelete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarms:board-delete",
      tag: WS_METHODS.swarmsBoardDelete,
    }),
    forumPage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarms:forum-page",
      tag: WS_METHODS.swarmsForumPage,
    }),
    /**
     * The one page that ends at post `number`: how a post preview reads a post the forum on screen
     * has not loaded. Find the post in it with `swarmPostLookup`; a server that does not page
     * forums (`forumPageAvailable`) must not be asked.
     */
    forumPost: (target: {
      readonly environmentId: EnvironmentId;
      readonly swarmId: SwarmId;
      readonly number: number;
    }) =>
      forumPosts({
        environmentId: target.environmentId,
        input: { swarmId: target.swarmId, before: target.number + 1, limit: 1 },
      }),
    post: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarms:post",
      tag: WS_METHODS.swarmsPost,
    }),
    start: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarms:start",
      tag: WS_METHODS.swarmsStart,
      onSuccess: refreshList,
    }),
    stop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarms:stop",
      tag: WS_METHODS.swarmsStop,
      onSuccess: refreshList,
    }),
    resume: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarms:resume",
      tag: WS_METHODS.swarmsResume,
      onSuccess: refreshList,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarms:delete",
      tag: WS_METHODS.swarmsDelete,
      onSuccess: refreshList,
    }),
  };
}
