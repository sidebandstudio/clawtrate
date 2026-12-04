// T3 Code in Settings › Gateway, answered as the engine would (`t3-sign-in.ts` in core), its state
// kept in `ClawtrateState.t3Code`: `?t3=` in the address picks what the gateway holds. Nothing here
// reaches T3 Code or any address; the link Connect opens names a made-up address.
//   (absent)     nothing; Connect opens the window, and the engine's second check finds it proved
//   saved        Clawtrate's entry, signed in a day ago
//   expired      Clawtrate's entry, signed in 31 days ago
//   on           Clawtrate's entry switched on, by no window of this app's
//   pending      Connect: the link waits for an approval that never comes
//   unreachable  Connect: the gateway can't start a sign-in at the address; Connect again: the
//                gateway refuses the write
//   notcompleted Connect: the return is used, and the proof doesn't pass
//   elsewhere    Connect, with the gateway on another computer: the address beside it isn't T3
//                Code; then a typed one connects
//   old          a gateway without the sign-in by link (before OpenClaw 2026.12.1)
//   readfails    the gateway's settings can't be read
//   unapplied    Clawtrate's entry, saved and not applied (reload off)
//   theirs       a `t3code` entry Clawtrate didn't write (no receipt)
//   stale        the first write meets settings another device changed
//   refused      the gateway refuses the write
//   noprefs      the connection keeps no preferences on the gateway, so no receipt can be kept
import {
  initialT3Code,
  t3Address,
  type BridgeCommand,
  type ClawtrateState,
  type T3CodeState,
  type T3CodeView,
  type T3Outcome,
  type T3StartAnswer,
} from "@clawtrate/core";

/** The address the fixture's Clawtrate entry names. */
export const FIXTURE_T3_URL = "https://code.example.net/mcp";
/** The sign-in link Connect opens: a made-up address. */
export const FIXTURE_T3_LINK = "https://code.example.net/oauth/mcp/authorize?state=fixture";
const DAY = 24 * 60 * 60_000;
const CHECK_MS = 3_000;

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
  let attempt = 0;
  let presses = 0;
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

  return function answer(
    command: BridgeCommand,
    get: () => ClawtrateState,
    set: (next: ClawtrateState) => void,
    deferred: (run: () => void, ms: number) => void,
  ): Promise<unknown> | undefined {
    const t3 = (next: Partial<T3CodeState>) => {
      const state = get();
      set({ ...state, t3Code: { ...(state.t3Code ?? initialT3Code), view: view(), ...next } });
    };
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
    const close = () => {
      on = false;
      windowAt = null;
    };
    /** The engine's own asking: the second ask finds the return used. */
    const ask = (mine: number, asked: number) =>
      deferred(() => {
        if (attempt !== mine || !on) return;
        if (asked < 1 || param === "pending") return ask(mine, asked + 1);
        close();
        if (param === "notcompleted") t3({ waiting: false, ended: "not-completed" });
        else {
          signedInAt = now();
          t3({ waiting: false, ended: null });
        }
      }, CHECK_MS);
    switch (command.type) {
      case "readT3Code":
        return later(0, () => {
          if (param === "readfails") {
            t3({ readFailed: "The gateway didn't answer." });
            throw new Error("The gateway didn't answer.");
          }
          t3({ readFailed: null });
          return view();
        });
      case "connectT3Code":
        return later(300, (): T3StartAnswer => {
          if (!admin(get())) throw new Error("Connecting T3 Code needs admin access.");
          const checked = t3Address(command.address);
          const refused = (outcome: T3Outcome): T3StartAnswer => ({ status: "stopped", outcome });
          if ("problem" in checked)
            return refused({ status: "refused", reason: "address", problem: checked.problem });
          if (param === "noprefs") return refused({ status: "refused", reason: "no-receipts" });
          if (entry === "theirs") return refused({ status: "refused", reason: "theirs" });
          presses += 1;
          if (param === "refused" || (param === "unreachable" && presses > 1))
            return refused({
              status: "refused",
              reason: "gateway",
              message: "invalid config: mcp.servers.t3code.url",
            });
          if (stale) {
            stale = false;
            t3({});
            return refused({ status: "changed", view: view() });
          }
          if (param === "elsewhere" && presses === 1) {
            t3({ ended: "unreachable", tried: "https://gateway.example.net/mcp", away: true });
            return { status: "ended" };
          }
          entry = "ours";
          url = checked.url;
          if (param === "unreachable") {
            t3({ ended: "unreachable", tried: checked.url });
            return { status: "ended" };
          }
          on = true;
          windowAt = now();
          attempt += 1;
          ask(attempt, 0);
          t3({ waiting: true, ended: null, tried: null });
          return { status: "link", link: FIXTURE_T3_LINK, url: checked.url };
        });
      case "checkT3SignIn":
        return later(0, () => undefined);
      case "endT3SignIn":
        return later(200, (): T3Outcome => {
          if (!admin(get())) throw new Error("Switching T3 Code off needs admin access.");
          attempt += 1;
          if (entry !== "ours")
            return { status: "refused", reason: entry === "theirs" ? "theirs" : "nothing" };
          close();
          t3({ waiting: false, ended: null });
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
          t3({ waiting: false, ended: null });
          return { status: "done", view: view() };
        });
      default:
        return undefined;
    }
  };
}
