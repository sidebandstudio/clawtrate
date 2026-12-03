// T3 Code in Settings › Gateway, answered as the engine would (`t3-code.ts` in core): `?t3=` in
// the address picks what the gateway holds. Nothing here reaches T3 Code or any address.
//   (absent)   nothing; Connect saves Clawtrate's entry, switched off
//   saved      Clawtrate's entry, with its receipt, applied
//   unapplied  Clawtrate's entry, saved and not applied (reload off)
//   theirs     a `t3code` entry Clawtrate didn't write (no receipt)
//   stale      the first write meets settings another device changed
//   refused    the gateway refuses the write
//   noprefs    the connection keeps no preferences on the gateway, so no receipt can be kept
import {
  t3Address,
  type BridgeCommand,
  type ClawtrateState,
  type T3CodeView,
  type T3Outcome,
} from "@clawtrate/core";

/** The address the fixture's Clawtrate entry names. */
export const FIXTURE_T3_URL = "https://code.example.net/mcp";

export function t3CodeCommands(param: string | null) {
  let entry: T3CodeView["entry"] =
    param === "saved" || param === "unapplied" ? "ours" : param === "theirs" ? "theirs" : "none";
  let url: string | null =
    entry === "ours" ? FIXTURE_T3_URL : entry === "theirs" ? "https://t3.example.org/mcp" : null;
  let stale = param === "stale";
  const view = (): T3CodeView => ({
    entry,
    url,
    applied: param !== "unapplied",
    receipts: param !== "noprefs",
  });
  const admin = (state: ClawtrateState) =>
    state.connection.status === "connected" && state.connection.canAdmin;

  return function answer(
    command: BridgeCommand,
    get: () => ClawtrateState,
    deferred: (run: () => void, ms: number) => void,
  ): Promise<unknown> | undefined {
    const later = <T>(ms: number, value: () => T) =>
      new Promise<T>((resolve, reject) =>
        deferred(() => {
          try {
            resolve(value());
          } catch (error) {
            reject(error);
          }
        }, ms),
      );
    switch (command.type) {
      case "readT3Code":
        return later(0, view);
      case "connectT3Code":
        return later(300, (): T3Outcome => {
          if (!admin(get())) throw new Error("Connecting T3 Code needs admin access.");
          const checked = t3Address(command.address);
          if ("problem" in checked)
            return { status: "refused", reason: "address", problem: checked.problem };
          if (param === "noprefs") return { status: "refused", reason: "no-receipts" };
          if (entry !== "none") return { status: "refused", reason: "theirs" };
          if (param === "refused")
            return {
              status: "refused",
              reason: "gateway",
              message: "invalid config: mcp.servers.t3code.url",
            };
          if (stale) {
            stale = false;
            return { status: "changed", view: view() };
          }
          entry = "ours";
          url = checked.url;
          return { status: param === "unapplied" ? "saved" : "done", view: view() };
        });
      case "disconnectT3Code":
        return later(300, (): T3Outcome => {
          if (!admin(get())) throw new Error("Disconnecting T3 Code needs admin access.");
          if (entry !== "ours")
            return { status: "refused", reason: entry === "theirs" ? "theirs" : "nothing" };
          entry = "none";
          url = null;
          return { status: "done", view: view() };
        });
      default:
        return undefined;
    }
  };
}
