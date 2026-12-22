import { createSwarmState } from "@t3tools/client-runtime/state/swarms";
import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";

export const {
  list: swarmsList,
  directory: swarmDirectory,
  forum: swarmForum,
  forumPage: swarmsForumPage,
  forumPost: swarmForumPost,
  forumPageAvailable: swarmForumPageAvailable,
  boardAvailable: swarmBoardAvailable,
  board: swarmBoard,
  boardClaim: swarmsBoardClaim,
  boardWrite: swarmsBoardWrite,
  boardDelete: swarmsBoardDelete,
  threadSwarmIdAtom,
  post: swarmsPost,
  start: swarmsStart,
  stop: swarmsStop,
  resume: swarmsResume,
  delete: swarmsDelete,
} = createSwarmState(connectionAtomRuntime, {
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});
