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
export type StartHelper = (mode: "--probe" | "--listen") => Helper;

/**
 * How long a check may take. The first after an install or an update also has macOS load the Speech
 * framework and look at the helper's file. Discard works meanwhile.
 */
const CHECK_MS = 10_000;
const MAX_WORDS = 32_000;
// A UTF-16 code unit may need six bytes as a JSON escape. Limit even an unfinished line.
const MAX_LINE = MAX_WORDS * 6 + 64;
const problem = (): SpeechEvent => ({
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
 * is no reason: the composer's line after the press makes it actionable.
 */
function unavailable(data: Buffer): SpeechEvent | null {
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
    if (!onDevice) {
      // The helper's own sentence for a language with no recognizer on this Mac.
      const names = new Intl.DisplayNames(["en"], {
        type: "language",
        languageDisplay: "standard",
      });
      const name = names.of(locale.replaceAll("_", "-"));
      return name ? { kind: "failed", message: `This Mac can’t recognize ${name}.` } : problem();
    }
    return input ? null : { kind: "failed", message: "There’s no microphone." };
  } catch {
    return problem();
  }
}

/** The helper's file in the Mac app's Helpers folder (`packaging/speech.ts`). */
export const SPEECH_HELPER = "ClawtrateSpeech";

/** The app's own helper, beside its `resources`, in a packaged Mac app on a person's launch only. */
export function macSpeech(real: boolean, resources: string): StartHelper | undefined {
  if (!real) return undefined;
  const file = join(resources, "..", "Helpers", SPEECH_HELPER);
  if (!existsSync(file)) return undefined;
  // What the helper writes on standard error goes nowhere: no log keeps anything it heard.
  return (mode) => spawn(file, [mode], { stdio: ["pipe", "pipe", "ignore"] });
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
export function writeDictateSwitch(file: string, on: boolean): boolean {
  const next = `${file}.new`;
  try {
    if (!on) rmSync(file, { force: true });
    else {
      writeFileSync(next, "on", { mode: 0o600 });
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

/** Reject unknown fields, impossible transitions, bad levels and broken or excessive text. */
function parse(line: Buffer, ready: boolean, finishing: boolean): SpeechEvent | null {
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line));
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

export type Report = SpeechEvent | { kind: "hidden" };
export type Dictate = { finish(): void; cancel(): void; hide(): void; received(): void };

/**
 * One press. First a short check that asks the system for nothing, so a Mac that can't recognize
 * speech on the device is never asked for access; then the listening. Only one live update may be
 * in flight to a slow page. Keep just the newest words and level behind it. An end never waits for
 * a receipt, and carries any pending words first.
 */
export function listen(start: StartHelper, send: (event: Report) => void): Dictate {
  let child: Helper | undefined;
  let ready = false;
  let closed = false;
  let checking: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting = false;
  let words: Extract<SpeechEvent, { kind: "words" }> | undefined;
  let level: Extract<SpeechEvent, { kind: "level" }> | undefined;
  const pending = Buffer.allocUnsafe(MAX_LINE);
  let used = 0;
  let heard = false;
  const end = (last?: Report) => {
    if (closed) return;
    closed = true;
    clearTimeout(checking);
    clearTimeout(timer);
    child?.stdin.end();
    child?.kill();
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
  const data = (chunk: Buffer) => {
    try {
      for (let offset = 0; !closed && offset < chunk.length;) {
        const newline = chunk.indexOf(10, offset);
        const piece = chunk.subarray(offset, newline < 0 ? chunk.length : newline);
        if (used + piece.length > MAX_LINE) return fail();
        used += piece.copy(pending, used);
        if (newline < 0) return;
        const line = pending.subarray(0, used);
        used = 0;
        offset = newline + 1;
        take(parse(line, ready, !!timer));
      }
    } catch {
      fail();
    }
  };
  const begin = () => {
    try {
      child = start("--listen");
      child.once("error", fail);
      child.once("close", fail);
      child.stdin.on("error", fail);
      child.stdout.on("error", fail);
      child.stdout.once("end", fail);
      child.stdout.on("data", data);
    } catch {
      fail();
    }
  };
  try {
    const check = start("--probe");
    child = check;
    let line = Buffer.alloc(0);
    // Once the listening has begun, the finished check can no longer end it.
    const lost = () => child === check && fail();
    checking = setTimeout(fail, CHECK_MS);
    check.once("error", lost);
    check.stdin.on("error", lost);
    check.stdout.on("error", lost);
    check.stdout.on("data", (chunk: Buffer) => {
      if (closed || child !== check) return;
      if (line.length + chunk.length > 4096) return fail();
      line = Buffer.concat([line, chunk]);
    });
    check.once("close", (code) => {
      if (closed || child !== check) return;
      clearTimeout(checking);
      const why = code === 0 ? unavailable(line) : problem();
      if (why) end(why);
      else begin();
    });
    check.stdin.end();
  } catch {
    fail();
  }
  return {
    received() {
      waiting = false;
      flush();
    },
    finish() {
      if (closed || timer) return;
      if (!ready) return end({ kind: "hidden" });
      timer = setTimeout(fail, 1000);
      try {
        child!.stdin.write("stop\n");
      } catch {
        fail();
      }
    },
    cancel: () => end(),
    hide: () => end({ kind: "hidden" }),
  };
}
