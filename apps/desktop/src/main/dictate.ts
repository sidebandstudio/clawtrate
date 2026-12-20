// The helper protocol stays in the main process. The only source connected here is the
// stand-in for the packaged window check. No paths, commands or audio come from the page.
import type { SpeechEvent } from "@clawtrate/core";
import type { Readable, Writable } from "node:stream";

export type Helper = {
  stdin: Writable;
  stdout: Readable;
  once(event: "error" | "close", listener: (code: number | null) => void): unknown;
  kill(): unknown;
};
export type StartHelper = (mode: "--probe" | "--listen") => Helper;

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

/** A refusal is actionable in the composer. A missing device or unsupported language isn't. */
function available(data: Buffer): boolean {
  try {
    const line = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (line.indexOf("\n") !== line.length - 1) return false;
    const { locale, onDevice, input, microphone, speech, ...extra } = JSON.parse(line);
    return (
      typeof locale === "string" &&
      !!locale.trim() &&
      onDevice === true &&
      input === true &&
      answer(microphone) &&
      answer(speech) &&
      !Object.keys(extra).length
    );
  } catch {
    return false;
  }
}

/** One short, nonprompting check per opted-in launch. A hung or broken helper hides Dictate. */
export function probe(start: StartHelper, signal: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (signal.aborted) return resolve(false);
    const child = start("--probe");
    let data = Buffer.alloc(0);
    let done = false;
    const stop = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      resolve(ok);
      child.kill();
    };
    const fail = () => stop(false);
    const timer = setTimeout(fail, 3000);
    signal.addEventListener("abort", fail);
    child.once("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.once("close", (code) => stop(code === 0 && available(data)));
    child.stdout.on("data", (chunk: Buffer) => {
      if (done) return;
      if (data.length + chunk.length > 4096) return fail();
      data = Buffer.concat([data, chunk]);
    });
    child.stdin.end();
  }).catch(() => false);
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
 * One press. Only one live update may be in flight to a slow page. Keep just the newest words
 * and level behind it. An end never waits for a receipt, and carries any pending words first.
 */
export function listen(start: StartHelper, send: (event: Report) => void): Dictate {
  let child: Helper | undefined;
  let ready = false;
  let closed = false;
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
