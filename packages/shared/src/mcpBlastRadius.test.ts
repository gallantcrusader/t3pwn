import { describe, expect, it } from "vite-plus/test";

import { classifyMcpServers, classifyMcpTool } from "./mcpBlastRadius.ts";

describe("classifyMcpTool", () => {
  it("trusts a read-only annotation over the name", () => {
    expect(classifyMcpTool({ name: "delete_everything", annotations: { readOnly: true } })).toEqual(
      {
        name: "delete_everything",
        networkCapable: false,
        localScope: true,
        readOnly: true,
        basis: "annotation",
      },
    );
  });

  it("marks an open-world annotation network-capable", () => {
    const result = classifyMcpTool({ name: "lookup", annotations: { openWorldHint: true } });
    expect(result.networkCapable).toBe(true);
    expect(result.basis).toBe("annotation");
  });

  it("gives an exec escape hatch the strictest classification", () => {
    expect(classifyMcpTool({ name: "execute_python" })).toMatchObject({
      networkCapable: true,
      localScope: false,
      readOnly: false,
      basis: "name-heuristic",
    });
  });

  it("infers read-only from a read verb", () => {
    expect(classifyMcpTool({ name: "get_status" })).toMatchObject({
      readOnly: true,
      networkCapable: false,
      basis: "name-heuristic",
    });
  });

  it("marks a network verb network-capable", () => {
    expect(classifyMcpTool({ name: "fetch_url" })).toMatchObject({
      networkCapable: true,
      readOnly: false,
    });
  });

  it("floors an unrecognized tool to most dangerous (danger by omission)", () => {
    expect(classifyMcpTool({ name: "frobnicate" })).toEqual({
      name: "frobnicate",
      networkCapable: true,
      localScope: false,
      readOnly: false,
      basis: "danger-floor",
    });
  });
});

describe("classifyMcpServers", () => {
  it("ranks servers by blast radius, danger-by-omission first", () => {
    const result = classifyMcpServers([
      { serverId: "safe", tools: [{ name: "get_x", annotations: { readOnly: true } }] },
      { serverId: "mystery", tools: [{ name: "frobnicate" }] },
      { serverId: "writer", tools: [{ name: "update_record", annotations: { readOnly: false } }] },
    ]);
    expect(result.map((server) => [server.serverId, server.severity])).toEqual([
      ["mystery", "critical"],
      ["writer", "medium"],
      ["safe", "low"],
    ]);
    expect(result[0]?.dangerByOmission).toBe(true);
  });

  it("rates a known network write high, not critical", () => {
    const [server] = classifyMcpServers([
      { serverId: "api", tools: [{ name: "post_message", annotations: { openWorld: true } }] },
    ]);
    expect(server?.severity).toBe("high");
    expect(server?.dangerByOmission).toBe(false);
  });
});
