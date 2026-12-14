import { createFileRoute } from "@tanstack/react-router";
import { ApprovalsPage } from "../components/policy/ApprovalsPage";

export const Route = createFileRoute("/_chat/approvals")({
  component: ApprovalsPage,
});
