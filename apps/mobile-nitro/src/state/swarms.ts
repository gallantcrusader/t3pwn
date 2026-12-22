import { createSwarmState } from "@t3tools/client-runtime/state/swarms";
import { connectionAtomRuntime } from "../connection/runtime.ts";
import { serverEnvironment } from "./server.ts";

export const {
  list: swarmsList,
  directory: swarmDirectory,
  forum: swarmForum,
  forumPage: swarmsForumPage,
  forumPost: swarmForumPost,
  forumPageAvailable: swarmForumPageAvailable,
  threadSwarmIdAtom,
  boardAvailable: swarmBoardAvailable,
  board: swarmBoard,
  boardClaim: swarmsBoardClaim,
  boardWrite: swarmsBoardWrite,
  boardDelete: swarmsBoardDelete,
  post: swarmsPost,
  start: swarmsStart,
  stop: swarmsStop,
  resume: swarmsResume,
  delete: swarmsDelete,
} = createSwarmState(connectionAtomRuntime, {
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});
