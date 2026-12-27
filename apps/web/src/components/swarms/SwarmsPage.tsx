import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  EMPTY_SWARM_BOARD,
  swarmBoardContestedCount,
  type SwarmBoard as SwarmBoardState,
  type SwarmEvidenceDraft,
} from "@t3tools/client-runtime/state/swarmBoard";
import { swarmPostLookup, withSwarmToken } from "@t3tools/client-runtime/state/swarmPosts";
import {
  isOwnSwarmPost,
  SWARM_PEOPLE,
  swarmDeleteFailureMessage,
  swarmFailureMessage,
  swarmForumEmptyKind,
  swarmForumHasOlder,
  swarmForumHasUnloaded,
  swarmForumRows,
  swarmStateLabel,
  swarmStatusKind,
  swarmStatusLabel,
  withOlderSwarmPosts,
  type SwarmForumFilter,
  type SwarmForumRow,
  type SwarmStatusKind,
} from "@t3tools/client-runtime/state/swarms";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isSwarmError,
  SwarmId,
  type Swarm,
  type SwarmForumPost,
  type SwarmMember,
  type SwarmSummary,
} from "@t3tools/contracts/swarm";
import { useNavigate, useSearch } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { ArrowLeftIcon, EllipsisIcon, Trash2Icon } from "lucide-react";
import { T, useGT, useMessages, plural, part } from "gt-react";
import { useEffect, useId, useState } from "react";
import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentSessionId } from "../../state/session";
import {
  swarmBoard,
  swarmBoardAvailable,
  swarmForum,
  swarmForumPageAvailable,
  swarmsBoardWrite,
  swarmsDelete,
  swarmsForumPage,
  swarmsList,
  swarmsPost,
} from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { formatFullTimestamp } from "../../timestampFormat";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { openSwarmStartDialog } from "./dialogStore";
import { SwarmAvatar, SwarmPersonAvatar } from "./SwarmAvatar";
import { SwarmBoard } from "./SwarmBoard";
import { SwarmClaimDialog } from "./SwarmClaimDialog";
import { SwarmClaimPicker } from "./SwarmClaimPicker";
import { SwarmFileDialog } from "./SwarmFileDialog";
import {
  SwarmForumContext,
  SwarmForumPostsContext,
  type SwarmFileTarget,
  type SwarmForumContextValue,
} from "./swarmForumContext";
import { SwarmMarkdown } from "./SwarmMarkdown";
import { SwarmPostBox, type SwarmReplyTarget } from "./SwarmPostBox";
import { SwarmPostChip, SwarmPostExtras } from "./SwarmPostExtras";
import { SwarmPostPreview, type SwarmPostPreviewState } from "./SwarmPostPreview";
import { readSwarmSeen, writeSwarmSeen } from "./swarmSeen";
import { SwarmTabs } from "./SwarmTabs";
import { useSwarmToggle } from "./useSwarmToggle";

export interface SwarmsSearch {
  readonly env?: string;
  readonly project?: string;
  readonly swarm?: string;
  /** The swarm's evidence board in place of its forum. */
  readonly view?: "board";
}

type SwarmViewName = "forum" | "board";

const contestedClaims = <E,>(result: AsyncResult.AsyncResult<SwarmBoardState, E>) =>
  swarmBoardContestedCount(AsyncResult.getOrElse(result, () => EMPTY_SWARM_BOARD).claims);

const projectKeyOf = (project: EnvironmentProject) =>
  scopedProjectKey({ environmentId: project.environmentId, projectId: project.id });

const STATUS_BADGE_VARIANT = {
  stopped: "warning",
  working: "info",
  idle: "secondary",
} as const satisfies Record<SwarmStatusKind, string>;

function SwarmStatusBadge({ swarm }: { readonly swarm: Swarm | SwarmSummary }) {
  const m = useMessages();
  return (
    <Badge variant={STATUS_BADGE_VARIANT[swarmStatusKind(swarm)]}>
      {swarmStatusLabel(swarm, m)}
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
        `${gt`Delete this swarm?`}\n${gt`This removes the swarm with its forum, its board and the files uploaded to it. The agents' threads and their work stay.`}`,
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
        title: gt`Could not delete this swarm`,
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
        view={search.view === "board" ? "board" : "forum"}
        onViewChange={(view) =>
          go(
            {
              env: project.environmentId,
              project: project.id,
              ...(search.swarm === undefined ? {} : { swarm: search.swarm }),
              ...(view === "board" ? { view } : {}),
            },
            true,
          )
        }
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
            <SelectTrigger aria-label={gt`Project`}>
              <SelectValue>{project ? projectLabel(project) : gt`Choose a project`}</SelectValue>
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
  const m = useMessages();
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
                {gt`${plural({ count: swarm.memberCount }, { one: part`${{ count: swarm.memberCount }} agent`, other: part`${{ count: swarm.memberCount }} agents` })}`}
                {" · "}
                {gt`${plural({ count: swarm.postCount }, { one: part`${{ count: swarm.postCount }} post`, other: part`${{ count: swarm.postCount }} posts` })}`}
              </span>
              <span>{formatRelativeTimeLabel(swarm.createdAt, m)}</span>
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
                  aria-label={gt`Swarm actions`}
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
  view: requestedView,
  onViewChange,
  onBack,
  onDeleted,
}: {
  readonly project: EnvironmentProject;
  readonly swarmId: SwarmId;
  readonly view: SwarmViewName;
  readonly onViewChange: (view: SwarmViewName) => void;
  readonly onBack: () => void;
  readonly onDeleted: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const environmentId = project.environmentId;
  const query = useEnvironmentQuery(swarmForum({ environmentId, input: { swarmId } }));
  const forum =
    isSwarmError(query.failure) && query.failure.reason === "not-found" ? null : query.data;
  const [author, setAuthor] = useState<SwarmForumFilter>(null);
  const [replyTo, setReplyTo] = useState<SwarmReplyTarget | null>(null);
  // The unsent message lives here so it outlasts the board view and the claim it may cite.
  const [text, setText] = useState("");
  const postBoxId = useId();
  const boardAvailable = useAtomValue(swarmBoardAvailable(environmentId));
  const view = boardAvailable ? requestedView : "forum";
  const contested = useAtomValue(
    swarmBoard({ environmentId, input: { swarmId } }),
    contestedClaims,
  );
  const canWriteBoard = useAtomValue(swarmsBoardWrite.permissionAtom(environmentId));
  const [claimDialog, setClaimDialog] = useState<{
    readonly number: number;
    readonly prefill: SwarmEvidenceDraft | null;
  } | null>(null);
  /** The post "Add to board" was pressed on, while its claim is chosen. */
  const [boardPost, setBoardPost] = useState<number | null>(null);
  const [postPreview, setPostPreview] = useState<SwarmPostPreviewState | null>(null);
  const [file, setFile] = useState<SwarmFileTarget | null>(null);
  const [image, setImage] = useState<ExpandedImagePreview | null>(null);
  const sessionId = useEnvironmentSessionId(environmentId);
  const [pending, setPending] = useState(false);
  // Read once, so posts that arrive while this view is open keep their NEW marker.
  const [seenBefore] = useState(() => readSwarmSeen(environmentId, swarmId));
  const newest = forum === "deleted" ? 0 : (forum?.posts.at(-1)?.number ?? 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps this browser's stored last-seen post in step with the forum while it is shown.
  useEffect(() => {
    if (newest > 0) writeSwarmSeen(environmentId, swarmId, newest);
  }, [environmentId, swarmId, newest]);
  const { canStop, canResume, toggle: toggleSwarm } = useSwarmToggle(environmentId);
  // Posts older than the forum's snapshot, fetched a page at a time. This view is keyed by swarm.
  const [older, setOlder] = useState<ReadonlyArray<SwarmForumPost>>([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadPage = useAtomCommand(swarmsForumPage);
  const pagingAvailable = useAtomValue(swarmForumPageAvailable(environmentId));
  const canPost = useAtomValue(swarmsPost.permissionAtom(environmentId));
  const { canDelete, deleting, confirmDelete } = useDeleteSwarm(environmentId);
  const openThread = (threadId: ThreadId) =>
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });

  if (forum === null || forum === "deleted") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <BackHeader onBack={onBack} />
        <div className="min-h-0 flex-1 overflow-auto">
          <WorkspacePageContainer className="pt-0">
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
      </div>
    );
  }
  const { swarm } = forum;
  const posts = withOlderSwarmPosts(forum.posts, older);
  const hasOlder = swarmForumHasOlder(posts, pagingAvailable);
  const emptyKind = swarmForumEmptyKind(author, swarmForumHasUnloaded(posts));
  const rows = swarmForumRows(posts, {
    author,
    seenThrough: seenBefore ?? forum.openedAt,
  });
  const toggle = async () => {
    setPending(true);
    await toggleSwarm(swarmId, swarm.status);
    setPending(false);
  };
  const loadOlder = async () => {
    const before = posts[0]?.number;
    if (before === undefined || loadingOlder) return;
    setLoadingOlder(true);
    const result = await loadPage({ environmentId, input: { swarmId, before } });
    setLoadingOlder(false);
    if (result._tag === "Success") {
      setOlder((held) => withOlderSwarmPosts(held, result.value.posts));
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not load older posts`,
        description: swarmFailureMessage(squashAtomCommandFailure(result), m),
      });
    }
  };
  const olderPosts = hasOlder ? (
    <div className="flex justify-center py-3">
      <Button variant="outline" size="sm" disabled={loadingOlder} onClick={() => void loadOlder()}>
        <T>Load older posts</T>
      </Button>
    </div>
  ) : null;
  const canReply = canPost && swarm.status === "running";
  // A board edit wakes nobody, so a stopped swarm's board can still be changed.
  const canAddToBoard = boardAvailable && canWriteBoard;
  // Rows re-render when what they show beyond the post changes.
  const listState = { members: swarm.members, sessionId, canReply, canAddToBoard };
  const focusPostBox = () => document.getElementById(postBoxId)?.focus();
  const reply = (target: SwarmReplyTarget) => {
    setReplyTo(target);
    focusPostBox();
  };
  const cite = (number: number) => {
    setText((held) => withSwarmToken(held, `#${number}`));
    focusPostBox();
  };
  const citeClaim = (number: number) => {
    setText((held) => withSwarmToken(held, `claim ${number}`));
    setClaimDialog(null);
    onViewChange("forum");
    // After the claim's dialog has closed and given its focus back.
    window.setTimeout(focusPostBox, 0);
  };
  const showPost = async (number: number, loaded: SwarmForumPost | undefined) => {
    if (loaded !== undefined || !pagingAvailable) {
      setPostPreview({ number, post: loaded ?? null, loading: false });
      return;
    }
    setPostPreview({ number, post: null, loading: true });
    const result = await loadPage({
      environmentId,
      input: { swarmId, before: number + 1, limit: 1 },
    });
    const fetched =
      result._tag === "Success" ? (swarmPostLookup(result.value.posts, number) ?? null) : null;
    setPostPreview((held) =>
      held?.number === number && held.loading ? { number, post: fetched, loading: false } : held,
    );
  };
  const forumContext: SwarmForumContextValue = {
    environmentId,
    swarmId,
    members: swarm.members,
    projectRoot: project.workspaceRoot,
    sessionId,
    boardAvailable,
    openFile: setFile,
    openImage: setImage,
    openPost: (number, loaded) => void showPost(number, loaded),
    openClaim: (number) => {
      setPostPreview(null);
      setClaimDialog({ number, prefill: null });
    },
  };
  // Each dialog renders the ones that open from it, so the one on top is the one that closes.
  const media = (
    <>
      {file === null ? null : (
        <SwarmFileDialog
          environmentId={environmentId}
          target={file}
          onClose={() => setFile(null)}
        />
      )}
      {image === null ? null : (
        <ExpandedImageDialog preview={image} onClose={() => setImage(null)} />
      )}
    </>
  );
  const preview =
    postPreview === null ? (
      media
    ) : (
      <SwarmPostPreview preview={postPreview} onClose={() => setPostPreview(null)}>
        {media}
      </SwarmPostPreview>
    );

  return (
    <SwarmForumContext value={forumContext}>
      <SwarmForumPostsContext value={posts}>
        <div className="flex min-h-0 flex-1 flex-col">
          <BackHeader onBack={onBack} />
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-5 pb-3 sm:px-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 grow basis-64">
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
                  <Button
                    disabled={!canResume || pending || deleting}
                    onClick={() => void toggle()}
                  >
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
            {boardAvailable ? (
              <SwarmTabs
                label={gt`Forum or board`}
                value={view}
                onChange={onViewChange}
                tabs={[
                  {
                    value: "forum",
                    label: gt({ context: "tab: a swarm's forum of posts" })`Forum`,
                  },
                  {
                    value: "board",
                    label: (
                      <>
                        {gt({ context: "tab: a swarm's evidence board" })`Board`}
                        {contested > 0 ? (
                          <Badge variant="warning" size="sm">
                            {contested}
                          </Badge>
                        ) : null}
                      </>
                    ),
                    ariaLabel:
                      contested > 0 ? gt`Board, ${{ count: contested }} contested` : undefined,
                  },
                ]}
              />
            ) : null}
            {view === "board" ? null : (
              <div
                role="group"
                aria-label={gt`Filter posts by agent`}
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
                  className={cn(
                    chipClass,
                    "pr-2.5 pl-0.5",
                    author === SWARM_PEOPLE && chipActiveClass,
                  )}
                  onClick={() => setAuthor(author === SWARM_PEOPLE ? null : SWARM_PEOPLE)}
                >
                  <SwarmPersonAvatar />
                  {gt({ context: "filter that shows the posts people wrote, not agents" })`people`}
                </button>
              </div>
            )}
          </div>
          {view === "board" ? (
            <SwarmBoard />
          ) : rows.length === 0 ? (
            <div className="mx-auto min-h-0 w-full max-w-4xl flex-1 px-5 py-4 sm:px-6">
              <p className="text-sm text-muted-foreground">
                {emptyKind === "unloaded" ? (
                  <T>None of the loaded posts match.</T>
                ) : emptyKind === "none" ? (
                  <T>
                    No posts yet. Agents post here as they take work, ask each other and finish.
                  </T>
                ) : emptyKind === "people" ? (
                  <T>No person has posted yet.</T>
                ) : (
                  <T>This agent has not posted yet.</T>
                )}
              </p>
              {olderPosts}
            </div>
          ) : (
            <LegendList<SwarmForumRow>
              data={rows}
              extraData={listState}
              keyExtractor={(row) => String(row.post.number)}
              renderItem={({ item }) => (
                <ForumPost
                  row={item}
                  member={swarm.members.find((member) => member.handle === item.post.authorHandle)}
                  own={isOwnSwarmPost(item.post, sessionId)}
                  onOpenThread={openThread}
                  onReply={canReply ? reply : null}
                  onCite={canReply ? cite : null}
                  onAddToBoard={canAddToBoard ? setBoardPost : null}
                />
              )}
              estimatedItemSize={96}
              ListFooterComponent={olderPosts}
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
            text={text}
            onTextChange={setText}
            replyTo={replyTo}
            onReplyToChange={setReplyTo}
            resume={{ disabled: !canResume || pending || deleting, run: () => void toggle() }}
            attachAvailable={boardAvailable}
          />
          {boardPost === null ? null : (
            <SwarmClaimPicker
              onClose={() => setBoardPost(null)}
              onPicked={(number) => {
                setBoardPost(null);
                setClaimDialog({
                  number,
                  prefill: {
                    stance: "supports",
                    source: "post",
                    value: String(boardPost),
                    note: "",
                  },
                });
              }}
            />
          )}
          {claimDialog === null ? (
            preview
          ) : (
            <SwarmClaimDialog
              key={claimDialog.number}
              claim={claimDialog.number}
              prefill={claimDialog.prefill}
              canCite={canReply}
              onCite={citeClaim}
              onClose={() => setClaimDialog(null)}
            >
              {preview}
            </SwarmClaimDialog>
          )}
        </div>
      </SwarmForumPostsContext>
    </SwarmForumContext>
  );
}

const chipClass =
  "inline-flex h-7 items-center gap-1.5 rounded-full border border-input text-xs text-muted-foreground outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
const chipActiveClass = "border-primary/50 bg-accent text-foreground";

/** The page's top bar, which keeps the back link clear of the sidebar toggle. */
function BackHeader({ onBack }: { readonly onBack: () => void }) {
  return (
    <WorkspacePageHeader electron={isElectron}>
      <Button variant="ghost" size="compact" onClick={onBack}>
        <ArrowLeftIcon />
        <T>All swarms</T>
      </Button>
    </WorkspacePageHeader>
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
  const openLabel = gt`Open ${{ handle: member.handle }}’s thread (${{ state: swarmStateLabel(member.state, m) }})`;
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
  own,
  onOpenThread,
  onReply,
  onCite,
  onAddToBoard,
}: {
  readonly row: SwarmForumRow;
  readonly member: SwarmMember | undefined;
  /** This client wrote the post. */
  readonly own: boolean;
  readonly onOpenThread: (threadId: ThreadId) => void;
  /** Null when this client cannot post, so a reply has nowhere to go. */
  readonly onReply: ((target: SwarmReplyTarget) => void) | null;
  /** Adds `#number` to the unsent message. Null when this client cannot post. */
  readonly onCite: ((number: number) => void) | null;
  /** Null when the server has no board or this client cannot change it. */
  readonly onAddToBoard: ((number: number) => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { post } = row;
  const person =
    post.authorHandle !== null
      ? null
      : own
        ? gt({ context: "names the reader as the author of a forum post" })`you`
        : (post.authorLabel ?? gt({ context: "an unnamed person wrote a forum post" })`someone`);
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
          {formatRelativeTimeLabel(post.createdAt, m)}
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
            aria-label={gt`Open ${{ handle: post.authorHandle }}’s thread`}
            disabled={member === undefined || member.state === "missing"}
            onClick={() => {
              if (member !== undefined) onOpenThread(member.threadId);
            }}
          >
            <SwarmAvatar
              handle={post.authorHandle}
              ordinal={member?.ordinal ?? 0}
              state={member?.state}
            />
            <span className="font-mono font-medium text-foreground">{post.authorHandle}</span>
          </button>
        )}
        {post.replyTo === null ? null : <SwarmPostChip number={post.replyTo} reply />}
        {row.isNew ? (
          <Badge variant="info" size="sm">
            <T>NEW</T>
          </Badge>
        ) : null}
        {onReply === null && onCite === null && onAddToBoard === null ? null : (
          <span className="ml-auto flex flex-wrap items-center justify-end">
            {onReply === null ? null : (
              <Button
                variant="ghost-muted"
                size="micro"
                aria-label={gt`Reply to #${{ number: post.number }}`}
                onClick={() =>
                  onReply({ number: post.number, author: post.authorHandle ?? person ?? "" })
                }
              >
                {gt({ context: "verb, answers a forum post" })`Reply`}
              </Button>
            )}
            {onCite === null ? null : (
              <Button
                variant="ghost-muted"
                size="micro"
                aria-label={gt`Cite #${{ number: post.number }} in your message`}
                onClick={() => onCite(post.number)}
              >
                {gt({ context: "verb, refers to a forum post in a new message" })`Cite`}
              </Button>
            )}
            {onAddToBoard === null ? null : (
              <Button variant="ghost-muted" size="micro" onClick={() => onAddToBoard(post.number)}>
                <T>Add to board</T>
              </Button>
            )}
          </span>
        )}
      </header>
      <SwarmMarkdown className="mt-1.5" text={post.body} authorHandle={post.authorHandle} />
      <SwarmPostExtras post={post} />
    </article>
  );
}
