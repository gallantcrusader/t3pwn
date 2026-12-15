import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import * as Dialog from "../../components/ui/Dialog";
import { useAtomCommand } from "../../state/use-atom-command";

/** Runs a command and alerts on failure. Resolves null when it did not succeed. */
export function useReportedCommand<A, E, W>(command: AtomCommand<W, A, E>, failureTitle: string) {
  const run = useAtomCommand(command, { reportFailure: false });
  return async (value: W): Promise<{ readonly value: A } | null> => {
    const result = await run(value);
    if (result._tag === "Success") return { value: result.value };
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(failureTitle, failure instanceof Error ? failure.message : String(failure));
    }
    return null;
  };
}
