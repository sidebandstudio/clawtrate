// Where a bot runs and the gateway's machines (docs/design/controls.md,
// sections 14 and 15). Read now and not kept: every answer carries the time it
// was read, and the engine retains nothing between reads (nothing here is in
// `ClawtrateState` or in a collection of the client). What each method of
// OpenClaw 2026.10.6 returned on a development instance is in
// `docs/decisions.md` ("Where a bot runs and Machines").
//
// Everything here is what the gateway's settings say or what the gateway
// reported, and nothing is inferred from it: a configured host is not where a
// command ran, and a stored node equal to another bot's is the same setting and
// no more.

import { asRecord, type RawRecord } from "./mapping.ts";
/** A name, a label, an id, a stored setting's value. */
export const MAX_MACHINE_NAME_CHARS = 128;
/** A path the gateway reports or a person types. */
export const MAX_PATH_CHARS = 4096;

/** The `tools.exec.host` values OpenClaw 2026.10.6 accepts. Any other stored value is shown as it is. */
export const KNOWN_HOSTS = ["auto", "sandbox", "gateway", "node"];

/** A paired machine as `node.list` reported it: last seen, never inferred. */
export type NodeFacts = {
  id: string;
  name: string;
  connected: boolean;
  /** `lastSeenAtMs`; while it is disconnected, the gateway's last record of it. */
  lastSeenAt: number | null;
  /** The gateway's `lastSeenReason` (`connect`, …), as given. */
  lastSeenReason: string | null;
  /** The gateway approved its commands (`approvalState: "approved"`). */
  approved: boolean;
  /** It declares both approvals commands, so its file can be read with admin. */
  approvalsCommands: boolean;
  /** `system.run` is among the commands it declares. */
  listsRun: boolean;
  /** `node.list` reports it paired (`paired: true`); a connected node can be unpaired. */
  paired: boolean;
};

/**
 * A bot's command machine as its settings store it (`tools.exec.host` and
 * `.node`, the bot's own over the gateway's for every bot). A session can
 * name another, and where a command ran is only in its own result.
 */
export type CommandPlace = {
  /** The bot's own stored values, or null when it stores none. */
  ownHost: string | null;
  ownNode: string | null;
  /** The gateway's stored values for every bot. */
  defaultHost: string | null;
  defaultNode: string | null;
  /** The stored host: the bot's own, else every bot's; null when neither is set. */
  host: string | null;
  /** The stored host is one OpenClaw 2026.10.6 accepts (`KNOWN_HOSTS`); null when none is stored. */
  hostSupported: boolean | null;
  /** The host comes from the gateway's setting for every bot. */
  inherited: boolean;
  /** The stored node: the bot's own, else every bot's (the gateway reads them so, whichever set the host). */
  nodeSelector: string | null;
  /** The node comes from the gateway's setting for every bot. */
  nodeInherited: boolean;
  /** The listed machine whose id is exactly the stored node, or null. No name is matched. */
  node: NodeFacts | null;
};

export type DeviceRow = {
  id: string;
  /** The operator's label when there is one, else the name the device gave. */
  name: string;
  role: string | null;
  connected: boolean;
  lastSeenAt: number | null;
  lastSeenReason: string | null;
  thisDevice: boolean;
  /** Its role, its roles and its tokens' roles are all `operator`: the gateway lets it manage its own record. */
  operatorOnly: boolean;
};

// Reading ---------------------------------------------------------------------------------

const cap = (value: string, max: number) => (value.length > max ? value.slice(0, max) : value);
const str = (value: unknown, max = MAX_MACHINE_NAME_CHARS): string | null =>
  typeof value === "string" && value.trim() !== "" ? cap(value, max) : null;
const rec = (value: unknown): RawRecord => asRecord(value) ?? {};

const entriesOf = (config: RawRecord) => rec(rec(config.agents).entries);
const entryOf = (config: RawRecord, botId: string) => rec(entriesOf(config)[botId]);
const toolsOf = (config: RawRecord) => rec(config.tools);

/** The stored command place of a bot (`tools.exec.host`, `.node`), read as the gateway reads them. */
export function readCommandPlace(
  config: RawRecord,
  botId: string,
  nodes: readonly NodeFacts[],
): CommandPlace {
  const own = rec(rec(entryOf(config, botId).tools).exec);
  const all = rec(toolsOf(config).exec);
  const ownHost = str(own.host);
  const defaultHost = str(all.host);
  const ownNode = str(own.node);
  const defaultNode = str(all.node);
  const host = ownHost ?? defaultHost;
  const nodeSelector = ownNode ?? defaultNode;
  return {
    ownHost,
    ownNode,
    defaultHost,
    defaultNode,
    host,
    hostSupported: host === null ? null : KNOWN_HOSTS.includes(host),
    inherited: ownHost === null && defaultHost !== null,
    nodeSelector,
    nodeInherited: ownNode === null && defaultNode !== null,
    node: nodeSelector === null ? null : (nodes.find((node) => node.id === nodeSelector) ?? null),
  };
}
