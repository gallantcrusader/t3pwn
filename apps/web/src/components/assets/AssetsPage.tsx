import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type TargetAssetType, type TargetCompanyId } from "@t3tools/contracts/targetAsset";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import {
  targetAssetsCompanies,
  targetAssetsCounts,
  targetAssetsEnrich,
  targetAssetsList,
} from "../../state/targetAssets";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { WorkspacePageContainer } from "../WorkspacePageContainer";

const projectKeyOf = (project: EnvironmentProject) =>
  scopedProjectKey({ environmentId: project.environmentId, projectId: project.id });

const assetTypes: ReadonlyArray<TargetAssetType> = [
  "root_domain",
  "subdomain",
  "ip",
  "app",
  "service",
  "endpoint",
];

const typeLabel = (type: TargetAssetType) =>
  type
    .split("_")
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join(" ");

export function AssetsPage() {
  const projects = useProjects();
  const { environments } = useEnvironments();
  const [projectKey, setProjectKey] = useState<string | null>(null);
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
  return (
    <AssetsList
      project={project}
      projects={projects}
      projectLabel={projectLabel}
      setProjectKey={setProjectKey}
    />
  );
}

function AssetsList({
  project,
  projects,
  projectLabel,
  setProjectKey,
}: {
  readonly project: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectLabel: (project: EnvironmentProject) => string;
  readonly setProjectKey: (key: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [type, setType] = useState<TargetAssetType | null>(null);
  const [companyId, setCompanyId] = useState<TargetCompanyId | null>(null);
  const [enriching, setEnriching] = useState(false);
  const [enrichNote, setEnrichNote] = useState<string | null>(null);

  const listAtom = targetAssetsList({
    environmentId: project.environmentId,
    input: {
      projectId: project.id,
      dsl: query.trim().length > 0 ? query : undefined,
      type: type ?? undefined,
      companyId: companyId ?? undefined,
      limit: 100,
    },
  });
  const countsAtom = targetAssetsCounts({
    environmentId: project.environmentId,
    input: { projectId: project.id },
  });
  const companiesAtom = targetAssetsCompanies({
    environmentId: project.environmentId,
    input: {},
  });
  const refresh = useAtomRefresh(listAtom);
  const refreshCounts = useAtomRefresh(countsAtom);
  const enrich = useAtomCommand(targetAssetsEnrich);
  const result = useAtomValue(listAtom);
  const counts = AsyncResult.getOrElse(useAtomValue(countsAtom), () => null);
  const companies = AsyncResult.getOrElse(useAtomValue(companiesAtom), () => []);
  const data = AsyncResult.getOrElse(result, () => null);
  const runEnrich = async () => {
    setEnriching(true);
    const outcome = await enrich({
      environmentId: project.environmentId,
      input: { projectId: project.id },
    });
    setEnriching(false);
    if (outcome._tag === "Success") {
      setEnrichNote(gt`Checked ${outcome.value.checked} assets, updated ${outcome.value.updated}.`);
      refresh();
      refreshCounts();
    }
  };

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

        <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={gt`type:subdomain domain~"example.com" port>=443`}
          />
          <Button type="button" variant="outline" onClick={refresh} disabled={result.waiting}>
            <T>Refresh</T>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => void runEnrich()}
            disabled={enriching}
          >
            {enriching ? gt`Enriching…` : gt`Enrich assets`}
          </Button>
        </div>
        {enrichNote === null ? null : <p className="text-xs text-muted-foreground">{enrichNote}</p>}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={type === null ? "secondary" : "outline"}
            size="compact"
            onClick={() => setType(null)}
          >
            <T>All</T>
            <span className="ml-1 tabular-nums">{counts?.total ?? 0}</span>
          </Button>
          {assetTypes.map((assetType) => (
            <Button
              key={assetType}
              type="button"
              variant={type === assetType ? "secondary" : "outline"}
              size="compact"
              onClick={() => setType(assetType)}
            >
              {typeLabel(assetType)}
              <span className="ml-1 tabular-nums">{counts?.byType[assetType] ?? 0}</span>
            </Button>
          ))}
          <Select
            value={companyId ?? "all"}
            onValueChange={(value) => {
              setCompanyId(value === "all" || value === null ? null : (value as TargetCompanyId));
            }}
          >
            <SelectTrigger aria-label={gt`Company`} className="w-52">
              <SelectValue>
                {companyId === null
                  ? gt`All companies`
                  : (companies.find((company) => company.id === companyId)?.name ??
                    gt`Unknown company`)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">{gt`All companies`}</SelectItem>
              {companies.map((company) => (
                <SelectItem key={company.id} value={company.id}>
                  {company.name} (
                  {counts?.companies.find((c) => c.companyId === company.id)?.count ?? 0})
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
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
                    <td className="p-2">
                      {asset.companyId === null ? (
                        <T>None</T>
                      ) : (
                        (companies.find((company) => company.id === asset.companyId)?.name ??
                        asset.companyId)
                      )}
                    </td>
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
