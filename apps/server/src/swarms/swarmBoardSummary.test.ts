import { expect, it } from "vite-plus/test";
import { boardClaims, claimForAgent, type BoardClaimRow } from "./swarmBoardSummary.ts";

type Column = BoardClaimRow["column"];
const agent = (handle: string) => ({
  authorKind: "agent" as const,
  authorHandle: handle,
  authorLabel: null,
  authorSession: null,
});
const person = (session: string) => ({
  authorKind: "user" as const,
  authorHandle: "",
  authorLabel: "Chrome on macOS",
  authorSession: session,
});

/** One claim's summary from the moves of its current stay and the newest evidence seq per side. */
const summary = (
  column: Column,
  stay: ReadonlyArray<readonly [seq: number, by: ReturnType<typeof agent | typeof person>]>,
  newest: { readonly supports?: number; readonly opposes?: number } = {},
) => {
  const [claim] = boardClaims(
    [
      {
        number: 1,
        column,
        statement: "The lexer accepts trailing commas.",
        ...agent("ada"),
        createdAt: "2026-01-01T00:00:00.000Z",
        enteredSeq: stay[0]?.[0] ?? 1,
        changedSeq: 9,
      },
    ],
    (["supports", "opposes"] as const).flatMap((stance) =>
      newest[stance] === undefined
        ? []
        : [{ claimNumber: 1, stance, count: 1, newestSeq: newest[stance] }],
    ),
    stay.map(([seq, by]) => ({ claimNumber: 1, seq, ...by })),
  );
  return claim!;
};

const ada = agent("ada");
const bo = agent("bo");

it.each([
  ["a claim nobody moved", summary("dubious", []), [], false, false],
  ["its author's check", summary("fact", [[2, ada]], { supports: 2 }), ["ada"], false, false],
  [
    "each member once, first first",
    summary("fact", [
      [2, ada],
      [5, bo],
      [6, ada],
    ]),
    ["ada", "bo"],
    false,
    false,
  ],
  [
    "a check that predates the evidence against it does not count",
    summary(
      "fact",
      [
        [2, ada],
        [5, bo],
      ],
      { opposes: 4 },
    ),
    ["bo"],
    false,
    false,
  ],
  [
    "evidence against it after its last check contests it",
    summary(
      "fact",
      [
        [2, ada],
        [5, bo],
      ],
      { opposes: 7 },
    ),
    [],
    true,
    false,
  ],
  [
    "evidence added in the same call as a move is answered by it",
    summary("fact", [[2, ada]], { opposes: 2 }),
    ["ada"],
    false,
    false,
  ],
  ["support contests a refutation", summary("false", [[3, bo]], { supports: 4 }), [], true, false],
  [
    "more refutation does not contest one",
    summary("false", [[3, bo]], { opposes: 9 }),
    ["bo"],
    false,
    false,
  ],
  [
    "a person's verdict holds it",
    summary("fact", [
      [2, ada],
      [4, person("session-1")],
    ]),
    ["ada", "session-1"],
    false,
    true,
  ],
  [
    "a person's move to dubious hands it back",
    summary("dubious", [[4, person("session-1")]], { supports: 2, opposes: 3 }),
    ["session-1"],
    false,
    false,
  ],
  [
    "at most eight",
    summary(
      "fact",
      Array.from({ length: 9 }, (_, index) => [index + 2, agent(`agent-${index}`)] as const),
    ),
    Array.from({ length: 8 }, (_, index) => `agent-${index}`),
    false,
    false,
  ],
])("boardClaims: %s", (_name, claim, checkedBy, contested, placedByPerson) => {
  expect(claim.checkedBy.map((actor) => actor.handle ?? actor.session)).toEqual(checkedBy);
  expect([claim.contested, claim.placedByPerson]).toEqual([contested, placedByPerson]);
});

it("names no client to agents and leaves out what is zero or false", () => {
  expect(claimForAgent(summary("dubious", []))).toEqual({
    claim: 1,
    column: "dubious",
    statement: "The lexer accepts trailing commas.",
    by: "ada",
    supporting: 0,
    checkedBy: [],
  });
  // Two of the user's devices are one `user` to an agent.
  expect(
    claimForAgent(
      summary(
        "false",
        [
          [3, person("session-1")],
          [4, person("session-2")],
        ],
        { supports: 5, opposes: 2 },
      ),
    ),
  ).toMatchObject({
    opposing: 1,
    checkedBy: [],
    contested: true,
    placedByUser: true,
  });
  expect(
    claimForAgent(
      summary("false", [
        [3, person("session-1")],
        [4, person("session-2")],
      ]),
    ).checkedBy,
  ).toEqual(["user"]);
});
