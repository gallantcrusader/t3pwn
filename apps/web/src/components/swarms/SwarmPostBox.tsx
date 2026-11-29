import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { swarmPostFailureMessage } from "@t3tools/client-runtime/state/swarms";
import type { EnvironmentId, Swarm } from "@t3tools/contracts";
import { XIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { useSoftwareKeyboardOpen } from "../../hooks/useSoftwareKeyboardOpen";
import { useClientSettings } from "../../hooks/useSettings";
import { swarmsPost } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { swarmPostSendsOnKey } from "./swarmPost.logic";

export interface SwarmReplyTarget {
  readonly number: number;
  /** An agent's handle, or how the forum names the person who wrote the post. */
  readonly author: string;
}

/** Where a person writes to the swarm. A post wakes the agents it addresses, or all of them. */
export function SwarmPostBox({
  inputId,
  environmentId,
  swarm,
  replyTo,
  onReplyToChange,
  resume,
}: {
  readonly inputId: string;
  readonly environmentId: EnvironmentId;
  readonly swarm: Pick<Swarm, "id" | "status">;
  readonly replyTo: SwarmReplyTarget | null;
  readonly onReplyToChange: (replyTo: SwarmReplyTarget | null) => void;
  /** Shown beside the reason when the swarm is stopped. */
  readonly resume: { readonly disabled: boolean; readonly run: () => void };
}) {
  const gt = useGT();
  const resolve = useMessages();
  const post = useAtomCommand(swarmsPost);
  const canPost = useAtomValue(swarmsPost.permissionAtom(environmentId));
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const softwareKeyboardOpen = useSoftwareKeyboardOpen();
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const stopped = swarm.status === "stopped";
  const closed = stopped || !canPost;
  const sendable = !closed && !sending && body.trim() !== "";

  const send = async () => {
    if (!sendable) return;
    setSending(true);
    const result = await post({
      environmentId,
      input: {
        swarmId: swarm.id,
        body,
        ...(replyTo === null ? {} : { replyTo: replyTo.number }),
      },
    });
    setSending(false);
    if (result._tag === "Success") {
      setBody("");
      onReplyToChange(null);
    } else {
      toastManager.add({
        type: "error",
        title: gt("Could not post to the swarm"),
        description:
          swarmPostFailureMessage(squashAtomCommandFailure(result), resolve) ?? undefined,
      });
    }
  };

  return (
    <form
      className="mx-auto flex w-full max-w-4xl flex-col gap-1.5 border-t border-border/60 px-5 pt-3 pb-4 sm:px-6"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      {replyTo === null || closed ? null : (
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <span>
            {gt("Replying to #{number} by {author}", {
              number: replyTo.number,
              author: replyTo.author,
            })}
          </span>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-micro"
            aria-label={gt("Cancel reply")}
            onClick={() => onReplyToChange(null)}
          >
            <XIcon />
          </Button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <Textarea
          id={inputId}
          rows={1}
          value={body}
          disabled={closed}
          aria-label={gt("Message the swarm")}
          placeholder={gt("Message the swarm. Write @handle to address one agent.")}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            if (
              !swarmPostSendsOnKey(event.nativeEvent, { sendShortcut, body, softwareKeyboardOpen })
            )
              return;
            event.preventDefault();
            void send();
          }}
        />
        <Button type="submit" disabled={!sendable}>
          {gt("Send", { $context: "verb, posts a message to the swarm forum" })}
        </Button>
      </div>
      {stopped ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            <T>This swarm is stopped. Resume it to message the agents.</T>
          </span>
          <Button type="button" size="compact" disabled={resume.disabled} onClick={resume.run}>
            <T>Resume swarm</T>
          </Button>
        </div>
      ) : canPost ? null : (
        <p className="text-xs text-muted-foreground">
          <T>This connection lacks permission to post to the swarm.</T>
        </p>
      )}
    </form>
  );
}
