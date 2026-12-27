import {
  SwarmBoardEvidenceInput,
  type SwarmBoardActor,
  type SwarmBoardClaim,
  type SwarmBoardColumn,
  type SwarmBoardEvent,
  type SwarmBoardEvidence,
  type SwarmBoardStance,
} from "@t3tools/contracts/swarm";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { mSource, msg, type M, type Msg } from "gt-i18n";

export interface SwarmBoard {
  /** Every claim, lowest number first. */
  readonly claims: ReadonlyArray<SwarmBoardClaim>;
  readonly byNumber: ReadonlyMap<number, SwarmBoardClaim>;
}

export const EMPTY_SWARM_BOARD: SwarmBoard = { claims: [], byNumber: new Map() };

export type SwarmBoardResult = SwarmBoard | "deleted";

const boardOf = (claims: ReadonlyArray<SwarmBoardClaim>): SwarmBoard => ({
  claims,
  byNumber: new Map(claims.map((claim) => [claim.number, claim])),
});

/**
 * A snapshot brings every claim; every other event changes one. A claim that did not change keeps
 * its object, and a board nothing changed in is returned as it was, so its cards do not re-render.
 */
export function applySwarmBoardEvent(
  state: SwarmBoardResult | undefined,
  event: SwarmBoardEvent,
): SwarmBoardResult | undefined {
  if (state === "deleted" || event.type === "deleted") return "deleted";
  if (event.type === "snapshot") {
    const claims = event.claims.map((claim) => {
      const held = state?.byNumber.get(claim.number);
      return held !== undefined && held.revision === claim.revision ? held : claim;
    });
    return state !== undefined &&
      claims.length === state.claims.length &&
      claims.every((claim, index) => claim === state.claims[index])
      ? state
      : boardOf(claims);
  }
  if (state === undefined) return undefined;
  if (event.type === "removed") {
    return state.byNumber.has(event.number)
      ? boardOf(state.claims.filter((claim) => claim.number !== event.number))
      : state;
  }
  const held = state.byNumber.get(event.claim.number);
  if (held === undefined) {
    return boardOf(
      [...state.claims, event.claim].sort((left, right) => left.number - right.number),
    );
  }
  // An event sent before the snapshot was taken can arrive after it.
  if (event.claim.revision <= held.revision) return state;
  return boardOf(state.claims.map((claim) => (claim === held ? event.claim : claim)));
}

/** The order the columns are listed and switched in. */
export const SWARM_BOARD_COLUMNS = [
  "fact",
  "dubious",
  "false",
] as const satisfies ReadonlyArray<SwarmBoardColumn>;

/** Each column's claims: contested first, then the latest change first. */
export function swarmBoardColumns(claims: ReadonlyArray<SwarmBoardClaim>) {
  const columns: Record<SwarmBoardColumn, Array<SwarmBoardClaim>> = {
    fact: [],
    dubious: [],
    false: [],
  };
  for (const claim of claims) columns[claim.column].push(claim);
  for (const column of SWARM_BOARD_COLUMNS) {
    columns[column].sort(
      (left, right) =>
        Number(right.contested) - Number(left.contested) || right.revision - left.revision,
    );
  }
  return columns;
}

export const swarmBoardContestedCount = (claims: ReadonlyArray<SwarmBoardClaim>) =>
  claims.reduce((count, claim) => count + (claim.contested ? 1 : 0), 0);

const COLUMN_LABELS: Record<SwarmBoardColumn, string | Msg> = {
  fact: msg({ context: "evidence board column: claims that were checked and hold" })`Fact`,
  dubious: msg({ context: "evidence board column: claims that are not settled" })`Dubious`,
  false: msg({ context: "evidence board column: claims that were checked and do not hold" })`False`,
};
export const swarmBoardColumnLabel = (column: SwarmBoardColumn, resolve: M = mSource) =>
  resolve(COLUMN_LABELS[column]);

const COLUMN_HINTS: Record<SwarmBoardColumn, string | Msg> = {
  fact: msg("Checked and holds. Its evidence can be re-checked."),
  dubious: msg("Not settled: unchecked, or the evidence is thin or conflicting."),
  false: msg("Checked and does not hold. Kept so nobody re-derives it."),
};
export const swarmBoardColumnHint = (column: SwarmBoardColumn, resolve: M = mSource) =>
  resolve(COLUMN_HINTS[column]);

const COLUMN_EMPTY_TEXTS: Record<SwarmBoardColumn, string | Msg> = {
  fact: msg("Nothing checked yet."),
  dubious: msg("Nothing waiting to be checked."),
  false: msg("Nothing refuted yet."),
};
/** What a column with no claims shows. */
export const swarmBoardEmptyText = (column: SwarmBoardColumn, resolve: M = mSource) =>
  resolve(COLUMN_EMPTY_TEXTS[column]);

/**
 * An agent's handle, or a person as the forum names one: "you" for the client whose session on
 * the swarm's environment is `sessionId`, else the device label, else "someone".
 */
export function swarmBoardActorName(
  actor: SwarmBoardActor,
  sessionId: string | null | undefined,
  resolve: M = mSource,
): string {
  if (actor.handle !== null) return actor.handle;
  if (actor.session !== null && actor.session === sessionId) {
    return resolve(msg({ context: "names the reader, who acted on the evidence board" })`you`);
  }
  return (
    actor.label ??
    resolve(msg({ context: "an unnamed person acted on the evidence board" })`someone`)
  );
}

/** A Fact that only the agent that wrote it has checked. */
export const swarmBoardSelfChecked = (
  claim: Pick<SwarmBoardClaim, "column" | "createdBy" | "checkedBy">,
) =>
  claim.column === "fact" &&
  claim.createdBy.handle !== null &&
  claim.checkedBy.length > 0 &&
  claim.checkedBy.every((actor) => actor.handle === claim.createdBy.handle);

/** Why the claim cannot move to `to` yet, or null when it can. The server refuses the same moves. */
export function swarmBoardMoveBlock(
  claim: Pick<SwarmBoardClaim, "supporting" | "opposing">,
  to: SwarmBoardColumn,
  resolve: M = mSource,
): string | null {
  if (to === "fact" && claim.supporting === 0) {
    return resolve(msg("Add supporting evidence before moving this to Fact."));
  }
  if (to === "false" && claim.opposing === 0) {
    return resolve(msg("Add opposing evidence before moving this to False."));
  }
  return null;
}

/** A claim card's one accessible label. */
export function swarmBoardCardLabel(
  claim: Pick<
    SwarmBoardClaim,
    "number" | "column" | "statement" | "supporting" | "opposing" | "contested"
  >,
  resolve: M = mSource,
): string {
  const column = swarmBoardColumnLabel(claim.column, resolve);
  const { number, statement, supporting, opposing } = claim;
  return claim.contested
    ? resolve(
        msg`claim ${{ number }}, ${{ column }}, contested, ${{ supporting }} supporting, ${{ opposing }} opposing: ${{ statement }}`,
      )
    : resolve(
        msg`claim ${{ number }}, ${{ column }}, ${{ supporting }} supporting, ${{ opposing }} opposing: ${{ statement }}`,
      );
}

export type SwarmEvidenceSource = "post" | "file" | "url" | "output";

/** What an Add evidence form holds until it is sent. `value` is the text of the chosen source. */
export interface SwarmEvidenceDraft {
  readonly stance: SwarmBoardStance;
  readonly source: SwarmEvidenceSource;
  readonly value: string;
  readonly note: string;
}

const isEvidenceInput = Schema.is(SwarmBoardEvidenceInput);

/**
 * The evidence item a draft sends, or the field that keeps it from being sent: `value` when the
 * source is empty or not one the server takes (not a post number, not an http link, too long),
 * `note` when the note is empty or too long.
 */
export function swarmEvidenceDraftInput(
  draft: SwarmEvidenceDraft,
):
  | { readonly input: SwarmBoardEvidenceInput; readonly missing: null }
  | { readonly input: null; readonly missing: "value" | "note" } {
  const value = draft.value.trim();
  const post = /^#?(\d+)$/.exec(value)?.[1];
  const source = draft.source === "post" ? { post: Number(post) } : { [draft.source]: value };
  const input = { stance: draft.stance, note: draft.note.trim(), ...source };
  if (value === "" || (draft.source === "post" && post === undefined)) {
    return { input: null, missing: "value" };
  }
  if (isEvidenceInput(input)) return { input, missing: null };
  return { input: null, missing: isEvidenceInput({ ...input, note: "-" }) ? "note" : "value" };
}

const LINE_SUFFIX = /:\d+(?:-\d+)?$/;

/** `file` relative to the root that holds it, keeping its `:line`. Absolute when none does. */
function shortenedEvidencePath(file: string, roots: ReadonlyArray<string | null | undefined>) {
  const suffix = LINE_SUFFIX.exec(file)?.[0] ?? "";
  const path = suffix === "" ? file : file.slice(0, -suffix.length);
  let shortest = path;
  for (const root of roots) {
    const relative = workspaceRelativeFilePath(path, root);
    if (relative !== null && relative !== "." && relative.length < shortest.length) {
      shortest = relative;
    }
  }
  return `${shortest}${suffix}`;
}

/**
 * An evidence item as Markdown for the client's own renderer: the note, then each source it
 * carries. A file is a link to its absolute path, shown relative to the root in `roots` that
 * holds it; a URL is an autolink; output is a code block. A `post` source is not Markdown:
 * clients draw it as the post chip.
 */
export function swarmEvidenceMarkdown(
  evidence: Pick<SwarmBoardEvidence, "note" | "file" | "url" | "output">,
  roots: ReadonlyArray<string | null | undefined>,
): string {
  const blocks = [evidence.note];
  if (evidence.file !== null) {
    const text = shortenedEvidencePath(evidence.file, roots).replace(/[\\`*_[\]<>~&]/g, "\\$&");
    blocks.push(`[${text}](<${evidence.file.replace(/[\\<>]/g, "\\$&")}>)`);
  }
  if (evidence.url !== null) {
    blocks.push(`<${evidence.url.replaceAll("<", "%3C").replaceAll(">", "%3E")}>`);
  }
  if (evidence.output !== null) {
    let longestRun = 0;
    for (const run of evidence.output.matchAll(/`+/g)) {
      longestRun = Math.max(longestRun, run[0].length);
    }
    const fence = "`".repeat(Math.max(3, longestRun + 1));
    blocks.push(`${fence}\n${evidence.output}\n${fence}`);
  }
  return blocks.join("\n\n");
}
