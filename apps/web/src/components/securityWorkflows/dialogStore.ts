import type { Finding, ScopedProjectRef } from "@t3tools/contracts";
import { create } from "zustand";

export const useSecurityWorkflowDialog = create<{
  readonly open: boolean;
  readonly projectRef: ScopedProjectRef | null;
  readonly templateId: string | null;
  /** The finding a Verify or Fix action started from: it fills the form and the run links to it. */
  readonly finding: Finding | null;
}>(() => ({ open: false, projectRef: null, templateId: null, finding: null }));

export function openSecurityWorkflowDialog(
  projectRef: ScopedProjectRef | null = null,
  templateId: string | null = null,
  finding: Finding | null = null,
) {
  useSecurityWorkflowDialog.setState({ open: true, projectRef, templateId, finding });
}
