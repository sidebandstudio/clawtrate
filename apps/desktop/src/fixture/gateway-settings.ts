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

import {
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
    case "changeGatewaySetting":
      return Promise.reject(new Error("The fixture has no setting to change here."));
    default:
      return undefined;
  }
}
