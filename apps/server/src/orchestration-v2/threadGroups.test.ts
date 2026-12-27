import { swarmTag } from "@t3tools/contracts/swarm";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "vite-plus/test";
import { newGroupFor } from "./threadGroups.ts";

const listed = {
  parentThreadId: null,
  relationshipToParent: null,
  rootThreadId: ThreadId.make("thread-1"),
};

it("keeps a Myanmar vowel sign with its letter when the name is cut", () => {
  const group = newGroupFor({
    title: `${"a".repeat(79)}ပါ`,
    lineage: listed,
  });
  assert.equal(group?.name, "a".repeat(79));
});

it("makes no group for a thread that carries a swarm's tag", () => {
  const thread = { title: "ada · Port the parser.", lineage: listed };
  assert.equal(newGroupFor({ ...thread, tags: ["parser"] })?.name, thread.title);
  assert.isUndefined(newGroupFor({ ...thread, tags: ["parser", swarmTag("swarm-1")] }));
});
