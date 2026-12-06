// Removing the OpenClaw Clawtrate set up, in the fixture mode (F-514, `?removal=`): Settings ›
// Gateway offers it, and the host's removal plays its steps. `ok` removes it; `refused` refuses on
// the gateway's folder; `lock` refuses without the install's lock; `logs` stops at OpenClaw's logs
// folder, and Try again finishes it; `unfinished` is an earlier removal that stopped part way after
// the program went, so a press without Keep can't delete the data, and Finish removing finishes;
// `profile` can't delete the profile's folder without Keep; `gateway` removes it but can't forget
// the gateway, and the report's Forget does; `restore` is an earlier removal that stopped with the
// profile's folder set aside, which Keep can't put back until Try again; `unconfirmed` keeps the
// profile's folder but can't read where a removal would have set it aside; `unchecked` is an
// earlier removal that set the profile's folder aside, where Keep can't read it, so no look finds it.
// Every value is made up.

import {
  INSTALL_OPENCLAW_VERSION,
  initialSetupState,
  type BridgeCommand,
  type ClawtrateState,
  type InstalledOpenClaw,
  type SetupRemoval,
} from "@clawtrate/core";

const PARAMS = [
  "ok",
  "refused",
  "lock",
  "logs",
  "unfinished",
  "profile",
  "gateway",
  "restore",
  "unconfirmed",
  "unchecked",
] as const;
export type RemovalParam = (typeof PARAMS)[number];

export function removalParam(params: URLSearchParams): RemovalParam | null {
  const value = params.get("removal");
  return PARAMS.find((each) => each === value) ?? null;
}

/** The fixture host's removal: what its record names and how each press goes. */
export function removalFixture(
  param: RemovalParam,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
  later: (ms: number, run: () => void) => void,
) {
  let presses = 0;
  let gone = false;
  const publish = (removal: SetupRemoval | null) => {
    const state = get();
    set({ ...state, setup: { ...(state.setup ?? initialSetupState), removal } });
  };
  return {
    installed: (): InstalledOpenClaw | null =>
      gone
        ? null
        : {
            version: INSTALL_OPENCLAW_VERSION,
            unfinished: param === "unfinished" || param === "restore" || param === "unchecked",
            profileLeft: param === "unfinished",
          },
    /** Answers the removal's commands; false for any other. */
    command(command: BridgeCommand): boolean {
      if (command.type === "setupCloseRemoval") {
        publish(null);
        return true;
      }
      // Forgotten from the report: the connection goes and the report stays.
      if (command.type === "disconnect" && param === "gateway") {
        const state = get();
        set({ ...state, connection: { ...state.connection, status: "idle", gatewayUrl: null } });
        return true;
      }
      if (command.type !== "setupRemove") return false;
      presses += 1;
      const { keepData } = command;
      const at = (step: number): SetupRemoval => ({
        phase: "removing",
        step,
        keepData,
        refusal: null,
        failure: null,
        report: [],
      });
      // Checking is the fixture's at once: the picture of progress shows a step done.
      const refusal = param === "refused" ? "profile" : param === "lock" ? "lock" : null;
      publish(at(refusal ? 0 : 1));
      if (refusal) {
        later(300, () => publish({ ...at(0), phase: "refused", refusal }));
        return true;
      }
      if (param === "profile" && !keepData) {
        later(300, () =>
          publish({
            ...at(1),
            phase: "failed",
            failure: "profile",
            report: [
              { item: "service", state: "removed" },
              { item: "service-file", state: "trash" },
              { item: "profile", state: "left" },
              { item: "program", state: "left" },
              { item: "record", state: "left" },
            ],
          }),
        );
        return true;
      }
      const unread = param === "unconfirmed" || param === "unchecked";
      if ((param === "restore" || unread) && keepData && presses === 1) {
        later(300, () =>
          publish({
            ...at(1),
            phase: "failed",
            failure: unread ? "unconfirmed" : "restore",
            report: [
              { item: "service", state: "removed" },
              { item: "profile", state: param === "unchecked" ? "unknown" : "left" },
              { item: "program", state: "left" },
              { item: "record", state: "left" },
            ],
          }),
        );
        return true;
      }
      if (param === "unfinished" && !keepData) {
        later(300, () =>
          publish({
            ...at(1),
            phase: "failed",
            failure: "data",
            report: [
              { item: "service", state: "removed" },
              { item: "profile", state: "left" },
              { item: "program", state: "removed" },
              { item: "record", state: "left" },
            ],
          }),
        );
        return true;
      }
      if (param === "logs" && presses === 1) {
        later(600, () =>
          publish({
            ...at(1),
            phase: "failed",
            failure: "logs",
            report: [
              { item: "service", state: "removed" },
              { item: "service-file", state: "trash" },
              { item: "profile", state: "left" },
              { item: "program", state: "left" },
              { item: "record", state: "left" },
            ],
          }),
        );
        return true;
      }
      later(300, () => publish(at(2)));
      later(600, () => publish(at(3)));
      later(900, () => {
        gone = true;
        publish({
          ...at(3),
          phase: "done",
          report: [
            { item: "service", state: "removed" },
            { item: "service-file", state: "trash" },
            {
              item: "profile",
              state: !keepData
                ? "removed"
                : param === "unfinished" || param === "restore" || unread
                  ? "left"
                  : "kept",
            },
            { item: "program", state: "removed" },
            { item: "record", state: "removed" },
            { item: "log", state: "left" },
            ...(param === "gateway" ? [{ item: "gateway", state: "left" } as const] : []),
          ],
          ...(param === "gateway" ? { forget: get().connection.gatewayUrl ?? "" } : {}),
        });
      });
      return true;
    },
  };
}
