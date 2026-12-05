// OpenClaw's settings in the fixture (docs/design/gateway-settings.md sections 5 and 7): the
// changes waiting in Settings › OpenClaw's foot, answered as the engine would. The fixture's
// gateway is the only writer, so a save reads back as written. Every value is made up.
//
//   &settings=pending      two changes that restart OpenClaw wait for one save
//   &settings=since        one of them was changed on another device since
//   &settings=restarting   OpenClaw is restarting to apply them
//   &settings=refused      OpenClaw refused one value; it keeps waiting
//   &settings=unconfirmed  saved, but no read showed it running
//   &settings=changedsince saved, then changed on another device
//   &settings=latched      two changes wait, and the host refuses Discard: a Save holds its latch
//
// All OpenClaw settings answers its search from a small made-up schema, through core's own
// `searchSettings` and `rowOf`, so a row shows what the real one would: a secret only as set.

import {
  changeRefusal,
  rowOf,
  searchSettings,
  settingProblem,
  type SchemaSetting,
  type SettingsSearch,
  type SettingsStamp,
  type SettingValue,
  SAVE_UNDER_WAY,
  SETTLE_OUT_OF_DATE,
  SINCE_CHANGED,
  type BridgeCommand,
  type ClawtrateState,
  type GatewaySettingsState,
  type StagedSetting,
} from "@clawtrate/core";

const SCENES = [
  "pending",
  "since",
  "restarting",
  "refused",
  "unconfirmed",
  "changedsince",
  "latched",
] as const;

export type SettingsParam = (typeof SCENES)[number] | null;

export function settingsParam(params: URLSearchParams): SettingsParam {
  const value = params.get("settings");
  return SCENES.includes(value as (typeof SCENES)[number])
    ? (value as (typeof SCENES)[number])
    : null;
}

const BIND: StagedSetting = {
  path: "gateway.bind",
  label: "Who can reach OpenClaw",
  value: "tailnet",
  baseline: { value: "loopback", set: true },
};
const PORT: StagedSetting = {
  path: "gateway.port",
  label: "Port",
  value: 18800,
  baseline: { value: 18790, set: true },
};

export function fixtureGatewaySettings(
  param: SettingsParam,
  now: number,
  gatewayId: string | null,
): GatewaySettingsState | undefined {
  switch (param) {
    case null:
      return undefined;
    case "pending":
    case "latched":
      return { gatewayId, staged: [BIND, PORT], save: null };
    case "since":
      return {
        gatewayId,
        staged: [BIND, { ...PORT, since: { value: 18810, set: true } }],
        save: null,
      };
    case "restarting":
      return { gatewayId, staged: [], save: { ...saved(now, gatewayId), status: "restarting" } };
    case "refused":
      return {
        gatewayId,
        staged: [{ ...BIND, value: "everywhere", issue: "Choose one of the offered values." }],
        save: {
          ...saved(now, gatewayId),
          status: "failed",
          error: "OpenClaw refused this change. Nothing was changed.",
        },
      };
    case "unconfirmed":
      return {
        gatewayId,
        staged: [],
        save: { ...saved(now, gatewayId), status: "savedUnconfirmed" },
      };
    case "changedsince":
      return {
        gatewayId,
        staged: [],
        save: {
          ...saved(now, gatewayId),
          status: "changedSince",
          current: [{ path: PORT.path, label: PORT.label, value: 18810, set: true }],
        },
      };
  }
}

function saved(now: number, gatewayId: string | null): NonNullable<GatewaySettingsState["save"]> {
  return {
    id: `fixture-settings-${now}`,
    status: "saved",
    written: [BIND, PORT].map(({ path, label, value }) => ({ path, label, value })),
    restart: true,
    current: [],
    acknowledged: true,
    revision: "fixture-revision",
    error: null,
    at: now,
    gatewayId,
  };
}

const setting = (over: Partial<SchemaSetting> & Pick<SchemaSetting, "path">): SchemaSetting => ({
  label: null,
  help: null,
  group: "Gateway",
  kind: "listed",
  check: {},
  secret: false,
  owner: null,
  ...over,
});

/** The made-up schema All OpenClaw settings lists in the fixture, in its order. */
const SCHEMA: SchemaSetting[] = [
  setting({
    path: "gateway.bind",
    label: "Who can reach OpenClaw",
    help: "Which networks can connect to your OpenClaw. This computer only is the safest.",
    kind: "choice",
    check: { choices: ["loopback", "lan", "tailnet", "auto", "custom"] },
  }),
  setting({
    path: "gateway.port",
    label: "Port",
    help: "The number other devices use to reach OpenClaw on this computer.",
    kind: "number",
    check: { integer: true, min: 1, max: 65535 },
  }),
  setting({ path: "gateway.auth.token", label: "Sign-in token", secret: true }),
  setting({
    path: "gateway.tls.enabled",
    label: "Use TLS",
    help: "OpenClaw takes encrypted connections only.",
    kind: "switch",
  }),
  setting({
    path: "discovery.mdns.mode",
    label: "Show OpenClaw to nearby devices",
    help: "Lets apps on your network find OpenClaw without typing its address.",
    kind: "choice",
    check: { choices: ["off", "minimal", "full"] },
  }),
  setting({ path: "gateway.projects.nativeGitHubSearch", kind: "switch" }),
  setting({
    path: "media.maxSizeMb",
    label: "Largest file a bot takes, in MB",
    help: "A file bigger than this is refused.",
    group: "Media",
    kind: "number",
    check: { integer: true, min: 1, max: 500 },
  }),
  setting({
    path: "browser.tabCleanup.enabled",
    label: "Close the browser's idle tabs",
    help: "Closes tabs OpenClaw's browser hasn't used for a while.",
    group: "Browser",
    kind: "switch",
  }),
  setting({
    path: "memory.search.cache.enabled",
    label: "Keep memory search's cache",
    help: "Keeps what memory search worked out, so it reindexes faster.",
    group: "Memory",
    kind: "switch",
  }),
  setting({
    path: "messages.ackReaction",
    label: "Reaction when a message arrives",
    group: "Messages",
    kind: "text",
    check: { maxLength: 200 },
  }),
  setting({
    path: "messages.groupChat.mentionOnly",
    label: "Answer in groups only when mentioned",
    group: "Messages",
    kind: "switch",
  }),
  setting({
    path: "agents.defaults.model",
    label: "Default model",
    group: "Agents",
    kind: "text",
    owner: "Default model",
  }),
];

/** What the fixture's gateway holds: made-up values, a secret only as the redaction marker. */
const values = new Map<string, SettingValue>([
  ["gateway.bind", "loopback"],
  ["gateway.port", 18790],
  ["gateway.auth.token", "__OPENCLAW_REDACTED__"],
  ["gateway.tls.enabled", false],
  ["discovery.mdns.mode", "off"],
  ["media.maxSizeMb", 25],
  ["browser.tabCleanup.enabled", true],
  ["memory.search.cache.enabled", false],
  ["messages.ackReaction", "👀"],
  ["messages.groupChat.mentionOnly", true],
  ["agents.defaults.model", "openai/gpt-5.5"],
]);
const RESTARTS = new Set([
  "gateway.bind",
  "gateway.port",
  "gateway.tls.enabled",
  "discovery.mdns.mode",
  "media.maxSizeMb",
  "browser.tabCleanup.enabled",
  "memory.search.cache.enabled",
]);

/** The group sizes a whole schema has, made up. */
const GROUP_TOTALS: Record<string, number> = {
  Gateway: 212,
  Media: 12,
  Browser: 14,
  Memory: 40,
  Messages: 31,
  Agents: 165,
};

function searchFixture(query: string, stamp: SettingsStamp): SettingsSearch {
  const found = searchSettings(SCHEMA, query);
  return {
    rows: found.shown.map((each) =>
      rowOf(
        each,
        values.has(each.path)
          ? { value: values.get(each.path)!, set: true }
          : { value: null, set: false },
        RESTARTS.has(each.path) ? "restart" : "hot",
      ),
    ),
    groups: found.groups.map((group) => ({
      ...group,
      total: GROUP_TOTALS[group.group] ?? group.total,
    })),
    matched: found.matched,
    total: 3_215,
    more: false,
    stamp,
  };
}

/** The foot's commands, answered as the engine would on a gateway nobody else writes. */
export function gatewaySettingsCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
  param: SettingsParam = null,
): Promise<unknown> | undefined {
  const current = get().gatewaySettings ?? { gatewayId: null, staged: [], save: null };
  const put = (next: GatewaySettingsState) => set({ ...get(), gatewaySettings: next });
  switch (command.type) {
    case "discardGatewaySettings":
      if (param === "latched") return Promise.reject(new Error(SAVE_UNDER_WAY));
      put({ ...current, staged: [] });
      return Promise.resolve();
    case "settleGatewaySetting": {
      // As the engine: a press names the conflict its row showed.
      const edit = current.staged.find((each) => each.path === command.path);
      if (
        !edit?.since ||
        JSON.stringify(edit.since) !== JSON.stringify(command.since) ||
        JSON.stringify(edit.value) !== JSON.stringify(command.value)
      )
        return Promise.reject(new Error(SETTLE_OUT_OF_DATE));
      put({
        ...current,
        staged:
          command.keep === "theirs"
            ? current.staged.filter((each) => each.path !== command.path)
            : current.staged.map((each) => {
                if (each.path !== command.path || !each.since) return each;
                const { since, ...rest } = each;
                return { ...rest, baseline: since };
              }),
      });
      return Promise.resolve();
    }
    case "saveGatewaySettings": {
      if (current.staged.some((each) => each.since))
        return Promise.reject(new Error(SINCE_CHANGED));
      const at = Date.now();
      put({
        ...current,
        staged: [],
        save: {
          ...saved(at, current.gatewayId),
          written: current.staged.map(({ path, label, value }) => ({ path, label, value })),
        },
      });
      return Promise.resolve();
    }
    case "searchGatewaySettings":
      return Promise.resolve(searchFixture(command.query, command.stamp));
    case "changeGatewaySetting": {
      // As the bridge: the rule the rows were offered by.
      const found = SCHEMA.find((each) => each.path === command.path);
      const refused = changeRefusal(found);
      if (refused || !found) return Promise.reject(new Error(refused ?? ""));
      const problem = settingProblem(found, command.value);
      if (problem) return Promise.reject(new Error(problem));
      const label = found.label ?? found.path;
      if (!RESTARTS.has(found.path)) {
        values.set(found.path, command.value);
        put({
          ...current,
          save: {
            ...saved(Date.now(), current.gatewayId),
            restart: false,
            written: [{ path: found.path, label, value: command.value }],
          },
        });
        return Promise.resolve("applied");
      }
      const baseline = { value: values.get(found.path) ?? null, set: values.has(found.path) };
      put({
        ...current,
        staged: [
          ...current.staged.filter((each) => each.path !== found.path),
          { path: found.path, label, value: command.value, baseline },
        ],
      });
      return Promise.resolve("staged");
    }
    default:
      return undefined;
  }
}
