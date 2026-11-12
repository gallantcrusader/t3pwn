import type { ScopedProjectRef } from "@t3tools/contracts";
import { create } from "zustand";

export const useSecurityWorkflowDialog = create<{
  readonly open: boolean;
  readonly projectRef: ScopedProjectRef | null;
  readonly templateId: string | null;
}>(() => ({ open: false, projectRef: null, templateId: null }));

export function openSecurityWorkflowDialog(
  projectRef: ScopedProjectRef | null = null,
  templateId: string | null = null,
) {
  useSecurityWorkflowDialog.setState({ open: true, projectRef, templateId });
}
