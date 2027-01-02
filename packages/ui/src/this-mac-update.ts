// This Mac's update from chat: the host's record of it, and its words. The host offers it only
// with chat updates on; without it the title bar keeps today's button and panel.
import {
  proxyLine,
  type ThisMacUpdate,
  type ThisMacUpdateReply,
  type ThisMacUpdates,
  type UpdateComputer,
} from "@clawtrate/core";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { engineWhy } from "./engine-update.ts";
import { refusalLine } from "./update-restart.ts";

type Reading = {
  update: ThisMacUpdate | null;
  /** From a press to the host's reply: the buttons take no second press. */
  pressed: boolean;
};

/** One host session. `revision` orders what the host says; a press only holds the buttons. */
export class ThisMacReading {
  private value: Reading = { update: null, pressed: false };
  private listeners = new Set<() => void>();
  private readonly host: ThisMacUpdates;
  constructor(host: ThisMacUpdates) {
    this.host = host;
  }
  get = () => this.value;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private set(patch: Partial<Reading>) {
    this.value = { ...this.value, ...patch };
    for (const listener of this.listeners) listener();
  }
  private accept = (next: ThisMacUpdate | null) => {
    const current = this.value.update;
    if (!next || (current && next.revision < current.revision)) return;
    this.set({ update: next });
  };
  connect = () => {
    const stop = this.host.subscribe(this.accept);
    this.host.get().then(this.accept, () => {});
    return stop;
  };
  private send(ask: () => Promise<ThisMacUpdateReply | null>) {
    if (this.value.pressed) return;
    this.set({ pressed: true });
    const answered = (reply: ThisMacUpdateReply | null) => {
      this.set({ pressed: false });
      this.accept(reply?.now ?? null);
    };
    ask().then(answered, () => answered(null));
  }
  /** The one button, as drawn for `id`; `now` stops the bots it waits for, after today's question. */
  update = (id: string, now = false) =>
    this.send(() => this.host.update(id, now ? { now } : undefined));
  stop = () => this.send(() => this.host.stop());
  /** How the last one ended was read. */
  openDownloadPage = () => void this.host.openDownloadPage();
  seen = () =>
    void this.host.seen().then(
      (reply) => this.accept(reply?.now ?? null),
      () => {},
    );
}

export function useThisMacUpdate(host: ThisMacUpdates | undefined) {
  const store = useMemo(() => (host ? new ThisMacReading(host) : null), [host]);
  const reading = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.get ?? none,
    store?.get ?? none,
  );
  useEffect(() => store?.connect(), [store]);
  if (!store || !reading) return null;
  const { update, stop, seen, openDownloadPage } = store;
  return { ...reading, press: update, stop, seen, openDownloadPage };
}

const noSubscribe = () => () => {};
const none = () => null;

export type ThisMacState = NonNullable<ReturnType<typeof useThisMacUpdate>>;

/**
 * What the title bar shows: `ready` to update, `working` while it goes, `failed` or `done` for how
 * the last one ended, and null where there is nothing new (today's button stays).
 */
export function thisMacFace(u: ThisMacUpdate): "ready" | "working" | "failed" | "done" | null {
  if (u.step.kind !== "idle") return "working";
  if (u.last?.kind === "failed") return "failed";
  if (u.last?.kind === "done") return "done";
  return u.ready ? "ready" : null;
}

/** Names as a person says them: "Scout", "Scout and Otto", "Scout, Otto and Pip". */
export function nameList(names: readonly string[]): string {
  const once = [...new Set(names)];
  if (once.length < 2) return once[0] ?? "";
  return `${once.slice(0, -1).join(", ")} and ${once.at(-1)}`;
}

/** What goes with this update, in the Mac's row. */
export function partsOf(u: ThisMacUpdate): string {
  const ready = u.ready;
  if (!ready) return "";
  if (!ready.app) return "Engine";
  // The engine inside the app is part of it. A separate one comes along only when it has an update.
  return ready.engine || u.running.engine === null ? "App and engine" : "App";
}

/** The bots at work that wait for the person's answer, so they don't end by themselves. */
function askingLine(working: ThisMacUpdate["working"]): string | null {
  const asking = [...new Set(working.filter(({ asks }) => asks).map(({ bot }) => bot))];
  if (!asking.length) return null;
  return `${nameList(asking)} ${asking.length > 1 ? "are" : "is"} waiting for your answer.`;
}

/** Who the restart waits for, and who waits for the person. */
function waitLine(working: ThisMacUpdate["working"]): string | null {
  if (!working.length) return null;
  const bots = new Set(working.map(({ bot }) => bot));
  const line = `Clawtrate restarts once ${nameList([...bots])} ${bots.size > 1 ? "finish" : "finishes"}.`;
  const asking = askingLine(working);
  return asking ? `${line} ${asking}` : line;
}

const mb = (bytes: number, round: (n: number) => number) => `${round(bytes / 1_048_576)} MB`;

/** The heading and one grey line, by what the host says now. */
export function thisMacWords(u: ThisMacUpdate): { title: string; line: string | null } {
  const { step, ready, last } = u;
  switch (step.kind) {
    case "checking":
      return { title: "Looking for the update…", line: null };
    case "downloading":
      return {
        title: "Downloading the update…",
        line:
          step.expected > 0
            ? `${mb(step.received, Math.floor)} of ${mb(step.expected, Math.ceil)}`
            : null,
      };
    case "waiting":
      if (step.for === "bots") {
        const names = nameList(u.working.map(({ bot }) => bot));
        const asking = askingLine(u.working);
        return {
          title: names ? `Waiting for ${names}` : "Waiting for your bots",
          line: `Clawtrate restarts as soon as ${u.working.length === 1 ? "it's" : "they're"} done.${asking ? ` ${asking}` : ""}`,
        };
      }
      if (step.for === "engine-bots")
        return {
          title: "Waiting for the engine's bots",
          line: "The engine updates as soon as they finish.",
        };
      return {
        title: "Waiting for something to finish",
        line: "A message on its way, a call or a sign-in. Clawtrate restarts once it's done.",
      };
    case "engine":
      return {
        title: step.restarting ? "Restarting the engine…" : "Updating the engine…",
        line: step.long ? "This is taking longer than usual." : null,
      };
    case "asking":
      return { title: "Restart to update?", line: "Answer the question to go on." };
    case "restarting":
      return {
        title: "Restarting Clawtrate…",
        line: "This chat and your draft will be here when it opens.",
      };
    case "next-quit":
      return {
        title: "Ready when Clawtrate quits",
        line: `macOS installs Clawtrate ${step.version} the next time you quit.`,
      };
    case "confirming":
      return {
        title: "Checking the update…",
        line: `Clawtrate ${step.version} is open. Waiting for its engine to answer.`,
      };
    case "idle":
      break;
  }
  if (last?.kind === "failed") return { title: "Couldn't update", line: failedLine(u, last) };
  if (last?.kind === "done")
    return {
      title: `Updated to ${last.version}`,
      line: last.engineLeft ? "The engine is still on its old version." : null,
    };
  if (ready?.blocked)
    return { title: "An update is ready", line: refusalLine(ready.blocked) || null };
  return {
    title: "An update is ready",
    line: waitLine(u.working) ?? "Clawtrate restarts, then opens this chat again with your draft.",
  };
}

type Failed = Extract<NonNullable<ThisMacUpdate["last"]>, { kind: "failed" }>;

const ONLINE = " Check your internet connection.";
const OFFLINE: Record<string, string> = { unreachable: ONLINE, "timed-out": ONLINE };
const DOWNLOAD: Record<string, string> = {
  "hash-mismatch": "The downloaded file doesn't match the update source.",
  "size-mismatch": "The downloaded file doesn't match the update source.",
  "write-failed": "Couldn't save the update on this Mac.",
};

/** What happened, then what is as before. */
function failedLine(u: ThisMacUpdate, last: Failed): string {
  const { at, reason, engineUpdated, byHand, missing, room } = last;
  // Too little room says so by itself, whether the app or its engine needs it.
  const short = reason === "no-room" || reason === "disk-full";
  const why = short || at === "engine" ? engineWhy(reason, missing, room) : null;
  const what = byHand
    ? "The update didn't go in after two restarts."
    : short && why
      ? why
      : reason === "interrupted"
        ? "Clawtrate closed before the update finished."
        : reason === "old-version"
          ? "Clawtrate opened again on the old version."
          : reason === "no-answer"
            ? "The new version is open, but its engine doesn't answer."
            : reason === "rolled-back"
              ? "The engine went back to its old version."
              : reason === "unconfirmed"
                ? "macOS didn't say whether it installed the update. Quit Clawtrate to finish."
                : at === "check"
                  ? `Couldn't find the update.${OFFLINE[reason] ?? proxyLine(reason, "Mac", false)}`
                  : at === "download"
                    ? (DOWNLOAD[reason] ??
                      `Couldn't download the update.${OFFLINE[reason] ?? proxyLine(reason, "Mac", false)}`)
                    : at === "engine"
                      ? `The engine couldn't be updated.${why ? ` ${why}` : ""}`
                      : refusalLine(reason as Parameters<typeof refusalLine>[0]).replace(
                          "This update can't be installed from here.",
                          "The app couldn't be updated.",
                        ) || "The app couldn't be updated.";
  const app = u.running.app;
  // The version whose engine doesn't answer is the new one.
  const kept =
    !app || reason === "no-answer"
      ? ""
      : ` Clawtrate ${app} still works as before.` +
        (engineUpdated ? ` The engine already runs ${engineUpdated}.` : "");
  return what + kept;
}

/** Another computer with an update of its own: one line, and today's way to it. */
export function otherComputersLine(computers: readonly UpdateComputer[] | null): string | null {
  const others = (computers ?? []).filter(
    (computer) => !computer.thisMac && computer.reason === null && computer.offered,
  );
  if (!others.length) return null;
  if (others.length === 1) return `${others[0]!.name} has an update too.`;
  return `${others.length} other computers have updates too.`;
}
