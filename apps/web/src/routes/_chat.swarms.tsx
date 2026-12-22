import { createFileRoute } from "@tanstack/react-router";
import { SwarmsPage, type SwarmsSearch } from "../components/swarms/SwarmsPage";

const param = (value: unknown) =>
  typeof value === "string" && value !== "" ? value.slice(0, 200) : undefined;

export const Route = createFileRoute("/_chat/swarms")({
  validateSearch: (raw: Record<string, unknown>): SwarmsSearch => {
    const env = param(raw.env);
    const project = param(raw.project);
    const swarm = param(raw.swarm);
    return {
      ...(env === undefined ? {} : { env }),
      ...(project === undefined ? {} : { project }),
      ...(swarm === undefined ? {} : { swarm }),
      ...(raw.view === "board" ? { view: "board" as const } : {}),
    };
  },
  component: SwarmsPage,
});
