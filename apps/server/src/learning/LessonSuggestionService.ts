import {
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { type LearningRecordInput } from "@t3tools/contracts/learning";
import { type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { formatThreadTitleContext } from "@t3tools/provider-core/server/threadTitleContext";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as LearningService from "./LearningService.ts";

export class LessonSuggestionService extends Context.Service<
  LessonSuggestionService,
  {
    /** Queues one generation for a run that just completed; every other event is ignored. */
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** Resolves once every queued run was suggested for, skipped or failed. */
    readonly drain: Effect.Effect<void>;
  }
>()("t3/learning/LessonSuggestionService") {}

const MAX_SUGGESTIONS_PER_TURN = 3;
const MAX_SOURCES_PER_SUGGESTION = 3;
// A lesson is a sentence or two; longer output is a summary or a log, and lists stay small.
const MAX_SUGGESTION_CHARS = 1_000;
// Runners bound their own requests; this keeps one that does not from holding the queue.
const GENERATION_TIMEOUT = "5 minutes";
const MAX_TOUCHED_FILES = 20;
const MAX_HINTS_PER_FILE = 6;
const MAX_HINT_CHARS = 160;
const MAX_TOUCHED_FILES_CHARS = 5_500;
const MAX_KNOWN_LESSONS = 30;
const MAX_KNOWN_LESSON_CHARS = 240;
// Line numbers are counted by reading the file; a larger one is not worth the read.
const MAX_SOURCE_FILE_BYTES = 2 * 1024 * 1024;

const TOOL_ITEM_TYPES: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "file_change",
  "command_execution",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
]);
const FILE_INPUT_KEYS = ["file_path", "filePath", "path", "notebook_path"];
const HUNK_NEW_START = /^@@ -\d+(?:,\d+)? \+(\d+)/gmu;

/** The files a turn's tool calls named, each with the lines the turn showed for it. */
function touchedFiles(items: ReadonlyArray<OrchestrationV2TurnItem>) {
  const files = new Map<string, Set<number>>();
  const add = (file: string, line?: number) => {
    const lines = files.get(file) ?? new Set<number>();
    if (line !== undefined) lines.add(line);
    files.set(file, lines);
  };
  for (const item of items) {
    if (item.type === "file_change") {
      add(item.fileName);
      for (const change of item.changes ?? []) add(change.path);
      for (const [, start] of item.diffStr?.matchAll(HUNK_NEW_START) ?? []) {
        add(item.fileName, Number(start));
      }
    } else if (item.type === "file_search") {
      for (const result of item.results ?? []) add(result.fileName, result.line);
    } else if (
      item.type === "dynamic_tool" &&
      typeof item.input === "object" &&
      item.input !== null
    ) {
      const input: Readonly<Record<string, unknown>> = { ...item.input };
      for (const key of FILE_INPUT_KEYS) {
        const value = input[key];
        if (typeof value === "string" && value.length > 0) add(value);
      }
    }
  }
  return files;
}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const learning = yield* LearningService.LearningService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  /** The touched files that exist inside the checkout, by project-relative path. */
  const filesInCheckout = Effect.fn("LessonSuggestionService.filesInCheckout")(function* (
    cwd: string,
    touched: ReadonlyMap<string, ReadonlySet<number>>,
  ) {
    const root = yield* fileSystem.realPath(cwd);
    const found = new Map<string, { readonly lines: ReadonlyArray<string>; hints: Set<number> }>();
    for (const [file, hints] of touched) {
      if (found.size >= MAX_TOUCHED_FILES) break;
      const absolute = path.resolve(root, file);
      const read = yield* fileSystem.realPath(absolute).pipe(
        Effect.flatMap((real) => {
          const relative = path.relative(root, real).replaceAll(path.sep, "/");
          // A symlink may leave the checkout; its target is not this project's source.
          if (relative.length === 0 || relative.startsWith("../") || path.isAbsolute(relative)) {
            return Effect.succeedNone;
          }
          return fileSystem
            .stat(real)
            .pipe(
              Effect.flatMap((info) =>
                info.type !== "File" || Number(info.size) > MAX_SOURCE_FILE_BYTES
                  ? Effect.succeedNone
                  : fileSystem
                      .readFileString(real)
                      .pipe(Effect.map((text) => Option.some({ relative, text }))),
              ),
            );
        }),
        // A file the turn deleted or could not read is simply not citeable.
        Effect.orElseSucceed(() => Option.none()),
      );
      if (Option.isNone(read)) continue;
      const lines = read.value.text.split("\n");
      if (read.value.text.endsWith("\n")) lines.pop();
      if (lines.length === 0) continue;
      const entry = found.get(read.value.relative) ?? { lines, hints: new Set<number>() };
      for (const hint of hints) if (hint >= 1 && hint <= lines.length) entry.hints.add(hint);
      found.set(read.value.relative, entry);
    }
    return found;
  });

  const suggestForRun = Effect.fn("LessonSuggestionService.suggestForRun")(function* (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) {
    const thread = yield* projections.findThread(input.threadId);
    if (thread === null || thread.deletedAt !== null || !isListedThreadLineage(thread.lineage)) {
      return;
    }
    const { projectId } = thread;
    if (!(yield* learning.claimSuggestionRun({ projectId, runId: input.runId }))) return;
    const project = yield* projects.get(projectId);
    if (Option.isNone(project)) return;

    const turn = yield* projections.getThreadRecords(input.threadId, ["messages", "turnItems"], {
      messageRunIds: [input.runId],
      turnItemRunId: input.runId,
    });
    // A turn that only talked verified nothing against the code.
    if (!turn.turnItems.some((item) => TOOL_ITEM_TYPES.has(item.type))) return;
    const worktreeExists =
      thread.worktreePath !== null &&
      (yield* fileSystem.exists(thread.worktreePath).pipe(Effect.orElseSucceed(() => false)));
    const cwd =
      worktreeExists && thread.worktreePath !== null
        ? thread.worktreePath
        : project.value.workspaceRoot;
    const files = yield* filesInCheckout(cwd, touchedFiles(turn.turnItems));
    if (files.size === 0) return;
    const conversation = formatThreadTitleContext(
      turn.messages.filter((message) => !message.streaming),
    ).message;
    if (conversation.length === 0) return;

    const fileSections: string[] = [];
    let fileChars = 0;
    for (const [file, { lines, hints }] of files) {
      const section = [
        `- ${file} (${lines.length} lines)`,
        ...[...hints]
          .toSorted((a, b) => a - b)
          .slice(0, MAX_HINTS_PER_FILE)
          .map((line) => `  ${line}: ${(lines[line - 1] ?? "").trim().slice(0, MAX_HINT_CHARS)}`),
      ].join("\n");
      if (fileChars + section.length > MAX_TOUCHED_FILES_CHARS) break;
      fileChars += section.length + 1;
      fileSections.push(section);
    }
    const knownLessons = (yield* learning.knownLessonTexts(projectId))
      .slice(0, MAX_KNOWN_LESSONS)
      .map((text) => `- ${text.replaceAll(/\s+/gu, " ").slice(0, MAX_KNOWN_LESSON_CHARS)}`)
      .join("\n");

    const generated = yield* textGeneration.generateLessonSuggestions({
      cwd,
      conversation,
      touchedFiles: fileSections.join("\n"),
      knownLessons,
      maxSuggestions: MAX_SUGGESTIONS_PER_TURN,
      modelSelection: resolveProjectSettings(yield* serverSettings.getSettings, projectId).settings
        .textGenerationModelSelection,
      projectId,
    });

    const candidates: Array<Pick<LearningRecordInput, "text" | "sources">> = [];
    for (const lesson of generated.lessons) {
      if (candidates.length >= MAX_SUGGESTIONS_PER_TURN) break;
      const sources = lesson.sources.flatMap((source) => {
        const file = source.file.trim().replace(/^\.\//u, "");
        const lineCount = files.get(file)?.lines.length;
        // Only a file this turn touched, at lines the checkout has, counts as grounded.
        if (
          lineCount === undefined ||
          !Number.isInteger(source.startLine) ||
          !Number.isInteger(source.endLine) ||
          source.startLine < 1 ||
          source.startLine > lineCount ||
          source.endLine < source.startLine
        ) {
          return [];
        }
        return [
          { file, startLine: source.startLine, endLine: Math.min(source.endLine, lineCount) },
        ];
      });
      const text = lesson.text.trim();
      if (text.length === 0 || text.length > MAX_SUGGESTION_CHARS || sources.length === 0) continue;
      candidates.push({ text, sources: sources.slice(0, MAX_SOURCES_PER_SUGGESTION) });
    }
    if (candidates.length === 0) return;
    yield* learning.addSuggestions({
      projectId,
      threadId: input.threadId,
      runId: input.runId,
      candidates,
    });
  });

  // One queue for the whole server: suggestions never run more than one generation at a time.
  const worker = yield* makeDrainableWorker(
    (input: { readonly threadId: ThreadId; readonly runId: RunId }) =>
      suggestForRun(input).pipe(
        Effect.timeout(GENERATION_TIMEOUT),
        Effect.catch((cause) =>
          Effect.logWarning("Suggesting lessons for a settled turn failed", { ...input, cause }),
        ),
      ),
  );

  return LessonSuggestionService.of({
    // Runs for every domain event, so it stays untraced and returns before any read.
    handle: Effect.fnUntraced(function* (event) {
      if (event.type !== "run.updated" || event.payload.status !== "completed") return;
      yield* worker.enqueue({ threadId: event.threadId, runId: event.payload.id });
    }),
    drain: worker.drain,
  });
});

export const layer = Layer.effect(LessonSuggestionService, make);

/**
 * Feeds committed domain events to the service for as long as the server runs. A reactor rather
 * than an outbox effect: a suggestion lost to a restart costs nothing, while an outbox effect
 * would hold the thread's effect lane, and the next turn behind it, for a whole generation.
 */
export const layerReactor = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    const suggestions = yield* LessonSuggestionService;
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, suggestions.handle).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("lesson suggestion event stream failed", { cause }),
        ),
      ),
    );
  }),
);
