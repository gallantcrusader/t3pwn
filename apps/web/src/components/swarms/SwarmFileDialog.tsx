import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { AttachmentFilePreview } from "../files/AttachmentFilePreview";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import type { SwarmFileTarget } from "./swarmForumContext";

/** A post's upload or an agent's workspace file, shown over the forum in the app's file viewer. */
export function SwarmFileDialog({
  environmentId,
  target,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly target: SwarmFileTarget;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const name = target.kind === "upload" ? target.attachment.name : target.name;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup
        className="h-[min(85vh,52rem)] max-w-4xl overflow-hidden"
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{name}</DialogTitle>
        {target.kind === "upload" ? (
          <AttachmentFilePreview
            key={target.attachment.id}
            name={name}
            mimeType={target.attachment.mimeType}
            sizeBytes={target.attachment.sizeBytes}
            asset={{ environmentId, attachmentId: target.attachment.id }}
            onClose={onClose}
          />
        ) : (
          <AttachmentFilePreview
            key={target.resource.path}
            name={name}
            mimeType="application/octet-stream"
            sizeBytes={target.sizeBytes}
            asset={{ environmentId, resource: target.resource }}
            origin={gt({ context: "label for a file opened from the workspace" })`File`}
            onClose={onClose}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
