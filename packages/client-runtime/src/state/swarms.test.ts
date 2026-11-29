import { ProjectId, SwarmId, ThreadId, type Swarm, type SwarmForumPost } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  applySwarmForumEvent,
  swarmForumRows,
  swarmIsWorking,
  type SwarmForumState,
} from "./swarms.ts";

const post = (number: number, authorHandle: string, replyTo: number | null = null) =>
  ({
    number,
    authorHandle,
    replyTo,
    body: `Post ${number}`,
    createdAt: "2026-11-01T00:00:00.000Z",
  }) satisfies SwarmForumPost;

const swarm: Swarm = {
  id: SwarmId.make("swarm"),
  projectId: ProjectId.make("project"),
  goal: "Port the parser.",
  status: "running",
  postCount: 2,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  members: ["ada", "bo"].map((handle, ordinal) => ({
    handle,
    ordinal,
    threadId: ThreadId.make(`thread-${handle}`),
    modelSelection: { instanceId: "codex" as never, model: "gpt-synthetic" },
    state: "idle" as const,
  })),
};

describe("applySwarmForumEvent", () => {
  const opened = applySwarmForumEvent(undefined, {
    type: "snapshot",
    swarm,
    posts: [post(1, "ada"), post(2, "bo", 1)],
  }) as SwarmForumState;

  it("appends posts once, tracks member and swarm state, and waits for a snapshot", () => {
    expect(applySwarmForumEvent(undefined, { type: "post", post: post(1, "ada") })).toBeUndefined();
    expect(opened.openedAt).toBe(2);
    // A post the snapshot already holds changes nothing, so nothing re-renders.
    expect(applySwarmForumEvent(opened, { type: "post", post: post(2, "bo", 1) })).toBe(opened);
    const appended = applySwarmForumEvent(opened, {
      type: "post",
      post: post(3, "ada", 2),
    }) as SwarmForumState;
    expect(appended.posts.map((each) => each.number)).toEqual([1, 2, 3]);
    expect(appended.swarm.postCount).toBe(3);
    const working = applySwarmForumEvent(appended, {
      type: "member",
      handle: "bo",
      state: "working",
    }) as SwarmForumState;
    expect(working.swarm.members.map((member) => member.state)).toEqual(["idle", "working"]);
    expect(swarmIsWorking(working.swarm)).toBe(true);
    const stopped = applySwarmForumEvent(working, {
      type: "status",
      status: "stopped",
      updatedAt: "2026-11-02T00:00:00.000Z",
    }) as SwarmForumState;
    expect(stopped.swarm).toMatchObject({
      status: "stopped",
      updatedAt: "2026-11-02T00:00:00.000Z",
    });
    expect(swarmIsWorking(stopped.swarm)).toBe(false);
    expect(stopped.posts).toBe(appended.posts);
    expect(applySwarmForumEvent(stopped, { type: "deleted" })).toBe("deleted");
  });

  it("keeps what was new across the snapshot a reconnect sends", () => {
    const reconnected = applySwarmForumEvent(opened, {
      type: "snapshot",
      swarm,
      posts: [post(1, "ada"), post(2, "bo", 1), post(3, "ada"), post(4, "bo")],
    }) as SwarmForumState;
    expect(reconnected.openedAt).toBe(2);
    expect(reconnected.posts).toHaveLength(4);
  });
});

describe("swarmForumRows", () => {
  const posts = [
    post(1, "ada"),
    post(2, "bo"),
    post(3, "bo", 1),
    post(4, "ada", 3),
    post(5, "bo", 2),
    post(6, "ada", 4),
    // Its parent is older than the loaded window.
    post(7, "bo", 0),
  ];
  const shape = (rows: ReturnType<typeof swarmForumRows>) =>
    rows.map((row) => [row.post.number, row.depth, row.isNew]);

  it("nests replies under their parent and puts the latest conversation first", () => {
    expect(shape(swarmForumRows(posts, { author: null, seenThrough: 5 }))).toEqual([
      [7, 0, true],
      [1, 0, false],
      [3, 1, false],
      [4, 2, false],
      [6, 3, true],
      [2, 0, false],
      [5, 1, false],
    ]);
  });

  it("lists one author's posts flat, newest first", () => {
    expect(shape(swarmForumRows(posts, { author: "ada", seenThrough: 4 }))).toEqual([
      [6, 0, true],
      [4, 0, false],
      [1, 0, false],
    ]);
  });

  it("caps how far a long reply chain indents", () => {
    const chain = Array.from({ length: 8 }, (_, index) => post(index + 1, "ada", index || null));
    expect(swarmForumRows(chain, { author: null, seenThrough: 8 }).map((row) => row.depth)).toEqual(
      [0, 1, 2, 3, 4, 4, 4, 4],
    );
  });
});
