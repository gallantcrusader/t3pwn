import { CommandId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  SwarmId,
  type Swarm,
  type SwarmBoardClaim,
  type SwarmDirectoryEntry,
  type SwarmForumPost,
} from "@t3tools/contracts/swarm";
import { describe, expect, it } from "vite-plus/test";
import { previewThreads } from "../threadRowPreviewThreads.ts";
import { applySwarmBoardEvent, swarmBoardColumns, type SwarmBoard } from "./swarmBoard.ts";
import { swarmPostExcerpt, swarmPostReferences } from "./swarmPosts.ts";
import {
  applySwarmDirectoryEvent,
  applySwarmForumEvent,
  isOwnSwarmPost,
  SWARM_PEOPLE,
  SWARM_START_DRAFT,
  swarmAgents,
  swarmAgentTone,
  swarmForumHasOlder,
  swarmForumRows,
  swarmIsWorking,
  swarmMemberRowTitle,
  swarmStartInput,
  withOlderSwarmPosts,
  withSwarmAgentCount,
  type SwarmDirectory,
  type SwarmForumState,
} from "./swarms.ts";

/** A null handle is a person's post, from the client session "phone". */
const post = (number: number, authorHandle: string | null, replyTo: number | null = null) =>
  ({
    number,
    authorHandle,
    authorLabel: authorHandle === null ? "T3 Code on iPhone" : null,
    authorSession: authorHandle === null ? "phone" : null,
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
    // A member's worktree is bound after the snapshot; an event without a root keeps the one held.
    const rooted = [
      { type: "member", handle: "bo", state: "working", root: "/worktrees/bo" } as const,
      { type: "member", handle: "bo", state: "missing" } as const,
    ].reduce<SwarmForumState>(
      (state, event) => applySwarmForumEvent(state, event) as SwarmForumState,
      working,
    );
    expect(rooted.swarm.members.map(({ state, root }) => [state, root])).toEqual([
      ["idle", undefined],
      ["missing", "/worktrees/bo"],
    ]);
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

describe("applySwarmBoardEvent", () => {
  const claim = (number: number, revision: number, patch: Partial<SwarmBoardClaim> = {}) =>
    ({
      number,
      column: "dubious",
      statement: `Claim ${number}`,
      createdBy: { handle: "ada", label: null, session: null },
      supporting: 0,
      opposing: 0,
      checkedBy: [],
      contested: false,
      placedByPerson: false,
      revision,
      ...patch,
    }) satisfies SwarmBoardClaim;
  const first = claim(1, 1);
  const second = claim(2, 2);
  const opened = applySwarmBoardEvent(undefined, {
    type: "snapshot",
    claims: [first, second],
  }) as SwarmBoard;

  it("waits for a snapshot, takes only newer claims and keeps what did not change", () => {
    expect(applySwarmBoardEvent(undefined, { type: "claim", claim: first })).toBeUndefined();
    // A claim event sent before the snapshot was taken arrives after it.
    expect(
      applySwarmBoardEvent(opened, { type: "claim", claim: claim(2, 2, { column: "fact" }) }),
    ).toBe(opened);
    expect(
      applySwarmBoardEvent(opened, { type: "claim", claim: claim(2, 1, { column: "fact" }) }),
    ).toBe(opened);
    // An equal snapshot, as a reconnect sends, re-renders nothing.
    expect(
      applySwarmBoardEvent(opened, { type: "snapshot", claims: [{ ...first }, { ...second }] }),
    ).toBe(opened);
    expect(applySwarmBoardEvent(opened, { type: "removed", number: 9 })).toBe(opened);

    const moved = applySwarmBoardEvent(opened, {
      type: "claim",
      claim: claim(2, 3, { column: "fact", supporting: 1 }),
    }) as SwarmBoard;
    expect(moved.byNumber.get(2)).toMatchObject({ column: "fact", revision: 3 });
    expect(moved.byNumber.get(1)).toBe(first);

    const added = applySwarmBoardEvent(moved, {
      type: "claim",
      claim: claim(3, 4, { column: "fact", contested: true }),
    }) as SwarmBoard;
    expect(added.claims.map((each) => each.number)).toEqual([1, 2, 3]);
    // Contested first, then the latest change first.
    const columns = swarmBoardColumns([...added.claims, claim(4, 5, { column: "fact" })]);
    expect(columns.fact.map((each) => each.number)).toEqual([3, 4, 2]);
    expect(columns.dubious).toEqual([first]);
    expect(columns.false).toEqual([]);

    const removed = applySwarmBoardEvent(added, { type: "removed", number: 2 }) as SwarmBoard;
    expect(removed.claims.map((each) => each.number)).toEqual([1, 3]);
    expect(removed.byNumber.has(2)).toBe(false);
    expect(applySwarmBoardEvent(removed, { type: "deleted" })).toBe("deleted");
    expect(applySwarmBoardEvent("deleted", { type: "claim", claim: first })).toBe("deleted");
  });
});

describe("swarmPostReferences", () => {
  const fence = "```";
  it.each([
    ["cites earlier posts and claims", "As #3 says, see claim 7 and #5.", 9, [3, 5], [7]],
    ["reads `claim #7` as one reference", "Claim #7 holds, CLAIM 2 does not.", 9, [], [7, 2]],
    ["drops its own number and later ones", "#9 #10 #0 and #8", 9, [8], []],
    ["lists each reference once", "#2, #2 and claim 4, claim 4", 9, [2], [4]],
    ["skips code spans", "run `git show #3` or ``claim 4 `x` `` then #2", 9, [2], []],
    ["skips fenced code", `#1\n${fence}sh\ngh pr view #2\nclaim 3\n${fence}\nclaim 4`, 9, [1], [4]],
    [
      "skips a fence nested in a list item, across its blank line",
      `10. Ran it:\n\n    ${fence}\n    same as PR #3\n\n    claim 2 upstream\n    ${fence}\n#4`,
      9,
      [4],
      [],
    ],
    [
      "skips a fence opened on the bullet's line",
      `- ${fence}\n  #3\n\n  #6\n  ${fence}\n> ${fence}\n> claim 2\n> ${fence}\n#4`,
      9,
      [4],
      [],
    ],
    [
      "keeps a fence open across a deeper fence inside it",
      `${fence}md\n- step:\n    ${fence}\n    #2\n    ${fence}\n#3\n${fence}\n#4`,
      9,
      [4],
      [],
    ],
    [
      "skips link destinations and bare links",
      "[the log](out/run#3.txt) <https://x.test/#4> https://x.test/?q=#5 [#6](a.md)",
      9,
      [6],
      [],
    ],
    ["needs a boundary before the number sign", "issue#3 a/#4 &#35; C#5 (#6)", 9, [6], []],
    [
      "stops at eight",
      "#1 #2 #3 #4 #5 claim 1 claim 2 claim 3 claim 4 #6",
      99,
      [1, 2, 3, 4, 5],
      [1, 2, 3],
    ],
  ])("%s", (_name, body, own, posts, claims) => {
    expect(swarmPostReferences(body, own)).toEqual({ posts, claims });
  });
});

describe("swarmPostExcerpt", () => {
  it.each([
    [
      "drops strong markers",
      "**@bo: Final summary - parser implementation complete**",
      "@bo: Final summary - parser implementation complete",
    ],
    ["takes the first line that says something", "\n  \n---\n## Lexer *done*\nmore", "Lexer done"],
    ["drops list and quote markers", "> - [x] 1. ~~old~~ _new_ plan", "old new plan"],
    [
      "reduces links to their text",
      "See [the `run` log](out/run.log), ![shot](a.png) and <https://x.test/a>",
      "See the run log, shot and https://x.test/a",
    ],
    [
      "keeps what is not a marker",
      "#3: `a_b * c_d` in snake_case_name, 2*3*4 and *.ts",
      "#3: a_b * c_d in snake_case_name, 2*3*4 and *.ts",
    ],
    ["reads past a fence line", "```sh\npnpm   test\tgrammar\n```", "pnpm test grammar"],
    ["keeps fenced code as written", "```ts\nconst __init__ = 1;\n```", "const __init__ = 1;"],
    ["cuts a long line", `**${"word ".repeat(40)}end**`, `${"word ".repeat(23)}word…`],
    ["is empty for a body of markers", "---\n```\n```", ""],
  ])("%s", (_name, body, excerpt) => {
    expect(swarmPostExcerpt(body)).toBe(excerpt);
  });
});

describe("older forum posts", () => {
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, index) => post(from + index, "ada"));
  const numbers = (posts: ReadonlyArray<SwarmForumPost>) =>
    posts.length === 0 ? [] : [posts[0]!.number, posts.at(-1)!.number, posts.length];
  const snapshot = (state: SwarmForumState | undefined, from: number, to: number) =>
    applySwarmForumEvent(state, {
      type: "snapshot",
      swarm,
      posts: range(from, to),
    }) as SwarmForumState;

  it("puts a page in front of the loaded posts, each once", () => {
    const loaded = range(3, 4);
    expect(numbers(withOlderSwarmPosts(loaded, range(1, 3)))).toEqual([1, 4, 4]);
    expect(withOlderSwarmPosts(loaded, [post(3, "ada")])).toBe(loaded);
    expect(swarmForumHasOlder(loaded, true)).toBe(true);
    // A server from before `forumPage` has nothing to ask.
    expect(swarmForumHasOlder(loaded, false)).toBe(false);
    expect(swarmForumHasOlder(range(1, 4), true)).toBe(false);
  });

  it("keeps one run of posts across a reconnect, and refills a hole from its newest side", () => {
    let forum = snapshot(undefined, 61, 260);
    let older = withOlderSwarmPosts([], range(1, 60));
    for (const each of range(261, 300)) {
      forum = applySwarmForumEvent(forum, { type: "post", post: each }) as SwarmForumState;
    }
    // The reconnect's window starts inside the posts held, so nothing is missing.
    forum = snapshot(forum, 101, 300);
    expect(numbers(withOlderSwarmPosts(forum.posts, older))).toEqual([1, 300, 300]);

    // Its window starts past them: the posts below the hole wait until the hole is loaded.
    forum = snapshot(forum, 501, 700);
    const merged = withOlderSwarmPosts(forum.posts, older);
    expect(numbers(merged)).toEqual([501, 700, 200]);
    expect(swarmForumHasOlder(merged, true)).toBe(true);
    older = withOlderSwarmPosts(older, range(401, 500));
    expect(numbers(withOlderSwarmPosts(forum.posts, older))).toEqual([401, 700, 300]);
    older = withOlderSwarmPosts(older, range(301, 400));
    expect(numbers(withOlderSwarmPosts(forum.posts, older))).toEqual([301, 700, 400]);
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

  it("threads people's posts with the agents' and filters them as their own author", () => {
    const withPeople = [...posts, post(8, null, 6), post(9, "bo", 8), post(10, null)];
    expect(
      swarmForumRows(withPeople, { author: null, seenThrough: 10 })
        .slice(0, 7)
        .map((row) => [row.post.number, row.depth]),
    ).toEqual([
      [10, 0],
      [1, 0],
      [3, 1],
      [4, 2],
      [6, 3],
      [8, 4],
      [9, 4],
    ]);
    expect(shape(swarmForumRows(withPeople, { author: SWARM_PEOPLE, seenThrough: 9 }))).toEqual([
      [10, 0, true],
      [8, 0, false],
    ]);
    expect(isOwnSwarmPost(withPeople[7]!, "phone")).toBe(true);
    expect(isOwnSwarmPost(withPeople[7]!, "laptop")).toBe(false);
    // An agent's post has no session, and neither does a client that has not been told its own.
    expect(isOwnSwarmPost(withPeople[0]!, null)).toBe(false);
  });

  it("caps how far a long reply chain indents", () => {
    const chain = Array.from({ length: 8 }, (_, index) => post(index + 1, "ada", index || null));
    expect(swarmForumRows(chain, { author: null, seenThrough: 8 }).map((row) => row.depth)).toEqual(
      [0, 1, 2, 3, 4, 4, 4, 4],
    );
  });
});

const directoryEntry = (
  id: string,
  members: ReadonlyArray<readonly [handle: string, instanceId: string]>,
  status: SwarmDirectoryEntry["status"] = "running",
): SwarmDirectoryEntry => ({
  id: SwarmId.make(id),
  projectId: ProjectId.make("project"),
  title: "Port the parser",
  status,
  createdAt: "2026-11-01T00:00:00.000Z",
  members: members.map(([handle, instanceId], ordinal) => ({
    handle,
    ordinal,
    threadId: ThreadId.make(`${id}-${handle}`),
    instanceId: ProviderInstanceId.make(instanceId),
  })),
});

describe("applySwarmDirectoryEvent", () => {
  const first = directoryEntry("first", [["ada", "codex"]]);
  const second = directoryEntry("second", [["bo", "codex"]]);
  const opened = applySwarmDirectoryEvent(undefined, {
    type: "snapshot",
    swarms: [second, first],
  }) as SwarmDirectory;

  it("waits for a snapshot and keeps what did not change", () => {
    expect(applySwarmDirectoryEvent(undefined, { type: "upsert", swarm: first })).toBeUndefined();
    expect(opened.byThreadId.get(ThreadId.make("first-ada"))).toBe(first);
    // An equal snapshot or upsert, as a reconnect sends, re-renders nothing.
    expect(
      applySwarmDirectoryEvent(opened, {
        type: "snapshot",
        swarms: [{ ...second }, { ...first }],
      }),
    ).toBe(opened);
    expect(applySwarmDirectoryEvent(opened, { type: "upsert", swarm: { ...first } })).toBe(opened);
    expect(
      applySwarmDirectoryEvent(opened, { type: "removed", swarmId: SwarmId.make("gone") }),
    ).toBe(opened);

    const stopped = applySwarmDirectoryEvent(opened, {
      type: "upsert",
      swarm: { ...first, status: "stopped" },
    }) as SwarmDirectory;
    expect(stopped.swarms.get("first")?.status).toBe("stopped");
    expect(stopped.swarms.get("second")).toBe(second);
    expect(stopped.revision).toBe(opened.revision + 1);

    const third = directoryEntry("third", [["cy", "codex"]]);
    const started = applySwarmDirectoryEvent(stopped, {
      type: "upsert",
      swarm: third,
    }) as SwarmDirectory;
    expect([...started.swarms.keys()]).toEqual(["third", "second", "first"]);

    const removed = applySwarmDirectoryEvent(started, {
      type: "removed",
      swarmId: second.id,
    }) as SwarmDirectory;
    expect([...removed.swarms.keys()]).toEqual(["third", "first"]);
    expect(removed.byThreadId.has(ThreadId.make("second-bo"))).toBe(false);
  });
});

describe("swarmAgents", () => {
  // The fixed samples, one per row status.
  const [working, input, done, approval, , waiting, failed, idle] = previewThreads({
    environmentId: EnvironmentId.make("environment-1"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    now: Date.parse("2026-06-02T00:00:00.000Z"),
    random: null,
  }).map((sample) => sample.thread);

  it("orders agents by provider, then by the order they were spawned", () => {
    const entry = directoryEntry("swarm", [
      ["ada", "claude"],
      ["bo", "codex"],
      ["cy", "claude"],
      ["dee", "codex-work"],
      ["eli", "unknown"],
      ["fay", "codex"],
    ]);
    const drivers: Record<string, string> = {
      claude: "claudeAgent",
      codex: "codex",
      "codex-work": "codex",
    };
    const agents = swarmAgents(entry, {
      threadOf: (threadId) => (threadId === "swarm-bo" ? working : undefined),
      driverKindOf: (instanceId) =>
        drivers[instanceId] === undefined
          ? undefined
          : ProviderDriverKind.make(drivers[instanceId]),
    });
    // Both Codex instances list together, each instance in the order of its first agent.
    expect(agents.map((agent) => agent.handle)).toEqual(["ada", "cy", "bo", "fay", "dee", "eli"]);
    // A member whose thread is not loaded still has an icon.
    expect(agents.map((agent) => agent.tone)).toEqual([
      "idle",
      "idle",
      "working",
      "idle",
      "idle",
      "idle",
    ]);
  });

  it("reads each agent's tone from its thread", () => {
    expect([working, waiting, input, approval, failed, done, idle].map(swarmAgentTone)).toEqual([
      "working",
      "working",
      "attention",
      "attention",
      "failed",
      "done",
      "idle",
    ]);
    // Its own turn ended while the subagents it started still run.
    expect(swarmAgentTone({ ...idle!, runningSubagentCount: 2 })).toBe("working");
    expect(swarmAgentTone({ ...idle!, deletedAt: "2026-06-01T00:00:00.000Z" })).toBe("missing");
    expect(swarmAgentTone(undefined)).toBe("idle");
  });

  it("titles a member's row with its handle until the thread is renamed", () => {
    const member = { handle: "ada", title: "Port the parser" };
    expect(swarmMemberRowTitle("ada · Port the parser", member)).toBe("ada");
    expect(swarmMemberRowTitle("Lexer rewrite", member)).toBe("Lexer rewrite");
  });
});

it("builds a swarm's start input from the form's draft", () => {
  const model = (name: string) => ({ instanceId: ProviderInstanceId.make("codex"), model: name });
  const options = {
    commandId: CommandId.make("command"),
    projectId: ProjectId.make("project"),
    runtimeMode: "full-access" as const,
    fallback: model("default"),
  };
  const draft = { ...SWARM_START_DRAFT, goal: "  Port the parser.  " };
  expect(swarmStartInput(SWARM_START_DRAFT, options)).toBeNull();
  expect(swarmStartInput(draft, { ...options, fallback: null })).toBeNull();
  expect(swarmStartInput(draft, options)).toEqual({
    commandId: options.commandId,
    projectId: options.projectId,
    goal: "Port the parser.",
    members: [1, 2, 3].map(() => ({ modelSelection: model("default") })),
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  // A new agent starts on the model of the one before it; an agent left unset keeps the default.
  const chosen = { ...draft, models: [null, model("large")], workspace: "root" as const };
  expect(
    swarmStartInput(withSwarmAgentCount(chosen, 3), { ...options, creationSource: "mobile" }),
  ).toMatchObject({
    members: ["default", "large", "large"].map((name) => ({ modelSelection: model(name) })),
    workspaceStrategy: { type: "root" },
    creationSource: "mobile",
  });
  expect(withSwarmAgentCount(chosen, 1).models).toEqual([null]);
});
