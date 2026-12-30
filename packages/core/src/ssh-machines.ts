// Bots on a machine reached over SSH: the desktop app on its engine lists the person's machines,
// sets Clawtrate up on one step by step, and works with its bots through a forward of its own. The
// host holds the machine and answers these; a window only says what was pressed. Every result is
// the machines package's own object, with its fixed words, never a machine's text.

import type { JoinWait } from "./joining.ts";

/** A machine the person may pick, listed only, never reached: the package's `FoundMachine`. */
export type FoundMachine = {
  name: string;
  /** Every name of the machine, `name` first. */
  names: readonly string[];
  from: ("ssh" | "tailscale")[];
  windows: boolean;
  online: boolean | null;
};

/**
 * One call's result, as the machines package gave it: its `state`, and the fields the package
 * gives with that state (`at`, `key`, `lingerCommand`, `phone`, …), each its own fixed word or
 * checked value.
 */
export type MachineResult = { readonly state: string };

/** The package's calls a run makes, in order. */
export type MachineCall = "reach" | "look" | "install" | "keepRunning" | "connect";

/** Adding a machine, or connecting it again: the latest run, until the next one starts. */
export type MachineRun = {
  /** The machine, by the name `ssh` reaches it by. */
  name: string;
  /** The step shown (the package's `StepId`): `connected`, `installing`, `keep-running`, `connect`. */
  step: string;
  /** `done` once the app works with the machine; `stopped` when a call's result stopped it. */
  status: "running" | "done" | "stopped";
  /** Each finished call's result, as the package gave it. A connection's own never carries its code. */
  results: { [call in MachineCall]?: MachineResult };
  /** An add that kept the machine but didn't switch to it: it couldn't, or it waited for a yes. */
  opened?: false;
  /** Connect again, of a machine kept here; else an Add. */
  again?: true;
  /** The window that pressed it, when one did. */
  by?: string;
};

/** The key a computer that isn't known here showed, as `ssh` writes it: its kind and fingerprint. */
export type ShownKey = { type: string; fingerprint: string };

/** The key a run stopped at, for the person to say yes to before anything signs in; else null. */
export function shownKeyOf({ status, results }: MachineRun): ShownKey | null {
  const stop = results.connect ?? results.reach;
  if (status !== "stopped" || stop?.state !== "host-unknown") return null;
  return (stop as { key?: ShownKey }).key ?? null;
}

/** The machine kept here. */
export type KeptMachineState = {
  /** What it is called here: the person's own name for it, else the name `ssh` reaches it by. */
  name: string;
  /** While the app works with its bots. */
  current: boolean;
  /**
   * This device's session there has ended: that engine let it go, or this app revoked it before a
   * removal. The machine reads as not connected; Connect again pairs again over SSH.
   */
  revoked: boolean;
  /** The latest removal's result, while the machine it didn't remove from stays kept here. */
  removal: MachineResult | null;
};

/** One of the machines kept here, told apart from the others by its id. */
export type KeptMachineEntry = KeptMachineState & {
  /** Its bot home's id: the same while it stays kept here. */
  id: string;
  /** The name `ssh` reaches it by. */
  target: string;
  /** Retry was pressed for it, and that try is under way. */
  trying?: true;
  /**
   * Why the latest Connect again of it failed, until the next one or until it is let in: the
   * package's result, or `check-ended` (Tailscale's check went unanswered), `other-version` (its
   * engine speaks another version) or `no-session` (it starts once someone signs in there).
   */
  failed?: MachineResult;
  /** An earlier launch started removing Clawtrate there, and its entry stayed: only Remove is left. */
  unfinished?: true;
  /** Its own Tailscale check, while one is shown for it (`MachineState.check`); none otherwise. */
  check?: MachineCheck;
};

/**
 * What brings back a computer that isn't connected, as its page has it: `retry` while its session
 * goes on, for the app keeps trying it by itself; once that ended, `connect-again` over SSH, or a new
 * `setup-code`. Null where Clawtrate was removed there, or may have been: only Remove is left.
 */
export function wayBack(
  computer: { kind: "ssh" | "code"; ended: boolean },
  entry: Pick<KeptMachineEntry, "removal" | "unfinished"> | undefined,
): "retry" | "connect-again" | "setup-code" | null {
  if (entry?.unfinished || entry?.removal?.state === "save-failed") return null;
  if (!computer.ended) return "retry";
  return computer.kind === "ssh" ? "connect-again" : "setup-code";
}

/** The package's removal steps that come once the service there is off and nothing runs. */
const AFTER_SERVICE: readonly unknown[] = ["root", "home", "link", "program"];

/**
 * Where a removal that didn't finish stopped, by the package's `at`. `list`: only the write of the
 * list here failed. `unknown`: the answer was lost, or a press's own answer never came
 * (`unconfirmed`), so it may have been done. `reach`: that computer wasn't reached, which says
 * nothing of what is still there. `half`: the service there is off, and what was left failed.
 * `there`: nothing was taken off.
 */
export type RemovalStop = "list" | "unknown" | "reach" | "half" | "there";
export function removalStop(result: MachineResult): RemovalStop {
  if (result.state === "save-failed") return "list";
  if (result.state === "installation-unverified") return "unknown";
  const { at } = result as { at?: unknown };
  if (result.state === "unconfirmed" || at === "no-answer") return "unknown";
  if (at === "reach") return "reach";
  return AFTER_SERVICE.includes(at) ? "half" : "there";
}
/**
 * Whether nobody knows if Clawtrate is still there after a removal that ended with `result`: it got no
 * answer, or an earlier one didn't and none since showed that it is there (`unsure`).
 */
export const removalUnsure = (result: MachineResult): boolean =>
  removalStop(result) === "unknown" || (result as { unsure?: unknown }).unsure === true;

/** The machines on the connection the window draws. */
export type MachineState = {
  /** The machine in use, else the first kept. */
  kept: KeptMachineState | null;
  /** Every machine kept, in the order they were added; absent while none is. */
  list?: KeptMachineEntry[];
  run: MachineRun | null;
  check?: MachineCheck;
  /**
   * A change to the computers runs (an add of either kind, Connect again, or a removal), one at a
   * time across the app: `by`, the window that pressed it, when it said; `removal`, a removal;
   * `join`, while an add or Connect again waits for a yes there.
   */
  setup?: { by?: string; removal?: true; join?: JoinWait };
};

/** What a press on the computers says while a change to them runs, other than another window's setup. */
export const COMPUTERS_BUSY = "A computer is being added or removed. Try again when that's done.";

/** An Add or a pasted SSH link needs room for a device that might still need removing. */
export function removalLimitWords(result: MachineResult) {
  const { waiting } = result as { waiting?: unknown };
  if (result.state !== "removals-full" || typeof waiting !== "string") return null;
  return {
    title: "Clawtrate can't add a computer right now.",
    line: `It still has to remove devices from connections you cancelled, and it can't save that list on this computer. Connect to ${waiting} again so Clawtrate can finish removing them, then try again.`,
  };
}

/**
 * Tailscale holds the try under way, on the machine called `name` here, for a check the person makes in the
 * browser (`waiting`), or that try ended with the check unanswered (`ended`) until the next try.
 * The window's prompt opens by itself once for each `key`: the wait, for tries by themselves, or
 * the try, for Add and Connect again. Its page stays with the desktop host, which opens it on
 * `machineVerify`.
 */
export type MachineCheck = {
  state: "waiting" | "ended";
  name: string;
  key: number;
  /** The id of the machine kept here that it is for; absent while that machine is first added. */
  id?: string;
  /**
   * The name `ssh` reaches it by, while it is first added or an Add sets it up again: Try again is
   * that Add again. Absent for a try that only connects.
   */
  target?: string;
};

/** The most machines the window is told the details of, the newest kept. */
export const MAX_KEPT_MACHINES = 128;
/** The longest name a machine command takes: `user@host` at its longest. */
export const MAX_SSH_NAME_CHARS = 286;
/** The longest fingerprint of a computer's key. */
export const MAX_KEY_PRINT_CHARS = 64;
/** The most JSON characters of a run's results kept in the state. */
export const MAX_MACHINE_RESULTS_CHARS = 2048;
