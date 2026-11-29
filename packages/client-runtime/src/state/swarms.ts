import {
  isSwarmError,
  WS_METHODS,
  type Swarm,
  type SwarmForumEvent,
  type SwarmForumPost,
  type SwarmSummary,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Atom } from "effect/reactivity";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { errorDisplayMessage } from "../errors/translatable.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export interface SwarmForumState {
  readonly swarm: Swarm;
  /** Oldest first. */
  readonly posts: ReadonlyArray<SwarmForumPost>;
  /** The newest post when this client first opened the forum; later ones arrived while it watched. */
  readonly openedAt: number;
}

type SwarmForumResult = SwarmForumState | "deleted";

export function swarmDeleteFailureMessage(error: unknown, resolve: MFunctionType = mFallback) {
  return isSwarmError(error) && error.reason === "running"
    ? resolve(msg("Stop the swarm before deleting it."))
    : errorDisplayMessage(error, resolve);
}

export function swarmPostFailureMessage(error: unknown, resolve: MFunctionType = mFallback) {
  return isSwarmError(error) && error.reason === "resume-first"
    ? resolve(msg("This swarm is stopped. Resume the swarm first."))
    : errorDisplayMessage(error, resolve);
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

/** A snapshot replaces what a client holds; every other event changes one thing in it. */
export function applySwarmForumEvent(
  state: SwarmForumResult | undefined,
  event: SwarmForumEvent,
): SwarmForumResult | undefined {
  if (state === "deleted" || event.type === "deleted") return "deleted";
  if (event.type === "snapshot") {
    return {
      swarm: event.swarm,
      posts: event.posts,
      // A reconnect sends a new snapshot; what was new before it still is.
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
            member.handle === event.handle ? { ...member, state: event.state } : member,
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

export function createSwarmState<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:swarms:list",
    tag: WS_METHODS.swarmsList,
    staleTimeMs: 0,
    idleTtlMs: 60_000,
  });
  return {
    list,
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
    post: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarms:post",
      tag: WS_METHODS.swarmsPost,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:swarms:delete",
      tag: WS_METHODS.swarmsDelete,
      onSuccess: ({ environmentId }, registry, { projectId }) =>
        Effect.sync(() => registry.refresh(list({ environmentId, input: { projectId } }))),
    }),
  };
}
