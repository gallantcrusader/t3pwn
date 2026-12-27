import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TrafficExchangeId, TrafficSort } from "@t3tools/contracts/traffic";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useEnvironments } from "../../state/environments";
import {
  trafficBody,
  trafficCompact,
  trafficDeleteAll,
  trafficDeleteHost,
  trafficDetail,
  trafficHosts,
  trafficList,
  trafficProxyStatus,
  trafficStats,
} from "../../state/traffic";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { WorkspacePageContainer } from "../WorkspacePageContainer";

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const formatTime = (ts: number): string => new Date(ts).toLocaleTimeString();

const statusClass = (status: number): string =>
  status >= 500 ? "text-error" : status >= 400 ? "text-warning" : "text-success";

const sorts: ReadonlyArray<TrafficSort> = ["newest", "oldest", "largest", "slowest"];

export function TrafficPage() {
  const { environments } = useEnvironments();
  const [environmentId, setEnvironmentId] = useState<EnvironmentId | null>(null);
  const environment =
    environments.find((entry) => entry.environmentId === environmentId) ?? environments[0];
  if (environment === undefined) {
    return (
      <WorkspacePageContainer width="expanded">
        <h1 className="text-xl font-semibold">
          <T>Traffic</T>
        </h1>
        <p className="text-muted-foreground">
          <T>Connect an environment to inspect captured traffic.</T>
        </p>
      </WorkspacePageContainer>
    );
  }
  return (
    <TrafficBrowser
      environmentId={environment.environmentId}
      environmentLabel={environment.label ?? environment.environmentId}
      environments={environments}
      setEnvironmentId={setEnvironmentId}
    />
  );
}

function TrafficBrowser({
  environmentId,
  environmentLabel,
  environments,
  setEnvironmentId,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label?: string;
  }>;
  readonly setEnvironmentId: (id: EnvironmentId) => void;
}) {
  const gt = useGT();
  const [host, setHost] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [method, setMethod] = useState<string | null>(null);
  const [sort, setSort] = useState<TrafficSort>("newest");
  const [selected, setSelected] = useState<TrafficExchangeId | null>(null);

  const hostsAtom = trafficHosts({ environmentId, input: {} });
  const listAtom = trafficList({
    environmentId,
    input: {
      host: host ?? undefined,
      query: query.trim().length > 0 ? query.trim() : undefined,
      method: method ?? undefined,
      sort,
      limit: 100,
    },
  });
  const statsAtom = trafficStats({ environmentId, input: {} });
  const proxyAtom = trafficProxyStatus({ environmentId, input: {} });
  const hostsResult = useAtomValue(hostsAtom);
  const listResult = useAtomValue(listAtom);
  const stats = AsyncResult.getOrElse(useAtomValue(statsAtom), () => null);
  const proxy = AsyncResult.getOrElse(useAtomValue(proxyAtom), () => null);
  const hosts = AsyncResult.getOrElse(hostsResult, () => null);
  const data = AsyncResult.getOrElse(listResult, () => null);

  const refreshList = useAtomRefresh(listAtom);
  const refreshHosts = useAtomRefresh(hostsAtom);
  const refreshStats = useAtomRefresh(statsAtom);
  const deleteHost = useAtomCommand(trafficDeleteHost);
  const deleteAll = useAtomCommand(trafficDeleteAll);
  const compact = useAtomCommand(trafficCompact);

  const refreshAll = () => {
    refreshList();
    refreshHosts();
    refreshStats();
  };

  const removeHost = async () => {
    if (host === null) return;
    const outcome = await deleteHost({ environmentId, input: { host } });
    if (outcome._tag === "Success") {
      setHost(null);
      refreshAll();
    }
  };

  const clearAll = async () => {
    const outcome = await deleteAll({ environmentId, input: {} });
    if (outcome._tag === "Success") {
      setSelected(null);
      refreshAll();
    }
  };

  const compactTraffic = async () => {
    const outcome = await compact({ environmentId, input: {} });
    if (outcome._tag === "Success") refreshAll();
  };

  return (
    <WorkspacePageContainer width="expanded">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">
            <T>Traffic</T>
          </h1>
          <div className="flex items-center gap-2">
            {environments.length > 1 ? (
              <Select
                value={environmentId}
                onValueChange={(value) => {
                  if (value !== null) setEnvironmentId(value as EnvironmentId);
                }}
              >
                <SelectTrigger aria-label={gt`Environment`}>
                  <SelectValue>{environmentLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {environments.map((entry) => (
                    <SelectItem key={entry.environmentId} value={entry.environmentId}>
                      {entry.label ?? entry.environmentId}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
            <Button
              type="button"
              variant="outline"
              onClick={refreshAll}
              disabled={listResult.waiting}
            >
              <T>Refresh</T>
            </Button>
          </div>
        </div>

        <div className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[auto_1fr_auto_auto_auto]">
          <Select
            value={host ?? "all"}
            onValueChange={(value) => setHost(value === "all" || value === null ? null : value)}
          >
            <SelectTrigger aria-label={gt`Host`} className="w-56">
              <SelectValue>{host ?? gt`All hosts`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">{gt`All hosts`}</SelectItem>
              {(hosts?.hosts ?? []).map((entry) => (
                <SelectItem key={entry.host} value={entry.host}>
                  {entry.host} ({entry.count})
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={gt`Search URL, headers, or body preview`}
          />
          <Select
            value={method ?? "all"}
            onValueChange={(value) =>
              setMethod(value === "all" || value === null ? null : value.toUpperCase())
            }
          >
            <SelectTrigger aria-label={gt`Method`} className="w-32">
              <SelectValue>{method ?? gt`Any method`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">{gt`Any method`}</SelectItem>
              {["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {entry}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Select
            value={sort}
            onValueChange={(value) => {
              if (value !== null && sorts.includes(value as TrafficSort)) {
                setSort(value as TrafficSort);
              }
            }}
          >
            <SelectTrigger aria-label={gt`Sort`} className="w-32">
              <SelectValue>{sort}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {sorts.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {entry}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="compact"
              onClick={removeHost}
              disabled={host === null}
            >
              <T>Delete host</T>
            </Button>
            <Button type="button" variant="outline" size="compact" onClick={compactTraffic}>
              <T>Compact</T>
            </Button>
            <Button type="button" variant="destructive" size="compact" onClick={clearAll}>
              <T>Clear all</T>
            </Button>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg border p-3 text-sm">
            <p className="font-medium">
              <T>Capture</T>
            </p>
            <p className="text-muted-foreground">
              {proxy === null
                ? gt`Status unavailable`
                : gt`${proxy.state}${proxy.address === null ? "" : ` · ${proxy.address}`}`}
            </p>
            <p className="mt-1 break-all text-xs text-muted-foreground">
              {proxy?.caPath ?? gt`No CA yet`}
            </p>
            <p className="text-xs text-muted-foreground">
              {gt`Passthrough hosts: ${proxy?.passthrough.length ?? 0}`}
            </p>
          </div>
          <div className="rounded-lg border p-3 text-sm">
            <p className="font-medium">
              <T>Stored traffic</T>
            </p>
            <p className="text-muted-foreground">
              {gt`${stats?.exchanges ?? 0} exchanges across ${stats?.hosts ?? 0} hosts`}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {gt`${formatBytes((stats?.requestBytes ?? 0) + (stats?.responseBytes ?? 0))} of bodies · ${formatBytes(stats?.blobBytes ?? 0)} spilled · database ${formatBytes(stats?.databaseBytes ?? 0)}`}
            </p>
          </div>
          <div className="rounded-lg border p-3 text-sm">
            <p className="font-medium">
              <T>Proxy counters</T>
            </p>
            <p className="text-muted-foreground">
              {gt`${proxy?.counters.exchanges ?? 0} captured · ${proxy?.counters.tunnels ?? 0} tunnels · ${proxy?.counters.interceptFailures ?? 0} fail-open`}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {gt`Search ${stats?.ftsEnabled === true ? "uses FTS5 trigram" : "falls back to LIKE"}.`}
            </p>
          </div>
        </div>

        {listResult._tag === "Failure" ? (
          <p className="text-error">
            <T>Could not load traffic. Check the filters and try again.</T>
          </p>
        ) : data === null ? (
          <p className="text-muted-foreground">
            <T>Loading traffic…</T>
          </p>
        ) : data.exchanges.length === 0 ? (
          <p className="text-muted-foreground">
            <T>No captured traffic matches.</T>
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left">
                <tr>
                  <th className="p-2">
                    <T>Time</T>
                  </th>
                  <th className="p-2">
                    <T>Method</T>
                  </th>
                  <th className="p-2">
                    <T>URL</T>
                  </th>
                  <th className="p-2">
                    <T>Status</T>
                  </th>
                  <th className="p-2">
                    <T>Size</T>
                  </th>
                  <th className="p-2">
                    <T>Duration</T>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.exchanges.map((exchange) => (
                  <tr
                    key={exchange.id}
                    className="cursor-pointer border-t hover:bg-muted/40"
                    onClick={() => setSelected(exchange.id)}
                  >
                    <td className="p-2 text-xs text-muted-foreground">{formatTime(exchange.ts)}</td>
                    <td className="p-2 font-mono text-xs">{exchange.method}</td>
                    <td className="p-2 max-w-[28rem] break-all">{exchange.url}</td>
                    <td className={`p-2 font-mono text-xs ${statusClass(exchange.status)}`}>
                      {exchange.status === 0 ? gt`error` : exchange.status}
                    </td>
                    <td className="p-2 text-xs">
                      {formatBytes(exchange.reqLen + exchange.respLen)}
                    </td>
                    <td className="p-2 text-xs">{exchange.durationMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {gt`Showing ${data?.exchanges.length ?? 0} of ${data?.total ?? 0} exchanges.`}
        </p>

        {selected !== null ? (
          <ExchangeDetail
            environmentId={environmentId}
            exchangeId={selected}
            onClose={() => setSelected(null)}
          />
        ) : null}
      </div>
    </WorkspacePageContainer>
  );
}

function ExchangeDetail({
  environmentId,
  exchangeId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly exchangeId: TrafficExchangeId;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [side, setSide] = useState<"request" | "response">("request");
  const detailAtom = trafficDetail({ environmentId, input: { id: exchangeId } });
  const detail = AsyncResult.getOrElse(useAtomValue(detailAtom), () => null);
  const bodyAtom = trafficBody({
    environmentId,
    input: { id: exchangeId, side, length: 1_048_576 },
  });
  const body = AsyncResult.getOrElse(useAtomValue(bodyAtom), () => null);
  const bodyText =
    body === null
      ? ""
      : new TextDecoder().decode(
          Uint8Array.from(atob(body.dataBase64), (character) => character.charCodeAt(0)),
        );
  return (
    <div className="rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">
          {detail === null ? gt`Loading exchange…` : `${detail.method} ${detail.url}`}
        </h2>
        <div className="flex gap-2">
          <Button
            type="button"
            variant={side === "request" ? "secondary" : "outline"}
            size="compact"
            onClick={() => setSide("request")}
          >
            <T>Request</T>
          </Button>
          <Button
            type="button"
            variant={side === "response" ? "secondary" : "outline"}
            size="compact"
            onClick={() => setSide("response")}
          >
            <T>Response</T>
          </Button>
          <Button type="button" variant="outline" size="compact" onClick={onClose}>
            <T>Close</T>
          </Button>
        </div>
      </div>
      {detail === null ? null : (
        <div className="mt-3 grid gap-3">
          <p className="text-xs text-muted-foreground">
            {gt`${detail.host}:${detail.port} · ${detail.scheme} · ${detail.contentType || "no content type"} · ${detail.reqLen} B up / ${detail.respLen} B down`}
            {detail.error === null ? "" : ` · ${detail.error}`}
          </p>
          <pre className="max-h-72 overflow-auto rounded border bg-muted/30 p-2 text-xs">
            {side === "request" ? detail.reqHead : detail.respHead}
          </pre>
          <pre className="max-h-72 overflow-auto rounded border bg-muted/30 p-2 text-xs">
            {body === null
              ? gt`Loading body…`
              : bodyText.length > 0
                ? bodyText
                : (side === "request" ? detail.reqBodyPreview : detail.respBodyPreview) ||
                  gt`No captured body.`}
          </pre>
          <p className="text-xs text-muted-foreground">
            {gt`${formatBytes(body?.total ?? 0)} captured on this side.`}
            {body?.nextOffset === null || body === null
              ? ""
              : gt` Page continues at byte ${body.nextOffset}.`}
          </p>
        </div>
      )}
    </div>
  );
}
