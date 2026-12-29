// A made-up transport: it answers from a table and records every call. Nothing here reaches a
// machine; a method the table has no answer for fails the test.
import type {
  Answer,
  Forward,
  ForwardFailed,
  SettingsFile,
  ShownText,
  StopSignal,
  Transport,
} from "../src/transport.ts";

export interface Call {
  readonly method: keyof Transport;
  readonly args: readonly unknown[];
}

export interface Table {
  settings?: readonly SettingsFile[];
  peers?: string | null;
  resolve?: Partial<Answer>;
  known?: Partial<Answer> | ((asked: number) => Partial<Answer>);
  /** The key the computer shows, as `newKey` gives it; null for none in time. */
  newKey?: ShownText | null;
  /** Whether `keepKey` could write its line. */
  keepKey?: boolean;
  /** Answers to `run`, by command. */
  run?: Readonly<Record<string, Partial<Answer>>>;
  /** What `triedKeys` gives, as on a Mac and on Windows; without it the transport has none. */
  triedKeys?: Partial<Answer>;
  /** What `forward` gives: held at a made-up socket (or the path given), as streams, or failed. */
  forward?: "held" | "streams" | "failed" | { socketPath: string };
}

export function answer(partial: Partial<Answer> = {}): Answer {
  return { code: 0, stdout: "", stderr: "", timedOut: false, cut: false, ...partial };
}

/** The socket a held forward is at. */
export const LOCAL_SOCKET = "/made-up/app-forwards/x7f3/engine.sock";

/**
 * Settles the `ended` of the last forward the fake held: it never settles unless a test says so.
 * Before any forward, it does nothing.
 */
export interface Ending {
  end(answer?: Partial<Answer>): void;
  fail(error: unknown): void;
}

export function fakeTransport(
  table: Table,
): Transport & { calls: Call[]; closed: { count: number }; ending: Ending } {
  const calls: Call[] = [];
  let looks = 0;
  const closed = { count: 0 };
  let settle: Ending = { end: () => {}, fail: () => {} };
  const ending: Ending = {
    end: (partial) => settle.end(partial),
    fail: (error) => settle.fail(error),
  };
  const record = (method: keyof Transport, args: readonly unknown[]) => {
    calls.push({ method, args });
  };
  const missing = (what: string): never => {
    throw new Error(`the test's transport has no answer for ${what}`);
  };
  return {
    calls,
    closed,
    ending,
    async run(name, command, options) {
      record("run", [name, command, options]);
      const found = table.run?.[command];
      return found === undefined ? missing(`run ${command}`) : answer(found);
    },
    ...(table.triedKeys && {
      async triedKeys(...args: readonly unknown[]) {
        record("triedKeys", args);
        return answer(table.triedKeys);
      },
    }),
    async resolve(name, options) {
      record("resolve", [name, options]);
      return table.resolve === undefined ? missing("resolve") : answer(table.resolve);
    },
    async known(hostName, port, files, options) {
      record("known", [hostName, port, files, options]);
      const { known } = table;
      if (known === undefined) return missing("known");
      return answer(typeof known === "function" ? known(looks++) : known);
    },
    async newKey(name, host, options) {
      record("newKey", [name, host, options]);
      return table.newKey === undefined ? missing("newKey") : table.newKey;
    },
    async keepKey(file, line) {
      record("keepKey", [file, line]);
      return table.keepKey ?? missing("keepKey");
    },
    async forward(name, remotePort, options): Promise<Forward | ForwardFailed> {
      record("forward", [name, remotePort, options]);
      if (table.forward === undefined) return missing("forward");
      if (table.forward === "failed")
        return { state: "forward-failed", answer: answer({ code: 255 }) };
      const ended = new Promise<Answer>((resolve, reject) => {
        settle = { end: (partial) => resolve(answer(partial)), fail: reject };
      });
      const held = {
        state: "forwarded",
        ended,
        close: async () => {
          closed.count += 1;
        },
      } as const;
      if (table.forward === "streams") return { ...held, socketPath: null, dial: () => ({}) };
      const { socketPath } =
        table.forward === "held" ? { socketPath: LOCAL_SOCKET } : table.forward;
      return { ...held, socketPath };
    },
    async settingsText(options) {
      record("settingsText", [options]);
      return table.settings === undefined ? missing("settingsText") : table.settings;
    },
    async peersText(options) {
      record("peersText", [options]);
      return table.peers === undefined ? missing("peersText") : table.peers;
    },
  };
}

/** A signal that has already aborted, with `reason` as its reason. */
export function stopped(reason: unknown = new Error("aborted")): StopSignal {
  const stop = new AbortController();
  stop.abort(reason);
  return stop.signal;
}

/** The script's answer: one `key=length:value` a line. */
export function lines(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${value.length}:${value}\n`)
    .join("");
}

/** Settings texts as the transport hands them, each under a made-up path. */
export function settingsFiles(...texts: string[]): SettingsFile[] {
  return texts.map((text, at) => ({ path: `/made-up/ssh/config-${at}`, text }));
}
