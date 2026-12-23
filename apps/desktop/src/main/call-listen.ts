// A call's listening: one helper process from the press of Call, or from an unmute, until the
// microphone is let go. It hears across pauses and goes quiet around the bot's answer. Only text
// comes back: what the helper hears stays in the helper.
import type { SpeechAccess, SpeechEvent } from "@clawtrate/core";
import { check, eachLine, inLanguage, parse, problem, type Helper } from "./dictate.ts";

export type StartCallHelper = (mode: "--call-probe" | "--call-listen", language?: string) => Helper;
export type CallReport = SpeechEvent | { kind: "paused" };
/** What main hears of the listening: `resumed` goes no further. */
export type CallHeard = CallReport | { kind: "resumed" };
export type CallHearing = { pause(): void; resume(): void; cancel(): void };

/** The longest the helper may take to go quiet, or to come on when the system has nothing to ask. */
const QUIET_MS = 2_000;
const START_MS = 10_000;

/**
 * Check this Mac, then listen. `mayAsk` is true for a real press of Call: only then can the system
 * ask for access. Without it, a Mac that hasn't already said yes to both is a refusal.
 *
 * `checked`: this call's microphone was already on once, so the system said yes to both, and the
 * listening starts at once. An answer taken back since is the helper's own refusal.
 *
 * `paused` is reported once the helper says nothing more is heard, and `resumed` once it hears
 * again. A pause asked for before the microphone is on is held until it is. `chosen`: the language,
 * or null for the Mac's own.
 */
export function listenCall(
  start: StartCallHelper,
  mayAsk: boolean,
  send: (event: CallHeard) => void,
  chosen: string | null = null,
  checked = false,
): CallHearing {
  const run = inLanguage(start, chosen);
  let child: Helper | undefined;
  let stopCheck: (() => void) | undefined;
  let ready = false;
  let closed = false;
  let quiet = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The answers still to come, in order, to each pause and resume written. */
  const answers: ("paused" | "resumed")[] = [];
  const end = (last?: CallReport) => {
    if (closed) return;
    closed = true;
    stopCheck?.();
    clearTimeout(timer);
    child?.stdin.end();
    child?.kill();
    if (last) send(last);
  };
  const fail = () => end(problem());
  const within = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(fail, ms);
  };
  const write = (command: "pause" | "resume") => {
    answers.push(command === "pause" ? "paused" : "resumed");
    within(QUIET_MS);
    try {
      child!.stdin.write(`${command}\n`);
    } catch {
      fail();
    }
  };
  const take = (value: unknown) => {
    if (!value || typeof value !== "object" || Object.keys(value).length !== 1) return fail();
    const [kind, said] = Object.entries(value)[0]!;
    if (kind === "paused" || kind === "resumed") {
      if (said !== true || answers.shift() !== kind) return fail();
      if (answers.length) return;
      clearTimeout(timer);
      send({ kind: quiet ? "paused" : "resumed" });
      return;
    }
    const settled = kind === "utterance";
    const event = parse(settled ? { words: said } : value, ready, false);
    if (!event) return fail();
    switch (event.kind) {
      case "ready":
        ready = true;
        clearTimeout(timer);
        send(event);
        if (quiet && !closed) write("pause");
        return;
      case "words":
      case "level":
        // Left over from before a pause or a resume took hold.
        if (quiet || answers.length) return;
        // An empty utterance only clears the caption: the words turned out to be nothing.
        return send(
          event.kind === "words" && settled && event.text ? { ...event, final: true } : event,
        );
      default:
        return end(event);
    }
  };
  const listen = () => {
    try {
      child = run("--call-listen");
      child.once("error", fail);
      child.once("close", fail);
      child.stdin.on("error", fail);
      child.stdout.on("error", fail);
      child.stdout.once("end", fail);
      child.stdout.on(
        "data",
        eachLine((value) => {
          if (!closed) take(value);
          return !closed;
        }, fail),
      );
    } catch {
      fail();
    }
  };
  if (checked) {
    within(START_MS);
    listen();
  } else
    stopCheck = check(
      () => run("--call-probe"),
      (why, granted) => {
        if (why) return end(why);
        const refused: SpeechAccess | null =
          granted?.microphone !== "authorized"
            ? "microphone"
            : granted.speech !== "authorized"
              ? "speech"
              : null;
        if (refused && !mayAsk) return end({ kind: "refused", what: refused });
        if (!refused) within(START_MS);
        listen();
      },
      chosen !== null,
    );
  const hear = (on: boolean) => {
    if (closed || quiet === !on) return;
    quiet = !on;
    if (ready) write(on ? "resume" : "pause");
  };
  return { pause: () => hear(false), resume: () => hear(true), cancel: () => end() };
}
