// What a call of a connected service's tool did, from its item alone: one rule, used by the live
// event and by a reread of the record alike, so the two always say the same.
import { serverOf, TOOL_SERVER_NAME } from "@clawtrate/agents/rules";
import { cleanText, shownPath } from "@clawtrate/agents/text";

/**
 * What a call used of a connected service: its `tool`, or what it offers, one thing by its
 * `address` or, with neither, the list.
 */
export interface ServiceCall {
  /**
   * The service, as the person named it. None with a `tool` whose program joins the two names and
   * doesn't say where the first one ends, and none for the list of every service's.
   */
  name?: string;
  tool?: string;
  address?: string;
}

/** The longest name of a service or a tool here; a longer one is cut. */
export const MAX_SERVICE_NAME_CHARS = 128;

/** The longest address here: a longer one is cut in the middle. The whole is in the raw call. */
export const MAX_SERVICE_ADDRESS_CHARS = 240;

/** Claude Code's own tools for what services offer, and Codex's, by what each does. */
const OFFERS = new Map<string, "list" | "read">([
  ["ListMcpResourcesTool", "list"],
  ["ReadMcpResourceTool", "read"],
  ["ReadMcpResourceDirTool", "read"],
  ["list_mcp_resources", "list"],
  ["list_mcp_resource_templates", "list"],
  ["read_mcp_resource", "read"],
]);

/** Codex's title of a call: "shelf: get_note". */
const CODEX_TITLE = /^([A-Za-z0-9_-]+): ([A-Za-z0-9_./-]+)$/u;

/** An item of an ACP program, which titles its calls as it likes (`toolItemId`). */
const ACP_ITEM = ":tool:";

/** A title of one that is a tool's joined name: "shelf_get_note". Not the engine's own tools'. */
const JOINED = new RegExp(`^(?!${TOOL_SERVER_NAME}_)[A-Za-z0-9.-]+(?:_[A-Za-z0-9.-]+)+$`, "u");

const given = (value: unknown): string | undefined =>
  typeof value === "string" ? cleanText(value, MAX_SERVICE_NAME_CHARS) || undefined : undefined;

/** The service and the tool a call's title names; nothing for a title that names no service. */
function named(title: string, acp: boolean): { server: string; tool: string } | undefined {
  if (title.startsWith("mcp__")) {
    const { server, tool } = serverOf(title);
    return server === "" || tool === undefined || tool === "" ? undefined : { server, tool };
  }
  const [, server, tool] = (!acp && CODEX_TITLE.exec(title)) || [];
  return server === undefined || tool === undefined ? undefined : { server, tool };
}

/**
 * What the call of a work item used of a connected service. Nothing for any other item, such as one
 * of the engine's own tools. `input`: the call as the record keeps it, asked only for a call that
 * needs it.
 */
export function serviceOfCall(call: {
  id: unknown;
  kind: unknown;
  title: unknown;
  engineTool?: unknown;
  input?: () => unknown;
}): ServiceCall | undefined {
  const { id, kind, title, engineTool, input } = call;
  if (kind !== "tool_call" || engineTool != null || typeof title !== "string") return undefined;
  const acp = String(id).includes(ACP_ITEM);
  const of = named(title, acp);
  if (of?.server === TOOL_SERVER_NAME) return undefined;
  const offer = OFFERS.get(of?.tool ?? title);
  // OpenCode reads what a service offers with the tool it reads files with.
  const reads = acp && title === "Read";
  if (offer === undefined && !reads) {
    if (of !== undefined) return { name: given(of.server)!, tool: given(of.tool)! };
    return acp && JOINED.test(title) ? { tool: given(title)! } : undefined;
  }
  const asked = input?.();
  const { server, uri } = (typeof asked === "object" && asked !== null ? asked : {}) as Record<
    string,
    unknown
  >;
  const name = given(server);
  if (offer === "list" || (reads && name !== undefined && uri === undefined))
    return name === undefined ? {} : { name };
  const address =
    typeof uri === "string"
      ? shownPath(cleanText(uri, uri.length), MAX_SERVICE_ADDRESS_CHARS)
      : undefined;
  return name === undefined || address === undefined ? undefined : { name, address };
}
