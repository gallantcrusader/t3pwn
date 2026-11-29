import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { createLearningEnvironmentAtoms } from "@t3tools/client-runtime/state/learning";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { LearningLesson } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRightPanelStore } from "../../rightPanelStore";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const learning = createLearningEnvironmentAtoms(connectionAtomRuntime);

function SkillContent({ member, id }: { member: SidebarProjectGroupMember; id: string }) {
  const gt = useGT();
  const result = useAtomValue(
    learning.loadSkill({
      environmentId: member.environmentId,
      input: { projectId: member.id, id },
    }),
  );
  const content = AsyncResult.getOrElse(result, () => null);
  return (
    <div className="max-h-96 overflow-auto whitespace-pre-wrap text-xs">
      {result._tag === "Failure"
        ? gt("Could not load this skill.")
        : (content?.content ?? gt("Loading skill…"))}
    </div>
  );
}

function LessonRow({
  member,
  lesson,
  onChange,
}: {
  member: SidebarProjectGroupMember;
  lesson: LearningLesson;
  onChange: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(lesson.text);
  const [busy, setBusy] = useState(false);
  const edit = useAtomCommand(learning.edit);
  const remove = useAtomCommand(learning.delete);
  const editable = useAtomValue(learning.edit.permissionAtom(member.environmentId));
  const deletable = useAtomValue(learning.delete.permissionAtom(member.environmentId));
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <article className="space-y-2 rounded-md border p-3">
      {editing ? (
        <Textarea
          aria-label={gt("Lesson text")}
          value={text}
          maxLength={8000}
          onChange={(event) => setText(event.target.value)}
        />
      ) : (
        <p className="whitespace-pre-wrap text-sm">{lesson.text}</p>
      )}
      <p className="text-xs text-muted-foreground">
        <T>
          <Var>{new Date(lesson.createdAt).toLocaleString()}</Var> · Thread{" "}
          <Var>{lesson.threadId}</Var>
        </T>
      </p>
      <div className="flex flex-wrap gap-2">
        {lesson.sources.map((source) => (
          <Button
            key={`${source.file}:${source.startLine}:${source.endLine}`}
            variant="link"
            size="xs"
            onClick={() => {
              const threadRef = scopeThreadRef(member.environmentId, lesson.threadId);
              useRightPanelStore
                .getState()
                .openFile(
                  threadRef,
                  `${member.workspaceRoot.replace(/[\\/]$/, "")}/${source.file}`,
                  source.startLine,
                );
              void navigate({
                to: "/$environmentId/$threadId",
                params: { environmentId: member.environmentId, threadId: lesson.threadId },
              });
            }}
          >
            {source.file}:{source.startLine}–{source.endLine}
          </Button>
        ))}
      </div>
      <div className="flex gap-2">
        {editing ? (
          <>
            <Button
              size="xs"
              disabled={!editable || busy || !text.trim()}
              onClick={async () => {
                setBusy(true);
                const result = await edit({
                  environmentId: member.environmentId,
                  input: { projectId: member.id, id: lesson.id, text, sources: lesson.sources },
                });
                setBusy(false);
                if (result._tag === "Success") {
                  setEditing(false);
                  onChange();
                }
              }}
            >
              <T>Save lesson</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setText(lesson.text);
              }}
            >
              <T>Cancel</T>
            </Button>
          </>
        ) : (
          <Button
            size="xs"
            variant="outline"
            disabled={!editable || busy}
            onClick={() => {
              setText(lesson.text);
              setEditing(true);
            }}
          >
            <T>Edit</T>
          </Button>
        )}
        <Button
          size="xs"
          variant={confirmDelete ? "destructive" : "ghost"}
          disabled={!deletable || busy}
          onClick={async () => {
            if (!confirmDelete) {
              setConfirmDelete(true);
              return;
            }
            setBusy(true);
            const result = await remove({
              environmentId: member.environmentId,
              input: { projectId: member.id, id: lesson.id },
            });
            setBusy(false);
            if (result._tag === "Success") onChange();
          }}
        >
          {confirmDelete ? gt("Confirm delete") : gt("Delete")}
        </Button>
        {confirmDelete ? (
          <Button variant="ghost" size="xs" onClick={() => setConfirmDelete(false)}>
            <T>Cancel delete</T>
          </Button>
        ) : null}
      </div>
    </article>
  );
}

export function ProjectLearningSettings({ member }: { member: SidebarProjectGroupMember }) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [beforeId, setBeforeId] = useState<string | undefined>();
  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const [pendingSkill, setPendingSkill] = useState<string | null>(null);
  const target = {
    environmentId: member.environmentId,
    input: { projectId: member.id, query, ...(beforeId ? { beforeId } : {}), limit: 20 },
  };
  const result = useAtomValue(learning.search(target));
  const refresh = useAtomRefresh(learning.search(target));
  const skillsTarget = { environmentId: member.environmentId, input: { projectId: member.id } };
  const skillsResult = useAtomValue(learning.skills(skillsTarget));
  const refreshSkills = useAtomRefresh(learning.skills(skillsTarget));
  const setSkill = useAtomCommand(learning.setSkill);
  const maySetSkills = useAtomValue(learning.setSkill.permissionAtom(member.environmentId));
  const data = AsyncResult.getOrElse(result, () => null);
  const skills = AsyncResult.getOrElse(skillsResult, () => []);
  return (
    <SettingsSection
      id="project-learning"
      title={gt("Learning · {location}", {
        location: member.environmentLabel ?? member.workspaceRoot,
      })}
    >
      <p className="text-sm text-muted-foreground">
        <T>
          Saved lessons belong to this project on this environment. Agents search memory when
          needed; cited code may have changed.
        </T>
      </p>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(draft);
          setBeforeId(undefined);
        }}
      >
        <div className="min-w-0 flex-1">
          <Input
            aria-label={gt("Search project lessons")}
            placeholder={gt("Search lessons or source files")}
            value={draft}
            maxLength={500}
            onChange={(event) => setDraft(event.target.value)}
          />
        </div>
        <Button type="submit" size="sm">
          <T context="verb, runs the search">Search</T>
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={refresh}>
          <T>Refresh</T>
        </Button>
      </form>
      {result._tag === "Failure" ? (
        <p role="alert">
          <T>Could not load project lessons. Reconnect to the environment and refresh.</T>
        </p>
      ) : data === null ? (
        <p>
          <T>Loading lessons…</T>
        </p>
      ) : data.lessons.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No lessons found. Agents can record verified lessons with source references.</T>
        </p>
      ) : (
        data.lessons.map((lesson) => (
          <LessonRow key={lesson.id} member={member} lesson={lesson} onChange={refresh} />
        ))
      )}
      <div className="flex gap-2">
        {beforeId ? (
          <Button size="xs" variant="outline" onClick={() => setBeforeId(undefined)}>
            <T>First page</T>
          </Button>
        ) : null}
        {data?.nextCursor ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => setBeforeId(data.nextCursor ?? undefined)}
          >
            <T>Next page</T>
          </Button>
        ) : null}
      </div>
      <h3 className="text-sm font-medium">
        <T>Built-in security skills</T>
      </h3>
      <p className="text-sm text-muted-foreground">
        <T>
          Enable skills for this project. Codex, Claude, Cursor, Grok, OpenCode, Antigravity and
          Kiro discover and load them through T3 tools.
        </T>
      </p>
      {skillsResult._tag === "Failure" ? (
        <p role="alert">
          <T>Could not load security skills.</T>
        </p>
      ) : (
        skills.map((skill) => (
          <div key={skill.id}>
            <SettingsRow
              title={skill.name}
              description={skill.description}
              control={
                <Switch
                  aria-label={gt("Enable {name}", { name: skill.name })}
                  checked={skill.enabled}
                  disabled={!maySetSkills || pendingSkill !== null}
                  onCheckedChange={async (enabled) => {
                    setPendingSkill(skill.id);
                    await setSkill({
                      environmentId: member.environmentId,
                      input: { projectId: member.id, id: skill.id, enabled },
                    });
                    setPendingSkill(null);
                    refreshSkills();
                  }}
                />
              }
            />
            <Button
              variant="link"
              size="xs"
              onClick={() => setSelectedSkill(selectedSkill === skill.id ? null : skill.id)}
            >
              {selectedSkill === skill.id ? gt("Hide instructions") : gt("View instructions")}
            </Button>
            {selectedSkill === skill.id ? <SkillContent member={member} id={skill.id} /> : null}
          </div>
        ))
      )}
    </SettingsSection>
  );
}
