import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

export const useSwarmStartDialog = create<{
  readonly open: boolean;
  readonly projectRef: ScopedProjectRef | null;
}>(() => ({ open: false, projectRef: null }));

export function openSwarmStartDialog(projectRef: ScopedProjectRef | null = null) {
  useSwarmStartDialog.setState({ open: true, projectRef });
}
