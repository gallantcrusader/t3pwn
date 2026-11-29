import { createFileRoute } from "@tanstack/react-router";
import { FindingsPage } from "../components/findings/FindingsPage";
import { validateFindingsSearch } from "../components/findings/findingsSearch.logic";

function FindingsRoute() {
  const target = Route.useSearch();
  // A new link target remounts the page, so it selects that project and finding.
  return (
    <FindingsPage
      key={`${target.environmentId ?? ""}/${target.projectId ?? ""}/${target.findingId ?? ""}`}
      {...target}
    />
  );
}

export const Route = createFileRoute("/_chat/findings")({
  validateSearch: validateFindingsSearch,
  component: FindingsRoute,
});
