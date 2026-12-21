// The gateway's map from a tool-server tool's effective name to its server and
// tool (`tools.effective`), kept per task: evidence of a call's tool before its
// result, read when the task opens and again when the gateway reports its
// plugins changed.
import { describe, expect, it } from "vitest";
import { builtinToolNames, mcpToolMap } from "../src/cards.ts";
import { MAX_BUILTIN_TOOLS, MAX_MCP_TOOLS } from "../src/state-bounds.ts";

const entry = (id: string, server: string, tool: string, extra: Record<string, unknown> = {}) => ({
  id,
  label: tool,
  description: "",
  rawDescription: "",
  source: "mcp",
  pluginId: "bundle-mcp",
  mcpServer: server,
  mcpToolName: tool,
  ...extra,
});
/** As OpenClaw 2026.10.6 answers it: `{agentId, profile, groups, toolAccess, notices}`. */
const answer = (tools: unknown[]) => ({
  agentId: "otto",
  profile: "default",
  groups: [
    {
      id: "core",
      label: "Built-in",
      source: "core",
      tools: [{ id: "read", label: "read", description: "", rawDescription: "", source: "core" }],
    },
    { id: "mcp", label: "MCP", source: "mcp", tools },
  ],
  toolAccess: {},
  notices: [],
});

describe("the tool map from tools.effective", () => {
  it("keeps tool-server tools by effective name, leaves out denied and other tools, and stops at its bound", () => {
    expect(
      mcpToolMap(
        answer([
          entry("t3code__t3_thread_launch", "t3code", "t3_thread_launch"),
          entry("t3code__t3_thread_launch-2", "t3code", "t3_thread_launch-2"),
          entry("coder__send_message", "coder", "send_message", { deniedBySession: true }),
          { id: "no_server", source: "mcp", mcpToolName: "x" },
        ]),
        MAX_MCP_TOOLS,
      ),
    ).toEqual({
      t3code__t3_thread_launch: { server: "t3code", tool: "t3_thread_launch" },
      "t3code__t3_thread_launch-2": { server: "t3code", tool: "t3_thread_launch-2" },
    });
    const many = Array.from({ length: MAX_MCP_TOOLS + 5 }, (_, i) =>
      entry(`s__t${i}`, "s", `t${i}`),
    );
    expect(Object.keys(mcpToolMap(answer(many), MAX_MCP_TOOLS))).toHaveLength(MAX_MCP_TOOLS);
    expect(mcpToolMap(null, MAX_MCP_TOOLS)).toEqual({});
  });
});

describe("the inventory's built-in and plugin tools, and the bot's workspace root", () => {
  const plugin = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    label: id,
    description: "",
    rawDescription: "",
    source: "plugin",
    pluginId: "skills",
    ...extra,
  });
  const withPlugins = (tools: unknown[]) => ({
    ...answer([entry("coder__send_message", "coder", "send_message")]),
    groups: [
      ...answer([entry("coder__send_message", "coder", "send_message")]).groups,
      { id: "plugins", label: "Plugins", source: "plugin", tools },
    ],
  });

  it("names core and plugin tools, never a tool-server or denied one, up to its bound", () => {
    expect(
      builtinToolNames(
        withPlugins([plugin("skills_search"), plugin("hidden", { deniedBySession: true })]),
        MAX_BUILTIN_TOOLS,
      ),
    ).toEqual(["read", "skills_search"]);
    const many = Array.from({ length: MAX_BUILTIN_TOOLS + 3 }, (_, i) => plugin(`p${i}`));
    expect(builtinToolNames(withPlugins(many), MAX_BUILTIN_TOOLS)).toHaveLength(MAX_BUILTIN_TOOLS);
  });
});
