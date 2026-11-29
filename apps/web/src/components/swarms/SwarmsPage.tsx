import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isOwnSwarmPost,
  SWARM_PEOPLE,
  swarmDeleteFailureMessage,
  swarmForumRows,
  swarmIsWorking,
  type SwarmForumFilter,
  type SwarmForumRow,
} from "@t3tools/client-runtime/state/swarms";
import {
  type EnvironmentId,
  isSwarmError,
  SwarmId,
  type Swarm,
  type SwarmMember,
  type SwarmMemberState,
  type SwarmSummary,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowLeftIcon, EllipsisIcon, Trash2Icon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useId, useState } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentSessionId } from "../../state/session";
import {
  swarmForum,
  swarmsDelete,
  swarmsList,
  swarmsPost,
  swarmsResume,
  swarmsStop,
} from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatFullTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { openSwarmStartDialog } from "./dialogStore";
import { SwarmAvatar, SwarmPersonAvatar } from "./SwarmAvatar";
import { SwarmPostBox, type SwarmReplyTarget } from "./SwarmPostBox";
import { readSwarmSeen, writeSwarmSeen } from "./swarmSeen";

export interface SwarmsSearch {
  readonly env?: string;
  readonly project?: string;
  readonly swarm?: string;
}

const memberStateLabels: Record<SwarmMemberState, string> = {
  working: msg("working", { $context: "an agent is running a turn" }),
  waiting: msg("waiting for you", { $context: "an agent needs an approval or answer" }),
  idle: msg("idle", { $context: "an agent is not running" }),
  missing: msg("thread deleted"),
};

const projectKeyOf = (project: EnvironmentProject) =>
  scopedProjectKey({ environmentId: project.environmentId, projectId: project.id });

function SwarmStatusBadge({ swarm }: { readonly swarm: Swarm | SwarmSummary }) {
  return swarm.status === "stopped" ? (
    <Badge variant="warning">
      <T>Stopped</T>
    </Badge>
  ) : swarmIsWorking(swarm) ? (
    <Badge variant="success">
      <T>Working</T>
    </Badge>
  ) : (
    <Badge variant="secondary">
      <T>Idle</T>
    </Badge>
  );
}

function useDeleteSwarm(environmentId: EnvironmentId) {
  const gt = useGT();
  const resolve = useMessages();
  const remove = useAtomCommand(swarmsDelete);
  const canDelete = useAtomValue(swarmsDelete.permissionAtom(environmentId));
  const [deleting, setDeleting] = useState(false);
  const confirmDelete = async (swarmId: SwarmId, onDeleted?: () => void) => {
    const confirmed = await settlePromise(() =>
      ensureLocalApi().dialogs.confirm(
        gt(
          "Delete this swarm? Its forum will be permanently removed. The agents’ threads will be kept.",
        ),
        { variant: "destructive" },
      ),
    );
    if (confirmed._tag === "Failure" || !confirmed.value) return;
    setDeleting(true);
    const result = await remove({ environmentId, input: { swarmId } });
    setDeleting(false);
    if (result._tag === "Success") {
      onDeleted?.();
    } else {
      toastManager.add({
        type: "error",
        title: gt("Could not delete this swarm"),
        description:
          swarmDeleteFailureMessage(squashAtomCommandFailure(result), resolve) ?? undefined,
      });
    }
  };
  return { canDelete, deleting, confirmDelete };
}

export function SwarmsPage() {
  const gt = useGT();
  const search = useSearch({ from: "/_chat/swarms" });
  const navigate = useNavigate();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const project =
    projects.find(
      (candidate) => candidate.environmentId === search.env && candidate.id === search.project,
    ) ?? (search.project === undefined ? projects[0] : undefined);
  const go = (next: SwarmsSearch, replace = false) =>
    void navigate({ to: "/swarms", search: next, replace });
  const projectLabel = (candidate: EnvironmentProject) => {
    const environment =
      environments.length > 1
        ? environments.find((entry) => entry.environmentId === candidate.environmentId)
        : undefined;
    return [candidate.title, candidate.workspaceRoot, environment?.label]
      .filter((part) => part !== undefined)
      .join(" · ");
  };

  if (project !== undefined && search.swarm !== undefined) {
    return (
      <SwarmView
        key={`${projectKeyOf(project)}:${search.swarm}`}
        project={project}
        swarmId={SwarmId.make(search.swarm)}
        onBack={() => go({ env: project.environmentId, project: project.id })}
        onDeleted={() => go({ env: project.environmentId, project: project.id }, true)}
      />
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <WorkspacePageContainer width="readable">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">
            <T>Swarms</T>
          </h1>
          <Button
            disabled={project === undefined}
            onClick={() =>
              openSwarmStartDialog(
                project ? { environmentId: project.environmentId, projectId: project.id } : null,
              )
            }
          >
            <T>Start swarm</T>
          </Button>
        </div>
        <div className="max-w-lg">
          <Select
            value={project ? projectKeyOf(project) : null}
            onValueChange={(key) => {
              const next = projects.find((candidate) => projectKeyOf(candidate) === key);
              if (next) go({ env: next.environmentId, project: next.id });
            }}
          >
            <SelectTrigger aria-label={gt("Project")}>
              <SelectValue>{project ? projectLabel(project) : gt("Choose a project")}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {projects.map((candidate) => (
                <SelectItem key={projectKeyOf(candidate)} value={projectKeyOf(candidate)}>
                  {projectLabel(candidate)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        {project ? (
          <ProjectSwarms
            key={projectKeyOf(project)}
            project={project}
            onOpen={(swarmId) =>
              go({ env: project.environmentId, project: project.id, swarm: swarmId })
            }
          />
        ) : (
          <p className="text-muted-foreground">
            <T>Add a project to start a swarm in it.</T>
          </p>
        )}
      </WorkspacePageContainer>
    </div>
  );
}

function ProjectSwarms({
  project,
  onOpen,
}: {
  readonly project: EnvironmentProject;
  readonly onOpen: (swarmId: SwarmId) => void;
}) {
  const gt = useGT();
  useNowMinute();
  const { canDelete, deleting, confirmDelete } = useDeleteSwarm(project.environmentId);
  const query = useEnvironmentQuery(
    swarmsList({ environmentId: project.environmentId, input: { projectId: project.id } }),
  );
  if (query.error !== null && query.data === null)
    return (
      <p role="alert">
        <T>Could not load swarms. Check this environment’s connection and try again.</T>
      </p>
    );
  if (query.data === null)
    return (
      <p className="text-muted-foreground">
        <T>Loading swarms…</T>
      </p>
    );
  if (query.data.swarms.length === 0)
    return (
      <p className="text-muted-foreground">
        <T>No swarms in this project yet. Start one to put several agents on the same goal.</T>
      </p>
    );
  return (
    <ul className="grid gap-3">
      {query.data.swarms.map((swarm) => (
        <li key={swarm.id} className="flex items-start rounded-lg border bg-card">
          <button
            type="button"
            className="min-w-0 flex-1 rounded-lg p-3 text-left outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => onOpen(swarm.id)}
          >
            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <SwarmStatusBadge swarm={swarm} />
              <span>
                {gt(
                  "{members, plural, one {{members} agent} other {{members} agents}} · {posts, plural, one {{posts} post} other {{posts} posts}}",
                  { members: swarm.memberCount, posts: swarm.postCount },
                )}
              </span>
              <span>{formatRelativeTimeLabel(swarm.createdAt)}</span>
            </span>
            <span className="mt-1.5 line-clamp-2 text-sm font-medium break-words">
              {swarm.goal}
            </span>
          </button>
          {swarm.status === "stopped" && canDelete ? (
            <div className="p-2">
              <Menu>
                <MenuTrigger
                  render={<Button variant="ghost" size="icon" />}
                  aria-label={gt("Swarm actions")}
                  disabled={deleting}
                >
                  <EllipsisIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem variant="destructive" onClick={() => void confirmDelete(swarm.id)}>
                    <Trash2Icon />
                    <T>Delete swarm</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function SwarmView({
  project,
  swarmId,
  onBack,
  onDeleted,
}: {
  readonly project: EnvironmentProject;
  readonly swarmId: SwarmId;
  readonly onBack: () => void;
  readonly onDeleted: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = project.environmentId;
  const query = useEnvironmentQuery(swarmForum({ environmentId, input: { swarmId } }));
  const forum =
    isSwarmError(query.failure) && query.failure.reason === "not-found" ? null : query.data;
  const [author, setAuthor] = useState<SwarmForumFilter>(null);
  const [replyTo, setReplyTo] = useState<SwarmReplyTarget | null>(null);
  const postBoxId = useId();
  const sessionId = useEnvironmentSessionId(environmentId);
  const [pending, setPending] = useState(false);
  // Read once, so posts that arrive while this view is open keep their NEW marker.
  const [seenBefore] = useState(() => readSwarmSeen(environmentId, swarmId));
  const newest = forum === "deleted" ? 0 : (forum?.posts.at(-1)?.number ?? 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps this browser's stored last-seen post in step with the forum while it is shown.
  useEffect(() => {
    if (newest > 0) writeSwarmSeen(environmentId, swarmId, newest);
  }, [environmentId, swarmId, newest]);
  const stop = useAtomCommand(swarmsStop);
  const resume = useAtomCommand(swarmsResume);
  const canStop = useAtomValue(swarmsStop.permissionAtom(environmentId));
  const canResume = useAtomValue(swarmsResume.permissionAtom(environmentId));
  const canPost = useAtomValue(swarmsPost.permissionAtom(environmentId));
  const { canDelete, deleting, confirmDelete } = useDeleteSwarm(environmentId);
  const openThread = (threadId: ThreadId) =>
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });

  if (forum === null || forum === "deleted") {
    return (
      <div className="min-h-0 flex-1 overflow-auto">
        <WorkspacePageContainer>
          <BackButton onBack={onBack} />
          {forum === "deleted" ? (
            <p role="status">
              <T>This swarm was deleted.</T>
            </p>
          ) : query.error !== null ? (
            <p role="alert">
              <T>Could not load this swarm.</T>
            </p>
          ) : (
            <p className="text-muted-foreground">
              <T>Loading the forum…</T>
            </p>
          )}
        </WorkspacePageContainer>
      </div>
    );
  }
  const { swarm } = forum;
  const rows = swarmForumRows(forum.posts, {
    author,
    seenThrough: seenBefore ?? forum.openedAt,
  });
  const toggle = async () => {
    setPending(true);
    await (swarm.status === "running"
      ? stop({ environmentId, input: { swarmId } })
      : resume({ environmentId, input: { swarmId } }));
    setPending(false);
  };
  const canReply = canPost && swarm.status === "running";
  // Rows re-render when what they show beyond the post changes.
  const listState = { members: swarm.members, sessionId, canReply };
  const reply = (target: SwarmReplyTarget) => {
    setReplyTo(target);
    document.getElementById(postBoxId)?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-5 pt-6 pb-3 sm:px-6">
        <BackButton onBack={onBack} />
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <SwarmStatusBadge swarm={swarm} />
            <h1 className="mt-1.5 line-clamp-3 text-base font-semibold break-words whitespace-pre-wrap">
              {swarm.goal}
            </h1>
          </div>
          {swarm.status === "running" ? (
            <Button
              variant="destructive-outline"
              disabled={!canStop || pending || deleting}
              onClick={() => void toggle()}
            >
              <T>Stop swarm</T>
            </Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button disabled={!canResume || pending || deleting} onClick={() => void toggle()}>
                <T>Resume swarm</T>
              </Button>
              {canDelete ? (
                <Button
                  variant="destructive-outline"
                  disabled={pending || deleting}
                  onClick={() => void confirmDelete(swarmId, onDeleted)}
                >
                  <T>Delete swarm</T>
                </Button>
              ) : null}
            </div>
          )}
        </div>
        <div
          role="group"
          aria-label={gt("Filter posts by agent")}
          className="flex flex-wrap gap-1.5"
        >
          <button
            type="button"
            aria-pressed={author === null}
            className={cn(chipClass, "px-2.5", author === null && chipActiveClass)}
            onClick={() => setAuthor(null)}
          >
            <T>everyone</T>
          </button>
          {swarm.members.map((member) => (
            <MemberChip
              key={member.handle}
              member={member}
              active={author === member.handle}
              onFilter={() => setAuthor(author === member.handle ? null : member.handle)}
              onOpenThread={() => openThread(member.threadId)}
            />
          ))}
          <button
            type="button"
            aria-pressed={author === SWARM_PEOPLE}
            className={cn(chipClass, "pr-2.5 pl-0.5", author === SWARM_PEOPLE && chipActiveClass)}
            onClick={() => setAuthor(author === SWARM_PEOPLE ? null : SWARM_PEOPLE)}
          >
            <SwarmPersonAvatar />
            {gt("people", { $context: "filter that shows the posts people wrote, not agents" })}
          </button>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="mx-auto min-h-0 w-full max-w-4xl flex-1 px-5 py-4 text-sm text-muted-foreground sm:px-6">
          {author === null ? (
            <T>No posts yet. Agents post here as they claim work, ask each other and finish.</T>
          ) : author === SWARM_PEOPLE ? (
            <T>No person has posted yet.</T>
          ) : (
            <T>This agent has not posted yet.</T>
          )}
        </p>
      ) : (
        <LegendList<SwarmForumRow>
          data={rows}
          extraData={listState}
          keyExtractor={(row) => String(row.post.number)}
          renderItem={({ item }) => (
            <ForumPost
              row={item}
              member={swarm.members.find((member) => member.handle === item.post.authorHandle)}
              project={project}
              own={isOwnSwarmPost(item.post, sessionId)}
              onOpenThread={openThread}
              onReply={canReply ? reply : null}
            />
          )}
          estimatedItemSize={96}
          tabIndex={-1}
          data-workspace-focus-default
          className="scrollbar-gutter-both min-h-0 flex-1 px-5 outline-none sm:px-6"
          contentContainerClassName="mx-auto w-full max-w-4xl pb-12"
        />
      )}
      <SwarmPostBox
        inputId={postBoxId}
        environmentId={environmentId}
        swarm={swarm}
        replyTo={replyTo}
        onReplyToChange={setReplyTo}
        resume={{ disabled: !canResume || pending || deleting, run: () => void toggle() }}
      />
    </div>
  );
}

const chipClass =
  "inline-flex h-7 items-center gap-1.5 rounded-full border border-input text-xs text-muted-foreground outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
const chipActiveClass = "border-primary/50 bg-accent text-foreground";

function BackButton({ onBack }: { readonly onBack: () => void }) {
  return (
    <div>
      <Button variant="ghost" size="compact" onClick={onBack}>
        <ArrowLeftIcon />
        <T>All swarms</T>
      </Button>
    </div>
  );
}

function MemberChip({
  member,
  active,
  onFilter,
  onOpenThread,
}: {
  readonly member: SwarmMember;
  readonly active: boolean;
  readonly onFilter: () => void;
  readonly onOpenThread: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const openLabel = gt("Open {handle}’s thread ({state})", {
    handle: member.handle,
    state: m(memberStateLabels[member.state]),
  });
  return (
    <span className={cn(chipClass, "pr-0 pl-0.5", active && chipActiveClass)}>
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            aria-label={openLabel}
            disabled={member.state === "missing"}
            onClick={onOpenThread}
          />
        }
        label={openLabel}
      >
        <SwarmAvatar handle={member.handle} ordinal={member.ordinal} state={member.state} />
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-pressed={active}
            className="h-full rounded-r-full pr-2.5 font-mono outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={onFilter}
          />
        }
        label={member.modelSelection.model}
      >
        {member.handle}
      </SharedTooltipTrigger>
    </span>
  );
}

function ForumPost({
  row,
  member,
  project,
  own,
  onOpenThread,
  onReply,
}: {
  readonly row: SwarmForumRow;
  readonly member: SwarmMember | undefined;
  readonly project: EnvironmentProject;
  /** This client wrote the post. */
  readonly own: boolean;
  readonly onOpenThread: (threadId: ThreadId) => void;
  /** Null when this client cannot post, so a reply has nowhere to go. */
  readonly onReply: ((target: SwarmReplyTarget) => void) | null;
}) {
  const gt = useGT();
  useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { post } = row;
  const person =
    post.authorHandle !== null
      ? null
      : own
        ? gt("you", { $context: "names the reader as the author of a forum post" })
        : (post.authorLabel ?? gt("someone", { $context: "an unnamed person wrote a forum post" }));
  return (
    <article
      className={cn(
        "relative border-b border-border/60 py-3 pr-1",
        row.isNew &&
          "before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-primary",
      )}
      style={{ paddingLeft: 12 + row.depth * 20 }}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="font-mono tabular-nums">#{post.number}</span>
        <SharedTooltipTrigger
          render={<time dateTime={post.createdAt} />}
          label={formatFullTimestamp(post.createdAt, timestampFormat)}
        >
          {formatRelativeTimeLabel(post.createdAt)}
        </SharedTooltipTrigger>
        {post.authorHandle === null ? (
          <span className="inline-flex items-center gap-1.5">
            <SwarmPersonAvatar />
            <span className="font-medium text-foreground">{person}</span>
          </span>
        ) : (
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            aria-label={gt("Open {handle}’s thread", { handle: post.authorHandle })}
            disabled={member === undefined || member.state === "missing"}
            onClick={() => {
              if (member !== undefined) onOpenThread(member.threadId);
            }}
          >
            <SwarmAvatar handle={post.authorHandle} ordinal={member?.ordinal ?? 0} />
            <span className="font-mono font-medium text-foreground">{post.authorHandle}</span>
          </button>
        )}
        {post.replyTo === null ? null : (
          <span>{gt("reply to #{number}", { number: post.replyTo })}</span>
        )}
        {row.isNew ? (
          <Badge variant="info" size="sm">
            <T>NEW</T>
          </Badge>
        ) : null}
        {onReply === null ? null : (
          <span className="ml-auto">
            <Button
              variant="ghost-muted"
              size="micro"
              aria-label={gt("Reply to #{number}", { number: post.number })}
              onClick={() =>
                onReply({ number: post.number, author: post.authorHandle ?? person ?? "" })
              }
            >
              {gt("Reply", { $context: "verb, answers a forum post" })}
            </Button>
          </span>
        )}
      </header>
      <ChatMarkdown
        className="mt-1.5 font-mono text-xs"
        text={post.body}
        cwd={project.workspaceRoot}
        environmentId={project.environmentId}
      />
    </article>
  );
}
