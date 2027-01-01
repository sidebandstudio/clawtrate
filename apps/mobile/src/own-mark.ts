// Settings › a computer › Mark this iPhone as yours (#4146): this iPhone marked as the owner's own
// on the computer its bots live on, with a code the engine there gives this iPhone alone. The row
// reads `device.owner.get` on each connection, at each end the engine tells and when no code came;
// the sheet shows the code and where it is typed, then how its request ended. The code is held in
// the sheet's state while it is open, and nowhere else: no log, no notification, nothing kept. The
// words are the Mac's (`packages/ui/src/setup/own-mark-words.ts`), and so is the line for Terminal
// (`packages/machines/src/mark.ts`), built here from the engine's program path alone.

import {
  createStore,
  isDeviceName,
  isMarkCode,
  noDeviceMarkWords,
  type OwnMark,
  type OwnMarkEnd,
  type Store,
} from "@clawtrate/core";
import {
  EngineRefusal,
  NOT_CONNECTED,
  NotAvailable,
  OutcomeUnknownError,
  type EngineClient,
} from "@clawtrate/engine-client";
import { markLine } from "../../../packages/machines/src/mark.ts";
import { clockTime } from "../../../packages/ui/src/format.ts";
import { OWN_MARK_WORDS as W } from "../../../packages/ui/src/setup/own-mark-words.ts";
import { PAIRED_WORDS } from "../../../packages/ui/src/setup/paired-device-words.ts";
import { sharedMachineInside } from "./machine-name.ts";
import { phoneMachine } from "./presentation/gateway-state.ts";
import type { Runtime } from "./runtime.ts";

/** This iPhone, as a sentence names it. */
const HERE = "this iPhone";

/** How long the engine keeps a code. */
const CODE_LASTS_MS = 5 * 60_000;

/** What of the engine's client a mark needs. */
export type MarkEngine = Pick<EngineClient, "call" | "store" | "onMarkEnded" | "onDeviceMarked">;

/** A code made to mark this iPhone, and where it is typed. `line`: the command for Terminal there. */
export type MarkCode = {
  code: string;
  expiresAt: number;
  by: "terminal" | "app";
  /** Beside `terminal`: the owner's app is open there, and takes the code too. */
  app: boolean;
  /** What this iPhone is called there, once that engine says it. */
  name: string | undefined;
  line: string | null;
};

export type OwnMarkState = {
  /** As the engine said on this connection; `none` before it said, and while not connected. */
  mark: OwnMark;
  pending: "code" | "drop" | null;
  /** The last press, when it wasn't done: no code came, Not mine was refused, or not answered. */
  failed: "code" | "refused" | "unknown" | null;
  /** The sheet: the code until its request ended, then only how. */
  sheet: { code: MarkCode } | { end: OwnMarkEnd } | null;
  connected: boolean;
};

export type OwnMarkModel = {
  store: Pick<Store<OwnMarkState>, "get" | "subscribe">;
  makeCode(): Promise<void>;
  drop(): Promise<void>;
  /** The sheet closes, and its code with it. */
  close(): void;
  stop(): void;
};

const NONE: OwnMark = { kind: "none", unread: true };

/** What `device.owner.get` said. An engine from before it refuses it: nothing is offered. */
function markOf(value: unknown): OwnMark {
  const { mine, terminal, app } = fieldsOf(value);
  if (mine === true) return { kind: "mine" };
  if (mine !== false) return NONE;
  if (terminal === "yes") return { kind: "offered", by: "terminal" };
  if (app === true) return { kind: "offered", by: "app" };
  return terminal === "unconfirmable" || terminal === "not-administrator"
    ? { kind: terminal }
    : { kind: "none" };
}

/** Whether this device's row in Settings can show the code it is marked with. */
export const markOffered = (engine: Pick<MarkEngine, "call">): Promise<boolean> =>
  engine.call("device.owner.get", {}).then(
    (value) => markOf(value).kind === "offered",
    () => false,
  );

const fieldsOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** What `device.owner.ask` answered, as it is now: null with no code, or nowhere to type it. */
function codeOf(value: unknown, now: number): MarkCode | null {
  const { code, expiresAt, terminal, app, name, program } = fieldsOf(value);
  const by = terminal === "yes" ? "terminal" : app === true ? "app" : null;
  if (!isMarkCode(code) || by === null) return null;
  return {
    code,
    // That computer's clock may be set differently: a time past what a code lasts isn't said.
    expiresAt:
      typeof expiresAt === "number" && expiresAt > now && expiresAt <= now + CODE_LASTS_MS
        ? expiresAt
        : now + CODE_LASTS_MS,
    by,
    app: by === "terminal" && app === true,
    name: typeof name === "string" && isDeviceName(name) ? name : undefined,
    line: by === "terminal" ? markLine(program, null) : null,
  };
}

/** Refused, or never sent: nothing changed. Anything else may have. */
const refused = (error: unknown) =>
  error instanceof EngineRefusal ||
  error instanceof NotAvailable ||
  (error instanceof Error &&
    !(error instanceof OutcomeUnknownError) &&
    error.message === NOT_CONNECTED);

/** `say`: read aloud, as Not mine's yes is. */
export function ownMark(engine: MarkEngine, say: (text: string) => void): OwnMarkModel {
  /** The connection in use, by its engine, target and hello; null while there is none. */
  const connection = () => {
    const { status, gatewayId, target, hello } = engine.store.get().connection;
    return status === "connected" && gatewayId !== null ? `${gatewayId} ${target} ${hello}` : null;
  };
  let on = connection();
  let noDeviceMark = engine.store.get().connection.noDeviceMark;
  const store = createStore<OwnMarkState>({
    mark: NONE,
    pending: null,
    failed: null,
    sheet: null,
    connected: on !== null,
  });
  const set = (change: Partial<OwnMarkState>) => store.set({ ...store.get(), ...change });
  let asked = 0;

  /** `keep`: the row stays when nothing is offered any more, to say why no code came. */
  const read = async (keep = false): Promise<OwnMark> => {
    const was = on;
    const count = ++asked;
    if (was === null) return NONE;
    const mark = await engine.call("device.owner.get", {}).then(markOf, () => NONE);
    if (was !== on || count !== asked) return mark;
    if (!keep || mark.kind !== "none") set({ mark });
    // Marked while nothing could be heard of it: an open sheet says so all the same.
    if (mark.kind === "mine" && store.get().sheet !== null) set({ sheet: { end: "marked" } });
    return mark;
  };

  // Another connection: what was read or pressed on the last one is over. A sheet stays, to say
  // that its code went with it.
  const unwatch = engine.store.subscribe(() => {
    const next = connection();
    const missing = engine.store.get().connection.noDeviceMark;
    const changed = missing !== noDeviceMark;
    noDeviceMark = missing;
    if (next === on) {
      // The owner's app can close and reopen without ending a code on this connection.
      if (changed && on !== null) {
        if (missing) {
          asked++;
          set({ mark: { kind: "none" } });
        } else void read();
      }
      return;
    }
    on = next;
    const { sheet } = store.get();
    store.set({
      mark: NONE,
      pending: null,
      failed: null,
      sheet: sheet !== null && "code" in sheet ? { end: "lost" } : sheet,
      connected: on !== null,
    });
    if (on !== null) void read();
  });
  const unheard = engine.onMarkEnded((end) => {
    const { sheet, pending } = store.get();
    // A new code being asked for ends the last: its answer says what the sheet shows.
    if (sheet !== null && "code" in sheet && pending !== "code") set({ sheet: { end } });
    void read();
  });
  if (on !== null) void read();

  return {
    store,
    async makeCode() {
      const was = on;
      if (was === null || store.get().pending !== null) return;
      set({ pending: "code", failed: null });
      const made = await engine.call("device.owner.ask", {}).then(
        (value) => codeOf(value, Date.now()),
        () => null,
      );
      if (was !== on) return;
      if (made !== null) return set({ pending: null, sheet: { code: made } });
      // Refused once it is marked, too: then the row, or the sheet, says that instead.
      const mark = await read(true);
      if (was === on) set({ pending: null, failed: mark.kind === "mine" ? null : "code" });
    },
    async drop() {
      const was = on;
      if (was === null || store.get().pending !== null) return;
      set({ pending: "drop", failed: null });
      let failed: OwnMarkState["failed"] = null;
      try {
        await engine.call("device.owner.drop", {});
        say(PAIRED_WORDS.unmarked(W.mine(HERE)));
      } catch (error) {
        failed = refused(error) ? "refused" : "unknown";
      }
      if (was !== on) return;
      set({ failed });
      await read();
      if (was === on) set({ pending: null });
    },
    close: () => set({ sheet: null }),
    stop() {
      unwatch();
      unheard();
    },
  };
}

/** A button: its words, what VoiceOver reads it as, and what it does. */
export type MarkButton = {
  label: string;
  spoken: string;
  busy: boolean;
  press: "makeCode" | "drop" | "close";
};

export type OwnMarkView = {
  /** The row on the computer's page; null where nothing is offered. */
  row: { title: string; line: string; button: MarkButton | null; failed: string | null } | null;
  sheet:
    | {
        kind: "code";
        title: string;
        where: string;
        halves: string;
        /** Read aloud one letter at a time. */
        letters: string;
        until: string;
        /** Where the command runs, or why there is none; with the command, when there is one. */
        run: string | null;
        line: string | null;
        /** Under the command, where the owner's app there takes the code too. */
        orInApp: string | null;
      }
    | {
        kind: "end";
        title: string;
        end: OwnMarkEnd;
        text: string;
        failed: string | null;
        button: MarkButton | null;
      }
    | null;
};

const button = (label: string, press: MarkButton["press"], busy = false): MarkButton => ({
  label,
  spoken: label,
  busy,
  press,
});

/** Everything the row and the sheet say. `there`: the computer, as a sentence names it. */
export function ownMarkView(state: OwnMarkState, there: string, noDeviceMark = false): OwnMarkView {
  const { mark, pending, failed, sheet, connected } = state;
  const failure =
    failed === "code"
      ? W.codeFailed(there)
      : failed === "refused"
        ? PAIRED_WORDS.refused("other", W.mine(HERE), "unmark", there)
        : failed === "unknown"
          ? PAIRED_WORDS.unknown(HERE, "unmark")
          : null;
  const mine = mark.kind === "mine";
  const row =
    !connected || (mark.kind === "none" && (!noDeviceMark || mark.unread))
      ? null
      : {
          title: mine ? W.mine(HERE) : W.title(HERE),
          line: mine
            ? W.yours
            : mark.kind === "unconfirmable"
              ? W.unconfirmable(there)
              : mark.kind === "not-administrator"
                ? W.notAdministrator(there)
                : mark.kind === "none"
                  ? noDeviceMarkWords(there)
                  : W.line(HERE, there),
          button: mine
            ? button(pending === "drop" ? W.unmarking : W.unmark, "drop", pending !== null)
            : mark.kind === "offered"
              ? pending === "code"
                ? button(W.making, "makeCode", true)
                : { ...button(W.makeCode, "makeCode", pending !== null), spoken: W.title(HERE) }
              : null,
          failed: sheet === null ? failure : null,
        };
  if (sheet === null) return { row, sheet: null };
  if ("code" in sheet) {
    const { code, expiresAt, by, app, name, line } = sheet.code;
    return {
      row,
      sheet: {
        kind: "code",
        title: W.title(HERE),
        where: by === "app" ? W.inApp(HERE, there, name) : W.inTerminal(there),
        halves: `${code.slice(0, 4)} ${code.slice(4)}`,
        letters: [...code].join(", "),
        until: W.goodUntil(clockTime(expiresAt)),
        run: by === "app" ? null : line === null ? W.noCommand(there) : W.runThere(there),
        line,
        orInApp: app ? W.orInApp(HERE, there, name) : null,
      },
    };
  }
  const { end } = sheet;
  return {
    row,
    sheet: {
      kind: "end",
      title: W.title(HERE),
      end,
      text: end === "marked" ? W.marked(HERE, there) : W.ended(end, HERE, there),
      failed: failure,
      // A new code needs the connection back, and an iPhone that can still be marked.
      button:
        end === "marked"
          ? button(W.done, "close")
          : end === "gone" || !connected
            ? null
            : button(pending === "code" ? W.making : W.newCode, "makeCode", pending === "code"),
    },
  };
}

/** Each device said, by its engine and id: one told again on a later connection is said no more. */
const told = new Set<string>();

/**
 * Says each other device marked as the owner's own once a launch, as each computer's engine tells
 * this iPhone; returns what stops listening.
 */
export function sayMarks(
  machines: readonly Pick<
    Runtime,
    "ownMark" | "client" | "redact" | "engineSession" | "machines"
  >[],
  say: (text: string) => void,
): () => void {
  const stops = machines.map((machine) =>
    machine.ownMark?.onDeviceMarked(({ deviceId, name, app, missed }) => {
      const { connection } = machine.client.state;
      const key = `${connection.gatewayId} ${deviceId}`;
      if (missed && told.has(key)) return;
      told.add(key);
      const computer =
        sharedMachineInside(machine) ??
        machine.redact(phoneMachine(connection, machine.engineSession));
      say(W.otherMarked(name, computer, app));
    }),
  );
  return () => {
    for (const stop of stops) stop?.();
  };
}
