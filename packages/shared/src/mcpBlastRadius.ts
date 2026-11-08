/**
 * Advisory danger-by-omission classification for external MCP tools: annotations
 * (readOnly/destructive/openWorld) win, else a name heuristic, else the most-dangerous
 * floor (0's CAPABILITY FLOOR). Ported from 0 (0sec-labs/0, MIT OR Apache-2.0); not enforcement.
 */

export type McpBlastSeverity = "critical" | "high" | "medium" | "low";

const SEVERITY_ORDER: Readonly<Record<McpBlastSeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export type ClassificationBasis = "annotation" | "name-heuristic" | "danger-floor";

export interface McpToolAnnotations {
  readonly readOnly?: boolean;
  readonly readOnlyHint?: boolean;
  readonly destructive?: boolean;
  readonly destructiveHint?: boolean;
  readonly openWorld?: boolean;
  readonly openWorldHint?: boolean;
}

export interface McpToolDescriptor {
  readonly name: string;
  readonly annotations?: McpToolAnnotations;
}

export interface McpToolClassification {
  readonly name: string;
  readonly networkCapable: boolean;
  readonly localScope: boolean;
  readonly readOnly: boolean;
  readonly basis: ClassificationBasis;
}

const EXEC =
  /(^|[_-])(exec|eval|evaluate|script|shell|command|cmd|system|run|spawn|python|ruby|sh|bash|zsh|powershell|pwsh)([_-]|$)/;
const NETWORK =
  /(fetch|http|url|download|upload|send|post|request|browse|web|crawl|curl|wget|api|remote|publish|email|mail|slack|discord|webhook|dns|socket)/;
const READ =
  /(^|[_-])(get|list|read|search|find|lookup|describe|inspect|show|view|stat|status|info|count|resolve|query|head|peek|scan|detect)([_-]|$)/;
const WRITE =
  /(^|[_-])(set|update|create|add|insert|write|delete|remove|rm|drop|put|patch|edit|modify|rename|move|copy|install|deploy|kill|stop|start|restart|apply|push|commit|merge|revoke|grant|disable|enable)([_-]|$)/;

function defined(...values: ReadonlyArray<boolean | undefined>): boolean {
  return values.some((value) => value !== undefined);
}

/** Classify a single external MCP tool. Annotations win; else name heuristic; else the danger floor. */
export function classifyMcpTool(tool: McpToolDescriptor): McpToolClassification {
  const annotations = tool.annotations;
  if (
    annotations !== undefined &&
    defined(
      annotations.readOnly,
      annotations.readOnlyHint,
      annotations.destructive,
      annotations.destructiveHint,
      annotations.openWorld,
      annotations.openWorldHint,
    )
  ) {
    const readOnly = (annotations.readOnly ?? annotations.readOnlyHint) === true;
    const openWorld = (annotations.openWorld ?? annotations.openWorldHint) === true;
    return {
      name: tool.name,
      networkCapable: openWorld,
      localScope: !openWorld,
      readOnly,
      basis: "annotation",
    };
  }
  const name = tool.name.toLowerCase();
  if (EXEC.test(name)) {
    return {
      name: tool.name,
      networkCapable: true,
      localScope: false,
      readOnly: false,
      basis: "name-heuristic",
    };
  }
  const network = NETWORK.test(name);
  const read = READ.test(name);
  const write = WRITE.test(name);
  if (!network && !read && !write) {
    return {
      name: tool.name,
      networkCapable: true,
      localScope: false,
      readOnly: false,
      basis: "danger-floor",
    };
  }
  return {
    name: tool.name,
    networkCapable: network,
    localScope: !network,
    readOnly: read && !write,
    basis: "name-heuristic",
  };
}

export interface McpServerDescriptor {
  readonly serverId: string;
  readonly tools: ReadonlyArray<McpToolDescriptor>;
}

export interface McpServerBlastRadius {
  readonly serverId: string;
  readonly severity: McpBlastSeverity;
  readonly toolCount: number;
  readonly networkWriteCount: number;
  readonly writeCount: number;
  /** Tools with no annotation and no recognizable verb, floored to most-dangerous. */
  readonly unclassifiedCount: number;
  readonly dangerByOmission: boolean;
  readonly tools: ReadonlyArray<McpToolClassification>;
}

/** Aggregate one server's tools into a blast-radius profile with an advisory severity. */
function classifyMcpServer(server: McpServerDescriptor): McpServerBlastRadius {
  const tools = server.tools.map(classifyMcpTool).sort((a, b) => a.name.localeCompare(b.name));
  const networkWriteCount = tools.filter((t) => t.networkCapable && !t.readOnly).length;
  const writeCount = tools.filter((t) => !t.readOnly).length;
  const unclassifiedCount = tools.filter((t) => t.basis === "danger-floor").length;
  const dangerByOmission = unclassifiedCount > 0;
  const severity: McpBlastSeverity = dangerByOmission
    ? "critical"
    : networkWriteCount > 0
      ? "high"
      : writeCount > 0
        ? "medium"
        : "low";
  return {
    serverId: server.serverId,
    severity,
    toolCount: tools.length,
    networkWriteCount,
    writeCount,
    unclassifiedCount,
    dangerByOmission,
    tools,
  };
}

/** Classify many servers, most dangerous first, ties broken by server id. */
export function classifyMcpServers(
  servers: ReadonlyArray<McpServerDescriptor>,
): ReadonlyArray<McpServerBlastRadius> {
  return servers
    .map(classifyMcpServer)
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
        a.serverId.localeCompare(b.serverId),
    );
}
