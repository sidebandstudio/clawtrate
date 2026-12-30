// Dictate with a speech service: the helper gives the sound instead of words, the main process holds
// it in memory, and once the person is done it goes to the one service it was made for. A recording
// whose words didn't come is held until the person tries again or lets it go. Nothing is on disk.
import type { SpeechServiceId } from "@clawtrate/core";
import {
  check,
  eachLine,
  parse,
  problem,
  type Dictate,
  type Helper,
  type Report,
  type StartHelper,
} from "./dictate.ts";
import {
  BYTES_A_SECOND,
  MAX_RECORDING_BYTES,
  problemSentence,
  type Answer,
  type Recording,
} from "./speech-request.ts";

/** Less than this is no recording: ElevenLabs takes none shorter than a tenth of a second. */
const MIN_BYTES = BYTES_A_SECOND / 10;
/** How long the helper may take to give its last pieces after "stop". */
const LAST_PIECES_MS = 3_000;
export const NOTHING_HEARD = "No words were heard.";

/** A recording's piece: whole 16-bit samples. */
function piece(value: unknown): Buffer | null {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1) return null;
  const { sound } = value as { sound?: unknown };
  if (typeof sound !== "string") return null;
  const data = Buffer.from(sound, "base64");
  return data.length && data.length % 2 === 0 && data.toString("base64") === sound ? data : null;
}

export type Send = (recording: Recording, signal: AbortSignal) => Promise<Answer>;
/** What a session tells its window: `keep` holds the recording there, null is the person's Discard. */
type Ways = { report: (event: Report) => void; keep: (recording: Recording | null) => void };

/** Send a recording, once. It stays kept, also as its words are reported: the page may not take them. */
export function sendRecording(recording: Recording, send: Send, { report, keep }: Ways): Dictate {
  const gone = new AbortController();
  let over = false;
  keep(recording);
  report({ kind: "sending" });
  void send(recording, gone.signal).then((answer) => {
    if (over) return;
    over = true;
    if ("text" in answer)
      report(
        answer.text
          ? { kind: "words", text: answer.text, final: true }
          : { kind: "failed", message: NOTHING_HEARD, kept: true },
      );
    else
      report({
        kind: "failed",
        message: problemSentence(recording.service, answer.problem),
        kept: true,
        ...(["key", "notAllowed", "unread"].includes(answer.problem) ? { key: true } : {}),
      });
  });
  const stop = (kept: boolean) => {
    if (over) return;
    over = true;
    gone.abort();
    if (!kept) keep(null);
  };
  return {
    finish() {},
    received() {},
    cancel: () => stop(false),
    keep: () => stop(true),
    // The microphone is off: the words still come to a window that isn't in sight.
    hide() {},
  };
}

/** One press, for `service`. The microphone alone is asked for, and only where there is one. */
export function record(
  start: StartHelper,
  service: SpeechServiceId,
  language: string | null,
  send: Send,
  ways: Ways,
  maxBytes = MAX_RECORDING_BYTES,
): Dictate {
  const { report, keep } = ways;
  const recording: Recording = { service, language, samples: [] };
  let bytes = 0;
  let child: Helper | undefined;
  let ready = false;
  let state: "recording" | "full" | "closed" = "recording";
  let sending: Dictate | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting = false;
  let level: Extract<Report, { kind: "level" }> | undefined;
  let stopCheck: (() => void) | undefined;
  const stopHelper = () => {
    const running = child;
    child = undefined;
    running?.stdin.end();
    running?.kill();
  };
  const close = () => {
    if (state === "closed") return false;
    state = "closed";
    stopCheck?.();
    clearTimeout(timer);
    stopHelper();
    return true;
  };
  const enough = () => bytes >= MIN_BYTES;
  /** It stopped by itself: what was said until then is kept, and not sent unasked. */
  const stopped = (why: Report) => {
    if (!close()) return;
    if (why.kind === "failed" && enough()) {
      keep(recording);
      report({ ...why, kept: true });
    } else report(why);
  };
  const done = () => {
    if (!close()) return;
    if (enough()) sending = sendRecording(recording, send, ways);
    else report({ kind: "failed", message: NOTHING_HEARD });
  };
  const fail = () => {
    if (state !== "recording") return;
    if (timer) done();
    else stopped(problem());
  };
  const finish = () => {
    if (state !== "recording" || timer) return;
    // The last pieces that don't come don't cost the person the rest.
    timer = setTimeout(done, LAST_PIECES_MS);
    try {
      child!.stdin.write("stop\n");
    } catch {
      done();
    }
  };
  const flush = () => {
    if (state !== "recording" || waiting || !level) return;
    const next = level;
    level = undefined;
    waiting = true;
    report(next);
  };
  const take = (value: unknown) => {
    const sound = ready ? piece(value) : null;
    if (sound) {
      const room = maxBytes - bytes;
      if (room > 0) recording.samples.push(sound.subarray(0, room));
      bytes += Math.min(sound.length, Math.max(0, room));
      if (bytes >= maxBytes && !timer) {
        // No last pieces fit. Stop now, even if the window has hung and Electron hasn't said so.
        state = "full";
        stopHelper();
        report({ kind: "at-limit" });
      }
      return;
    }
    if (timer && JSON.stringify(value) === '{"recorded":true}') return done();
    const event = parse(value, ready, false);
    if (!event || event.kind === "words") return fail();
    if (event.kind === "ready") {
      ready = true;
      waiting = true;
      return report(event);
    }
    if (event.kind === "level") {
      if (!timer) level = event;
      return flush();
    }
    if (timer) done();
    else stopped(event);
  };
  const begin = () => {
    try {
      child = start("--record");
      child.once("error", fail);
      child.once("close", fail);
      child.stdin.on("error", fail);
      child.stdout.on("error", fail);
      child.stdout.once("end", fail);
      child.stdout.on(
        "data",
        eachLine((value) => {
          if (state === "recording") take(value);
          return state === "recording";
        }, fail),
      );
    } catch {
      fail();
    }
  };
  stopCheck = check(
    () => start("--probe"),
    (why) => (why ? stopped(why) : begin()),
    false,
    true,
  );
  return {
    received() {
      waiting = false;
      flush();
    },
    atLimit() {
      if (state !== "full") return;
      report({ kind: "limit" });
      done();
    },
    finish() {
      if (state !== "recording") return;
      if (ready) finish();
      else if (close()) report({ kind: "hidden" });
    },
    cancel() {
      if (sending) return sending.cancel();
      close();
    },
    keep() {
      if (sending) return sending.keep();
      if (close() && enough()) keep(recording);
    },
    hide(reason) {
      if (sending) return;
      // The page may still be waiting for Ready. Only the host knows how much it recorded.
      if (reason) return stopped({ kind: "failed", message: reason });
      if (!close()) return;
      if (enough()) keep(recording);
      report({ kind: "hidden" });
    },
  };
}
