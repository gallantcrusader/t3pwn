import { createFileRoute } from "@tanstack/react-router";
import { FindingsPage } from "../components/findings/FindingsPage";

export const Route = createFileRoute("/_chat/findings")({ component: FindingsPage });
