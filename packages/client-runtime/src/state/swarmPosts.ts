import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import {
  SWARM_POST_MAX_FILES,
  SwarmPostBody,
  type Swarm,
  type SwarmForumPost,
  type SwarmPostFile,
} from "@t3tools/contracts/swarm";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/mediaPreview";
import * as Schema from "effect/Schema";
import { mSource, msg, type M } from "gt-i18n";

/** How many reference chips a post shows. */
const MAX_REFERENCES = 8;
// Stands where code or a link destination was, so the text on either side stays apart.
const HIDDEN = "\u0000";
// A fence sits at any depth of list items and block quotes, and may open on a bullet's own line.
// A backtick fence's opening line holds no other backtick: with one, the line is a code span.
const FENCE_OPEN = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+|>[ \t]*)*(?:(`{3,})[^`]*|(~{3,}).*)$/;
const FENCE_CLOSE = /^[ \t>]*(`+|~+)\s*$/;
const BLANK_LINE = /(\n[ \t]*\n)/;
const LINK_DESTINATION = /\]\((?:[^()\n]|\([^()\n]*\))*\)/g;
const AUTOLINK = /<[a-z][a-z0-9+.-]*:[^<>\s]*>/gi;
const BARE_URL = /\bhttps?:\/\/[^\s<>]+/gi;
const REFERENCE = /\bclaim #?(\d+)\b|(?<![\w/&#])#(\d+)\b/gi;

interface Fence {
  readonly mark: string;
  readonly length: number;
  readonly column: number;
}

/** The fence a line leaves open: the one it opens, none when it closes one, else the one before. */
function fenceAfter(fence: Fence | undefined, line: string): Fence | undefined {
  if (fence === undefined) {
    const opening = FENCE_OPEN.exec(line);
    const open = opening?.[1] ?? opening?.[2];
    return open === undefined
      ? undefined
      : { mark: open.charAt(0), length: open.length, column: line.indexOf(open) };
  }
  const close = FENCE_CLOSE.exec(line)?.[1];
  // Four or more columns deeper than the opener is code inside the fence, not its close.
  const closes =
    close !== undefined &&
    close.startsWith(fence.mark) &&
    close.length >= fence.length &&
    line.indexOf(close) < fence.column + 4;
  return closes ? undefined : fence;
}

function withoutFencedCode(body: string) {
  let fence: Fence | undefined;
  return body
    .split("\n")
    .map((line) => {
      const before = fence;
      fence = fenceAfter(fence, line);
      return before === undefined && fence === undefined ? line : HIDDEN;
    })
    .join("\n");
}

/** A code span opens with a run of backticks and closes at the next run of the same length. */
function withoutInlineCode(paragraph: string) {
  const runs = [...paragraph.matchAll(/`+/g)];
  let prose = "";
  let from = 0;
  for (let index = 0; index < runs.length; index += 1) {
    const open = runs[index]!;
    const close = runs.slice(index + 1).find((run) => run[0].length === open[0].length);
    if (close === undefined) continue;
    prose += `${paragraph.slice(from, open.index)}${HIDDEN}`;
    from = close.index + close[0].length;
    index = runs.indexOf(close);
  }
  return prose + paragraph.slice(from);
}

/** The body with fenced code, code spans and link destinations taken out. */
const swarmPostProse = (body: string) =>
  withoutFencedCode(body)
    .split(BLANK_LINE)
    .map(withoutInlineCode)
    .join("")
    .replace(LINK_DESTINATION, `]${HIDDEN}`)
    .replace(AUTOLINK, HIDDEN)
    .replace(BARE_URL, HIDDEN);

export interface SwarmPostReferences {
  /** Earlier posts the body cites as `#12`. */
  readonly posts: ReadonlyArray<number>;
  /** Board claims the body cites as `claim 7`. The board may not hold them. */
  readonly claims: ReadonlyArray<number>;
}

/**
 * The posts and claims a post's body cites, each once, in the order written and at most eight in
 * all. `own` is the post's number: a post cites only earlier ones, which also drops most
 * pull-request numbers.
 */
export function swarmPostReferences(body: string, own: number): SwarmPostReferences {
  const posts: Array<number> = [];
  const claims: Array<number> = [];
  for (const match of swarmPostProse(body).matchAll(REFERENCE)) {
    if (posts.length + claims.length === MAX_REFERENCES) break;
    const claim = match[1] === undefined ? undefined : Number(match[1]);
    const post = match[2] === undefined ? undefined : Number(match[2]);
    if (claim !== undefined && Number.isSafeInteger(claim) && claim >= 1) {
      if (!claims.includes(claim)) claims.push(claim);
    } else if (post !== undefined && post >= 1 && post < own && !posts.includes(post)) {
      posts.push(post);
    }
  }
  return { posts, claims };
}

export interface SwarmAuthorWorkspace {
  /** The author's thread, through which its files open. Absent when files open against the project. */
  readonly threadId?: ThreadId;
  /** What a relative path the author wrote is relative to. */
  readonly root: string;
}

/**
 * Where an author's paths resolve: an agent's own workspace through its thread. A person (a null
 * handle), a member whose thread is gone and a member an older server sent without a root resolve
 * against the project root with no thread.
 */
export function swarmAuthorWorkspace(
  handle: string | null,
  swarm: Pick<Swarm, "members">,
  projectRoot: string,
): SwarmAuthorWorkspace {
  const member =
    handle === null ? undefined : swarm.members.find((candidate) => candidate.handle === handle);
  return member === undefined || member.state === "missing" || member.root === undefined
    ? { root: projectRoot }
    : { threadId: member.threadId, root: member.root };
}

/** Whether a post's workspace file shows as a thumbnail: an image within the chat's image cap. */
export const swarmPostFileIsImage = (file: Pick<SwarmPostFile, "name" | "sizeBytes">) =>
  isWorkspaceImagePreviewPath(file.name) && file.sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES;

/** The draft with `token` (`#12`, `claim 7`, `@ada`) added at its end, ready for more typing. */
export const withSwarmToken = (text: string, token: string) =>
  `${text}${text === "" || /\s$/.test(text) ? "" : " "}${token} `;

/** A file a person picked for a post. `image`: it uploads as an image attachment. */
export interface SwarmUploadPick {
  readonly name: string;
  readonly sizeBytes: number;
  readonly image: boolean;
}

/**
 * Why a pick cannot be added to a draft that holds `held` uploads, or null when all of it can.
 * Checked before any upload starts: the pickers' own limits are looser than a post's.
 */
export function swarmUploadPickBlock(
  input: { readonly picked: ReadonlyArray<SwarmUploadPick>; readonly held: number },
  resolve: M = mSource,
): string | null {
  if (input.held + input.picked.length > SWARM_POST_MAX_FILES) {
    return resolve(msg("A post takes up to 8 files."));
  }
  for (const { name, sizeBytes, image } of input.picked) {
    if (sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
      return resolve(msg`${{ name }} is larger than 50 MB.`);
    }
    if (image && sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      return resolve(msg`${{ name }} is larger than 10 MB.`);
    }
  }
  return null;
}

const isPostBody = Schema.is(SwarmPostBody);

/** `empty` and `uploading` need no words: there is nothing to send, or the upload chips say it. */
export type SwarmPostDraftBlock =
  | { readonly reason: "empty" | "uploading"; readonly message: null }
  | { readonly reason: "needs-body" | "too-long"; readonly message: string };

/**
 * Why a draft cannot be sent, or null when it can. `uploads` counts the files the draft holds and
 * `uploading` says one of them is still on its way.
 */
export function swarmPostDraftBlock(
  draft: { readonly body: string; readonly uploads: number; readonly uploading: boolean },
  resolve: M = mSource,
): SwarmPostDraftBlock | null {
  const body = draft.body.trim();
  if (body === "") {
    return draft.uploads > 0
      ? { reason: "needs-body", message: resolve(msg("Add a line saying what these files are.")) }
      : { reason: "empty", message: null };
  }
  if (!isPostBody(body)) {
    return {
      reason: "too-long",
      message: resolve(msg("Too long for one post. Attach it as a file instead.")),
    };
  }
  return draft.uploading ? { reason: "uploading", message: null } : null;
}

const EXCERPT_MAX = 120;
// A longer first line is cut before it is read, which bounds the work on a body with no line break.
const EXCERPT_SCAN = 2000;
const RULE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const BLOCK_MARKERS =
  /^[ \t]*(?:>[ \t]*|(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|#{1,6}[ \t]+)+/;
const LINK = /!?\[([^\]\n]*)\](?:\((?:[^()\n]|\([^()\n]*\))*\)|\[[^\]\n]*\])/g;
const CODE_SPAN = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/;
const STRONG = /(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g;
const EMPHASIS = /(?<![\w*])([*_])(?=[^\s*_])(.+?)(?<=[^\s*_])\1(?![\w*])/g;

function plainLine(line: string) {
  if (FENCE_OPEN.test(line) || RULE.test(line)) return "";
  return (
    line
      .slice(0, EXCERPT_SCAN)
      .replace(BLOCK_MARKERS, "")
      .replace(LINK, "$1")
      .replace(AUTOLINK, (link) => link.slice(1, -1))
      // Prose, then a code span's backticks and its text, in turn: code keeps its `*` and `_`.
      .split(CODE_SPAN)
      .map((part, index) =>
        index % 3 === 1
          ? ""
          : index % 3 === 2
            ? part
            : part.replace(STRONG, "$2").replace(STRONG, "$2").replace(EMPHASIS, "$2"),
      )
      .join("")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * A post's body as one short line of plain text, for a reference chip or a preview line: its first
 * line that says something, without Markdown markers (emphasis, heading, quote and list markers,
 * code backticks, a link reduced to its text), cut to 120 characters.
 */
export function swarmPostExcerpt(body: string): string {
  let fence: Fence | undefined;
  for (const line of body.split("\n")) {
    const before = fence;
    fence = fenceAfter(fence, line);
    // A line of fenced code is shown as written: its `*`, `_` and `#` are code, not markers.
    const text =
      before === undefined
        ? plainLine(line)
        : fence === undefined
          ? ""
          : line.slice(0, EXCERPT_SCAN).replace(/\s+/g, " ").trim();
    if (text === "") continue;
    // By code point, so a cut never splits a surrogate pair.
    const characters = Array.from(text);
    if (characters.length <= EXCERPT_MAX) return text;
    const kept = characters.slice(0, EXCERPT_MAX - 1).join("");
    return `${kept.trimEnd()}…`;
  }
  return "";
}

/** The loaded post with this number, or undefined when it is older than the loaded ones. */
export function swarmPostLookup(posts: ReadonlyArray<SwarmForumPost>, number: number) {
  // The loaded posts are one run of consecutive numbers; a filtered list falls back to a search.
  const inRun = posts[number - (posts[0]?.number ?? number)];
  return inRun?.number === number ? inRun : posts.find((post) => post.number === number);
}

/**
 * The key a swarm's unsent post is kept under in a client's composer draft store. The environment
 * comes first because both mobile clients find a draft's environment from that prefix.
 */
export const swarmDraftKey = (environmentId: EnvironmentId, swarmId: string) =>
  `${environmentId}:swarm:${swarmId}`;
