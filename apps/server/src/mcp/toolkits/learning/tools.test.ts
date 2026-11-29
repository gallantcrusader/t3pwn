import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { LearningToolkit } from "./tools.ts";

it.effect(
  "decodes bounded lessons and refuses malformed citations and unbounded search requests",
  () =>
    Effect.gen(function* () {
      const record = Schema.decodeUnknownEffect(
        LearningToolkit.tools.t3_learning_record.parametersSchema,
      );
      const input = {
        text: "Check the normalized path before opening it.",
        sources: [{ file: "src/files.ts", startLine: 10, endLine: 20 }],
      };
      assert.deepStrictEqual(
        yield* record({ ...input, projectId: "other-project", threadId: "other-thread" }),
        input,
      );
      for (const invalid of [
        { ...input, text: " " },
        { ...input, text: "x".repeat(8001) },
        { ...input, sources: [] },
        { ...input, sources: [{ file: "src/files.ts", startLine: 0, endLine: 20 }] },
        { ...input, sources: [{ file: "src/files.ts", startLine: 20, endLine: 10 }] },
      ])
        assert.isTrue((yield* Effect.exit(record(invalid)))._tag === "Failure");
      const search = Schema.decodeUnknownEffect(
        LearningToolkit.tools.t3_learning_search.parametersSchema,
      );
      for (const invalid of [
        { limit: 0 },
        { limit: 51 },
        { limit: 1.5 },
        { query: "x".repeat(501) },
      ])
        assert.isTrue((yield* Effect.exit(search(invalid)))._tag === "Failure");
    }),
);

it("gives agents no way to approve, discard or read suggested lessons", () => {
  assert.deepStrictEqual(Object.keys(LearningToolkit.tools), [
    "t3_learning_search",
    "t3_learning_record",
    "t3_security_skills_list",
    "t3_security_skills_load",
  ]);
});
