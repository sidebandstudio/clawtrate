// T3 Code in Settings › Gateway, answered as the engine would (`t3-code.ts` in core): `?t3=` in
// the address picks what the gateway holds. Nothing here reaches T3 Code or any address; the link
// Connect opens names a made-up address.
//   (absent)     nothing; Connect opens the window, and the second check finds the sign-in proved
//   saved        Clawtrate's entry, signed in a day ago
//   expired      Clawtrate's entry, signed in 31 days ago
//   on           Clawtrate's entry switched on, by no window of this app's
//   unreachable  Connect: the gateway can't start a sign-in at the address
//   notcompleted Connect: the return is used, and no working sign-in follows
//   pending      Connect: the link waits for an approval that never comes
//   old          a gateway without the sign-in by link (before OpenClaw 2026.12.1)
//   unapplied    Clawtrate's entry, saved and not applied (reload off)
//   theirs       a `t3code` entry Clawtrate didn't write (no receipt)
//   stale        the first write meets settings another device changed
//   refused      the gateway refuses the write
//   noprefs      the connection keeps no preferences on the gateway, so no receipt can be kept
import {
  t3Address,
  type BridgeCommand,
  type ClawtrateState,
  type T3Check,
  type T3CodeView,
  type T3Outcome,
  type T3Start,
} from "@clawtrate/core";

/** The address the fixture's Clawtrate entry names. */
export const FIXTURE_T3_URL = "https://code.example.net/mcp";
/** The sign-in link Connect opens: a made-up address. */
export const FIXTURE_T3_LINK = "https://code.example.net/oauth/mcp/authorize?state=fixture";
const DAY = 24 * 60 * 60_000;

export function t3CodeCommands(param: string | null, now: () => number = Date.now) {
  const ours = ["saved", "expired", "on", "unapplied"].includes(param ?? "");
  let entry: T3CodeView["entry"] = ours ? "ours" : param === "theirs" ? "theirs" : "none";
  let url: string | null =
    entry === "ours" ? FIXTURE_T3_URL : entry === "theirs" ? "https://t3.example.org/mcp" : null;
  let on = param === "on";
  let windowAt: number | null = null;
  let signedInAt: number | null =
    param === "saved" ? now() - DAY : param === "expired" ? now() - 31 * DAY : null;
  let stale = param === "stale";
  let checks = 0;
  const view = (): T3CodeView => ({
    entry,
    url,
    applied: param !== "unapplied",
    receipts: param !== "noprefs",
    on,
    windowAt,
    signedInAt,
    linkSignIn: param !== "old",
  });
  const admin = (state: ClawtrateState) =>
    state.connection.status === "connected" && state.connection.canAdmin;
  const close = () => {
    on = false;
    windowAt = null;
  };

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
        return later(300, (): T3Start => {
          if (!admin(get())) throw new Error("Connecting T3 Code needs admin access.");
          const checked = t3Address(command.address);
          const refused = (outcome: T3Outcome): T3Start => ({ status: "stopped", outcome });
          if ("problem" in checked)
            return refused({ status: "refused", reason: "address", problem: checked.problem });
          if (param === "noprefs") return refused({ status: "refused", reason: "no-receipts" });
          if (entry === "theirs") return refused({ status: "refused", reason: "theirs" });
          if (param === "refused")
            return refused({
              status: "refused",
              reason: "gateway",
              message: "invalid config: mcp.servers.t3code.url",
            });
          if (stale) {
            stale = false;
            return refused({ status: "changed", view: view() });
          }
          entry = "ours";
          url = checked.url;
          if (param === "unreachable")
            return {
              status: "unreachable",
              view: view(),
              message: "MCP sign-in could not be started.",
            };
          on = true;
          windowAt = now();
          checks = 0;
          return { status: "link", link: FIXTURE_T3_LINK, view: view() };
        });
      case "checkT3SignIn":
        return later(100, (): T3Check => {
          if (!on || windowAt === null) return { status: "ended", view: view() };
          checks += 1;
          if (checks < 2 || param === "pending") return { status: "waiting" };
          close();
          if (param === "notcompleted") return { status: "not-completed", view: view() };
          signedInAt = now();
          return { status: "connected", view: view() };
        });
      case "endT3SignIn":
        return later(200, (): T3Outcome => {
          if (!admin(get())) throw new Error("Switching T3 Code off needs admin access.");
          if (entry !== "ours")
            return { status: "refused", reason: entry === "theirs" ? "theirs" : "nothing" };
          close();
          return { status: "done", view: view() };
        });
      case "disconnectT3Code":
        return later(300, (): T3Outcome => {
          if (!admin(get())) throw new Error("Disconnecting T3 Code needs admin access.");
          if (entry !== "ours")
            return { status: "refused", reason: entry === "theirs" ? "theirs" : "nothing" };
          entry = "none";
          url = null;
          close();
          signedInAt = null;
          return { status: "done", view: view() };
        });
      default:
        return undefined;
    }
  };
}
