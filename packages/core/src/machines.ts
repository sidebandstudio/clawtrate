// Where a bot runs and the gateway's machines (docs/design/controls.md,
// sections 14 and 15). Read now and not kept: every answer carries the time it
// was read, and the engine retains nothing between reads (nothing here is in
// `ClawtrateState` or in a collection of the client). What each method of
// OpenClaw 2026.10.6 returned on a development instance is in
// `docs/decisions.md` ("Where a bot runs and Machines").
//
// Everything here is what the gateway's settings say or what the gateway
// reported, and nothing is inferred from it: a configured host is not where a
// command ran, a stored path or node equal to another bot's is the same
// setting and no more, and an approvals file's settings are not what a command
// will do. A command's machine, a bot's workspace and its browser settings are
// read apart; none is inferred from another.

import { asRecord, type RawRecord } from "./mapping.ts";
/** A name, a label, an id, a stored setting's value. */
export const MAX_MACHINE_NAME_CHARS = 128;
/** A path the gateway reports or a person types. */
export const MAX_PATH_CHARS = 4096;

/** The `tools.exec.host` values OpenClaw 2026.10.6 accepts. Any other stored value is shown as it is. */
export const KNOWN_HOSTS = ["auto", "sandbox", "gateway", "node"];

export type Security = "deny" | "allowlist" | "full";
export type Ask = "off" | "on-miss" | "always";

/** Why a fact is not shown: the tier lacks a scope, the machine is away, or the read failed. */
export type Unavailable =
  | { status: "needs-admin" }
  | { status: "needs-pairing" }
  | { status: "not-connected" }
  /** A node whose approvals are a host-native policy, not a file. */
  | { status: "not-a-file" }
  | { status: "failed"; message: string };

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

/** A tool list as stored: allow or deny, the bot's own or every bot's. */
export type ToolLists = { allow: string[] | null; deny: string[] | null };

/** What a bot's settings store about the browser. Nothing here says which browser it uses. */
export type BrowserSettings = {
  /** The bot's own `tools.allow` and `tools.deny`, and the gateway's for every bot, as stored. */
  own: ToolLists;
  everyBot: ToolLists;
  /** The gateway's own switches as stored: `browser.enabled` and the browser plugin's `enabled`. */
  gateway: { control: boolean | null; plugin: boolean | null };
  /** Clawtrate's computer plugin's entry: the profile named for this bot, and its `enabled` flag. */
  plugin: { present: boolean; enabled: boolean | null; profile: string | null };
};

export type InventoryAccount = { id: string; label: string | null; bound: boolean };
export type ToolServer = {
  name: string;
  /** A deny-list entry naming the server, as stored (`<server>__*`, its name, or `*`). */
  deniedBy: { list: "bot" | "every-bot"; entry: string } | null;
  /** Offered in the bot's latest task's listing; null when there is no listing to read. */
  offered: boolean | null;
};
/** A plugin's credential field as `plugins.credentials.inspect` described it; never its value. */
export type CredentialField = { label: string; kind: string; unresolved: boolean };
export type PluginCredentials = {
  plugin: string;
  fields: CredentialField[] | Unavailable;
  fieldsOmitted: number;
};

/**
 * Where a bot runs (section 14), in parts that are read apart, so a read that
 * hangs holds back only its own part. Each part carries the time it was read.
 */
export type PlacementParts = {
  /** `config.get` and `node.list`. */
  commands: {
    readAt: number;
    /** `config.get` `hash`, the revision this answer was read from; a save sends it back. */
    configHash: string | null;
    /** The gateway reports its active revision equal to its saved one; null when it doesn't report both. */
    configActive: boolean | null;
    commands: CommandPlace;
    /** Other bots whose stored node is the same as this bot's. */
    sameMachine: string[];
    /** The paired machines, for the choice of where its commands run. */
    nodes: NodeFacts[];
    nodesOmitted: number;
  };
  /** `agents.list`. */
  workspace: {
    readAt: number;
    /** `agents.list` `workspace`, as the gateway reports it. */
    workspace: string | null;
    /** Other bots whose reported workspace path is the same as this bot's. */
    sameWorkspace: string[];
  };
  /** `config.get`. */
  browser: { readAt: number; browser: BrowserSettings };
  /** Inventory: what its settings name. Not whether it can use each. */
  inventory: {
    readAt: number;
    accounts: InventoryAccount[] | Unavailable;
    toolServers: ToolServer[];
    /** The task whose listing `offered` comes from, and when it was read. */
    listing: { key: string; readAt: number } | null;
    secrets: string[] | Unavailable;
    /** `tools.fs.workspaceOnly` as stored, the bot's own or every bot's. */
    workspaceOnly: { value: boolean; set: "bot" | "every-bot" } | null;
  };
  /** Enabled plugins' credential fields (admin), read one field after another. */
  credentials: {
    readAt: number;
    /** Empty when the settings enable no plugin. */
    plugins: PluginCredentials[] | Unavailable;
    pluginsOmitted: number;
  };
};
export type PlacementPart = keyof PlacementParts;
export const PLACEMENT_PARTS: readonly PlacementPart[] = [
  "commands",
  "workspace",
  "browser",
  "inventory",
  "credentials",
];

export type ApprovalLevels = { security: Security | null; ask: Ask | null };

/** A machine's exec approvals file, as read with admin. Its path and socket are not kept. */
export type ApprovalsFile = {
  hash: string | null;
  exists: boolean;
  defaults: ApprovalLevels;
  /** The defaults the gateway reports it resolved, where it reports them (the gateway's machine). */
  resolved: ApprovalLevels | null;
  entries: Array<{ botId: string; levels: ApprovalLevels; allowlist: number }>;
  entriesOmitted: number;
};

export type MachineRow = {
  /** `gateway`, or the node's id. */
  id: string;
  kind: "gateway" | "node";
  name: string;
  node: NodeFacts | null;
  /** Bots whose stored host names this machine: `gateway`, or `node` with exactly this id. */
  named: string[];
  approvals: ApprovalsFile | Unavailable;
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

/** Settings, Machines (section 15). */
export type MachinesView = {
  readAt: number;
  machines: MachineRow[];
  nodesOmitted: number;
  devices: DeviceRow[] | Unavailable;
  devicesOmitted: number;
};

/** A machine's defaults, as the four choices of section 15. */
export type DefaultsChoice = "always" | "miss" | "allow" | "never";
export const DEFAULTS_CHOICES: readonly DefaultsChoice[] = ["always", "miss", "allow", "never"];

/** How a save ended. Only `saved` says the gateway answered that it stored the change. */
export type ConfigSave =
  | {
      status: "saved";
      /** What `config.get` reported after the write. */
      place: CommandPlace;
      /**
       * `applied`: the read-back revision is the one this write's receipt names, and the
       * gateway reports it active. `failed`: the gateway answered that it persisted the
       * change but didn't apply it. `pending`: anything else.
       */
      active: "applied" | "pending" | "failed";
      /** The gateway's words when it answered with a persisted-change refusal, in any state. */
      message: string | null;
    }
  /** The gateway refused it, in `message`, with an answer that establishes nothing was saved. */
  | { status: "refused"; message: string }
  /**
   * Sent, with no answer that settles it: it may or may not have landed. `place` is the
   * setting read back afterwards, or null when that read failed too.
   */
  | { status: "unknown"; message: string; place: CommandPlace | null };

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
