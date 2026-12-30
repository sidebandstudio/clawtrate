// The helper protocol stays in the main process: the packaged Mac app's own helper, or the
// stand-in for the packaged window check. No paths, commands or audio come from the page.
import type { SpeechEvent } from "@clawtrate/core";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

export type Helper = {
  stdin: Writable;
  stdout: Readable;
  once(event: "error" | "close", listener: (code: number | null) => void): unknown;
  kill(): unknown;
};
/** `language`: the one to check or listen for, instead of the Mac's own. */
export type StartHelper = (
  mode: "--probe" | "--listen" | "--record" | "--languages",
  language?: string,
) => Helper;
/** Every mode of the Mac's speech helper: Dictate's, and a call's listening and voice. */
export type StartSpeech = (
  mode:
    | "--probe"
    | "--listen"
    | "--record"
    | "--call-probe"
    | "--call-listen"
    | "--voice"
    | "--voices"
    | "--speak"
    | "--languages",
  language?: string,
) => Helper;

/** `start` for the chosen language, or for the Mac's own when none is. */
export const inLanguage =
  <M>(start: (mode: M, language?: string) => Helper, chosen: string | null) =>
  (mode: M) =>
    chosen === null ? start(mode) : start(mode, chosen);

/**
 * How long a check may take. The first after an install or an update also has macOS load the Speech
 * framework and look at the helper's file. Discard works meanwhile.
 */
const CHECK_MS = 10_000;
// The helper gets no more time to listen or recognize. Once stopped, its pipe may still
// hold a complete answer. Bound the drain by its own LAST_LINE_SECONDS (speech-session.m).
const LAST_LINE_MS = 500;
const MAX_WORDS = 32_000;
// A UTF-16 code unit may need six bytes as a JSON escape. Limit even an unfinished line.
const MAX_LINE = MAX_WORDS * 6 + 64;
export const NO_MICROPHONE = "There’s no microphone.";
export const problem = (): SpeechEvent => ({
  kind: "failed",
  message: "Speech recognition ran into a problem.",
});

function answer(value: unknown) {
  return (
    value === "not-determined" ||
    value === "authorized" ||
    value === "denied" ||
    value === "restricted"
  );
}

/**
 * Why this Mac can't dictate, from the one line `--probe` prints, or null when it can. A refusal
 * is no reason: the composer's line after the press makes it actionable. `chosen`: the language is
 * the person's choice, so the reason leads to it. `records`: nothing is recognized here, so only a
 * microphone is needed.
 */
function unavailable(data: Buffer, chosen: boolean, records: boolean): SpeechEvent | null {
  try {
    const line = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (line.indexOf("\n") !== line.length - 1) return problem();
    const { locale, onDevice, input, microphone, speech, ...extra } = JSON.parse(line);
    if (
      typeof locale !== "string" ||
      !locale.trim() ||
      locale.length > 64 ||
      typeof onDevice !== "boolean" ||
      typeof input !== "boolean" ||
      !answer(microphone) ||
      !answer(speech) ||
      Object.keys(extra).length
    )
      return problem();
    if (!onDevice && !records) {
      // The helper's own sentence for a language with no recognizer on this Mac.
      const names = new Intl.DisplayNames(["en"], {
        type: "language",
        languageDisplay: "standard",
      });
      const name = names.of(locale.replaceAll("_", "-"));
      if (!name) return problem();
      return {
        kind: "failed",
        message: `This Mac can’t recognize ${name}.${chosen ? " Choose another language." : ""}`,
        ...(chosen ? { language: true } : {}),
      };
    }
    return input ? null : { kind: "failed", message: NO_MICROPHONE };
  } catch {
    return problem();
  }
}

/** The helper's file in the Mac app's Helpers folder (`packaging/speech.ts`). */
export const SPEECH_HELPER = "ClawtrateSpeech";

/** The app's own helper, beside its `resources`, in a packaged Mac app on a person's launch only. */
export function macSpeech(real: boolean, resources: string): StartSpeech | undefined {
  if (!real) return undefined;
  const file = join(resources, "..", "Helpers", SPEECH_HELPER);
  if (!existsSync(file)) return undefined;
  // What the helper writes on standard error goes nowhere: no log keeps anything it heard.
  return (mode, language) =>
    spawn(file, language === undefined ? [mode] : [mode, language], {
      stdio: ["pipe", "pipe", "ignore"],
    });
}

/** The kept switch: on only while its file holds exactly "on", so a write cut short reads off. */
export function readDictateSwitch(file: string): boolean {
  try {
    return readFileSync(file, "utf8") === "on";
  } catch {
    return false;
  }
}

/** Keep the switch on or off; false when it couldn't be kept, and the file is as it was. */
export const writeDictateSwitch = (file: string, on: boolean): boolean =>
  keep(file, on ? "on" : null);

/** Keep `text` in `file`, or nothing; false when it couldn't be kept, and the file is as it was. */
export function keep(file: string, text: string | Uint8Array | null): boolean {
  const next = `${file}.new`;
  try {
    // Also what a crash part-way through writing it left behind.
    if (text === null) for (const each of [file, next]) rmSync(each, { force: true });
    else {
      writeFileSync(next, text, { mode: 0o600 });
      renameSync(next, file);
    }
    return true;
  } catch {
    try {
      rmSync(next, { force: true });
    } catch {
      // Whatever is left there is never read.
    }
    return false;
  }
}

/**
 * The person's switch for Dictate, read once and kept here. On counts only once it is kept; Off
 * always counts now, even when the file stays as it was and the next launch reads On again.
 */
export function dictateSwitch(file: string) {
  let on = readDictateSwitch(file);
  return {
    on: () => on,
    set(next: boolean) {
      if (writeDictateSwitch(file, next) || !next) on = next;
    },
  };
}

/** Hand over each whole line a helper prints, read as JSON, for as long as `take` says to go on. */
export function eachLine(take: (value: unknown) => boolean, fail: () => void) {
  const pending = Buffer.allocUnsafe(MAX_LINE);
  let used = 0;
  return (chunk: Buffer) => {
    try {
      for (let offset = 0, open = true; open && offset < chunk.length;) {
        const newline = chunk.indexOf(10, offset);
        const piece = chunk.subarray(offset, newline < 0 ? chunk.length : newline);
        if (used + piece.length > MAX_LINE) return fail();
        used += piece.copy(pending, used);
        if (newline < 0) return;
        const line = pending.subarray(0, used);
        used = 0;
        offset = newline + 1;
        open = take(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)));
      }
    } catch {
      fail();
    }
  };
}

/** Reject unknown fields, impossible transitions, bad levels and broken or excessive text. */
export function parse(value: unknown, ready: boolean, finishing: boolean): SpeechEvent | null {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1
  )
    return null;
  const { failed, refused, words, final, level } = value as Record<string, unknown>;
  if (
    typeof failed === "string" &&
    failed.length <= 256 &&
    failed.trim() &&
    failed.isWellFormed() &&
    !/[\r\n]/.test(failed)
  )
    return { kind: "failed", message: failed };
  if (!ready) {
    if (refused === "speech" || refused === "microphone") return { kind: "refused", what: refused };
    return "ready" in value && value.ready === true ? { kind: "ready" } : null;
  }
  if (typeof level === "number" && level >= 0 && level <= 1) return { kind: "level", level };
  const text = finishing && final !== undefined ? final : words;
  if (
    typeof text !== "string" ||
    text.length > MAX_WORDS ||
    !text.isWellFormed() ||
    text.includes("\0")
  )
    return null;
  return { kind: "words", text, final: final !== undefined };
}

/** All a helper prints until it ends by itself, at most `max` bytes. Rejects at any other end. */
export function printed(start: () => Helper, max: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = start();
    let data = Buffer.alloc(0);
    let over = false;
    const end = () => {
      over = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", fail);
    };
    const fail = () => {
      if (over) return;
      end();
      child.kill();
      reject(new Error("The speech helper didn’t answer."));
    };
    const timer = setTimeout(fail, CHECK_MS);
    signal?.addEventListener("abort", fail, { once: true });
    child.once("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.stdout.on("data", (chunk: Buffer) => {
      if (data.length + chunk.length > max) return fail();
      data = Buffer.concat([data, chunk]);
    });
    child.once("close", (code) => {
      if (over) return;
      if (code !== 0) return fail();
      end();
      resolve(data.toString("utf8"));
    });
  });
}

/** What the system has answered so far: a press may still have it ask. */
export type Granted = { microphone: string; speech: string };

/**
 * The check before a listening, which asks the system for nothing. `done` gets why this Mac can't
 * listen, or null, and what the system has answered. `chosen`: it is for a language the person
 * chose. `records`: it is for a recording. The function it returns ends the check.
 */
export function check(
  start: () => Helper,
  done: (why: SpeechEvent | null, granted?: Granted) => void,
  chosen = false,
  records = false,
): () => void {
  let child: Helper | undefined;
  let over = false;
  let line = Buffer.alloc(0);
  const end = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    child?.stdin.end();
    child?.kill();
  };
  const fail = (why = problem()) => {
    if (over) return;
    end();
    done(why);
  };
  const lost = () => fail();
  const timer = setTimeout(lost, CHECK_MS);
  try {
    child = start();
    child.once("error", lost);
    child.stdin.on("error", lost);
    child.stdout.on("error", lost);
    child.stdout.on("data", (chunk: Buffer) => {
      if (over) return;
      if (line.length + chunk.length > 4096) return fail();
      line = Buffer.concat([line, chunk]);
    });
    child.once("close", (code) => {
      if (over) return;
      const why = code === 0 ? unavailable(line, chosen, records) : problem();
      if (why) return fail(why);
      over = true;
      clearTimeout(timer);
      done(null, JSON.parse(line.toString()) as Granted);
    });
    child.stdin.end();
  } catch {
    fail();
  }
  return end;
}

type ListeningReport = SpeechEvent | { kind: "hidden" };
/** Only the preload sees this question. The bar hears "limit" once the window answers. */
export type Report = ListeningReport | { kind: "at-limit" };
/** `keep` ends it as the person leaves: a recording is held for them, and nothing is sent. */
export type Dictate = {
  finish(): void;
  cancel(): void;
  keep(): void;
  /** A recording interrupted by a window that stopped responding reports what it kept. */
  hide(reason?: string): void;
  received(): void;
  /** The window answered this recording's limit, separately from Ready and the levels. */
  atLimit?(): void;
};

/**
 * One press. First a short check that asks the system for nothing, so a Mac that can't recognize
 * speech on the device is never asked for access; then the listening. Only one live update may be
 * in flight to a slow page. Keep just the newest words and level behind it. An end never waits for
 * a receipt, and carries any pending words first. `chosen`: the language, or null for the Mac's own.
 */
export function listen(
  start: StartHelper,
  send: (event: ListeningReport) => void,
  chosen: string | null = null,
): Dictate {
  const run = inLanguage(start, chosen);
  let child: Helper | undefined;
  let ready = false;
  let closed = false;
  let stopCheck: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting = false;
  let words: Extract<SpeechEvent, { kind: "words" }> | undefined;
  let level: Extract<SpeechEvent, { kind: "level" }> | undefined;
  let heard = false;
  const stopHelper = () => {
    const running = child;
    child = undefined;
    running?.stdin.end();
    running?.kill();
  };
  const end = (last?: ListeningReport) => {
    if (closed) return;
    closed = true;
    stopCheck?.();
    clearTimeout(timer);
    stopHelper();
    if (!last) return;
    if (words && last.kind !== "words") send(words);
    send(last);
  };
  const fail = () => end(problem());
  const flush = () => {
    if (closed || waiting) return;
    const next = words ?? level;
    if (!next) return;
    if (words) words = undefined;
    else level = undefined;
    waiting = true;
    send(next);
  };
  const take = (event: SpeechEvent | null) => {
    if (!event) return fail();
    switch (event.kind) {
      case "ready":
        ready = true;
        waiting = true;
        return send(event);
      case "words":
        if (event.final) return heard && !event.text.trim() ? fail() : end(event);
        if (!event.text.trim()) return fail();
        heard = true;
        words = event;
        break;
      case "level":
        if (timer) return;
        level = event;
        break;
      default:
        return end(event);
    }
    flush();
  };
  const data = eachLine((value) => {
    if (!closed) take(parse(value, ready, !!timer));
    return !closed;
  }, fail);
  const begin = () => {
    try {
      child = run("--listen");
      child.once("error", fail);
      child.once("close", fail);
      child.stdin.on("error", () => {
        if (child) fail();
      });
      child.stdout.on("error", fail);
      child.stdout.once("end", fail);
      child.stdout.on("data", data);
    } catch {
      fail();
    }
  };
  stopCheck = check(
    () => run("--probe"),
    (why) => (why ? end(why) : begin()),
    chosen !== null,
  );
  return {
    received() {
      waiting = false;
      flush();
    },
    finish() {
      if (closed || timer) return;
      if (!ready) return end({ kind: "hidden" });
      timer = setTimeout(() => {
        // Stop at one second even if the helper is stuck. Read through EOF or close:
        // a final line already written can reach us after the timer runs.
        timer = setTimeout(fail, LAST_LINE_MS);
        stopHelper();
      }, 1000);
      try {
        child!.stdin.write("stop\n");
      } catch {
        fail();
      }
    },
    cancel: () => end(),
    keep: () => end(),
    hide: () => end({ kind: "hidden" }),
  };
}
