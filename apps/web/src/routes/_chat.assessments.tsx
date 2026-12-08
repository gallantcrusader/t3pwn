import { createFileRoute } from "@tanstack/react-router";
import { AssessmentsPage } from "../components/assessments/AssessmentsPage";

export const Route = createFileRoute("/_chat/assessments")({
  component: AssessmentsPage,
});
