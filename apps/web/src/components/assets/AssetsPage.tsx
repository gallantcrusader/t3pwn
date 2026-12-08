import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { targetAssetsList } from "../../state/targetAssets";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { WorkspacePageContainer } from "../WorkspacePageContainer";

const projectKeyOf = (project: EnvironmentProject) =>
  scopedProjectKey({ environmentId: project.environmentId, projectId: project.id });

export function AssetsPage() {
  const projects = useProjects();
  const { environments } = useEnvironments();
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const project =
    projects.find((candidate) => projectKeyOf(candidate) === projectKey) ?? projects[0];
  const projectLabel = (candidate: EnvironmentProject) => {
    const environment = environments.find(
      (entry) => entry.environmentId === candidate.environmentId,
    );
    return [candidate.title, candidate.workspaceRoot, environment?.label]
      .filter((part) => part !== undefined)
      .join(" · ");
  };
  if (project === undefined) {
    return (
      <WorkspacePageContainer width="expanded">
        <h1 className="text-xl font-semibold">
          <T>Assets</T>
        </h1>
        <p className="text-muted-foreground">
          <T>Choose a project to inspect its inventory.</T>
        </p>
      </WorkspacePageContainer>
    );
  }
  const atom = targetAssetsList({
    environmentId: project.environmentId,
    input: { projectId: project.id, dsl: query.trim().length > 0 ? query : undefined, limit: 100 },
  });
  return (
    <AssetsList
      project={project}
      projectLabel={projectLabel}
      query={query}
      setQuery={setQuery}
      setProjectKey={setProjectKey}
      atom={atom}
    />
  );
}

function AssetsList({
  project,
  projectLabel,
  query,
  setQuery,
  setProjectKey,
  atom,
}: {
  readonly project: EnvironmentProject;
  readonly projectLabel: (project: EnvironmentProject) => string;
  readonly query: string;
  readonly setQuery: (query: string) => void;
  readonly setProjectKey: (key: string) => void;
  readonly atom: ReturnType<typeof targetAssetsList>;
}) {
  const gt = useGT();
  const projects = useProjects();
  const refresh = useAtomRefresh(atom);
  const result = useAtomValue(atom);
  const data = AsyncResult.getOrElse(result, () => null);
  return (
    <WorkspacePageContainer width="expanded">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">
            <T>Assets</T>
          </h1>
          <Select
            value={projectKeyOf(project)}
            onValueChange={(value) => {
              if (value !== null) setProjectKey(value);
            }}
          >
            <SelectTrigger aria-label={gt`Project`}>
              <SelectValue>{projectLabel(project)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {projects.map((candidate) => (
                <SelectItem key={projectKeyOf(candidate)} value={projectKeyOf(candidate)}>
                  {projectLabel(candidate)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={gt`type:subdomain domain~"example.com" port>=443`}
            className="max-w-xl"
          />
          <button
            type="button"
            className="rounded-md border px-3 py-1.5 text-sm"
            onClick={refresh}
            disabled={result.waiting}
          >
            <T>Refresh</T>
          </button>
        </div>
        {result._tag === "Failure" ? (
          <p className="text-error">
            <T>Could not load assets. Check the query and try again.</T>
          </p>
        ) : data === null ? (
          <p className="text-muted-foreground">
            <T>Loading assets…</T>
          </p>
        ) : data.assets.length === 0 ? (
          <p className="text-muted-foreground">
            <T>No assets match.</T>
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left">
                <tr>
                  <th className="p-2">
                    <T>Type</T>
                  </th>
                  <th className="p-2">
                    <T>Identity</T>
                  </th>
                  <th className="p-2">
                    <T>Company</T>
                  </th>
                  <th className="p-2">
                    <T>Last seen</T>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.assets.map((asset) => (
                  <tr key={asset.id} className="border-t">
                    <td className="p-2 font-mono text-xs">{asset.type}</td>
                    <td className="p-2 break-all">
                      {asset.domain ?? asset.ip ?? asset.url ?? asset.appName ?? asset.id}
                    </td>
                    <td className="p-2">{asset.companyId ?? <T>None</T>}</td>
                    <td className="p-2 text-muted-foreground">{asset.lastSeen}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {gt`Showing ${{ count: data?.assets.length ?? 0 }} of ${{ total: data?.total ?? 0 }} assets.`}
        </p>
      </div>
    </WorkspacePageContainer>
  );
}
