// A reading is one child of the app. Its only input is a pipe, closed to interrupt it.
// Only the main process chooses the program. No paths, arguments or sound go to the page.
import type { VoiceEvent, VoicePlayback, VoiceSource } from "@clawtrate/core";
import type { Readable, Writable } from "node:stream";

export type StartVoice = (mode: "--voice" | "--voices" | "--speak") => {
  stdin: Writable;
  stdout: Readable;
  once(event: "close" | "error", receive: (code: number | null) => void): unknown;
  kill(): unknown;
};

const failure = (): VoiceEvent => ({ kind: "failed", message: "The Mac voice stopped." });

/** Read only the helper's small ASCII reports. No diagnostic text reaches the task. */
function readLines(
  child: ReturnType<StartVoice>,
  line: (value: unknown) => void,
  fail: () => void,
) {
  let partial = "";
  child.once("error", fail);
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  child.stdout.on("data", (chunk: Buffer) => {
    const lines = (partial + chunk.toString("latin1")).split("\n");
    partial = lines.pop()!;
    if (partial.length > 64) return fail();
    for (const raw of lines) {
      if (raw.length > 64) return fail();
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        return fail();
      }
      line(value);
    }
  });
  return () => partial.length === 0;
}

/** The longest list of voices read, in bytes, and the most names kept from it. */
const MAX_LIST = 32_768;
const MAX_VOICES = 200;

/** A voice's name as `--speak` takes it. */
const isVoiceName = (name: unknown): name is string =>
  typeof name === "string" &&
  !!name.trim() &&
  name.length <= 100 &&
  name.isWellFormed() &&
  !/[\r\n\0]/.test(name);

/**
 * The names of the voices a person can choose from on this Mac now. No sound, and nothing asked.
 * Rejects when they can't be read.
 */
function voicesHere(start: StartVoice, signal: AbortSignal): Promise<string[]> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("The voices couldn’t be read."));
    const child = start("--voices");
    let data = Buffer.alloc(0);
    let over = false;
    const end = () => {
      over = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
    };
    const fail = () => {
      if (over) return;
      end();
      child.kill();
      reject(new Error("The voices couldn’t be read."));
    };
    const timer = setTimeout(fail, 10_000);
    signal.addEventListener("abort", fail, { once: true });
    child.once("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.stdout.on("data", (chunk: Buffer) => {
      if (data.length + chunk.length > MAX_LIST) return fail();
      data = Buffer.concat([data, chunk]);
    });
    child.once("close", (code) => {
      if (over) return;
      try {
        const { voices } = JSON.parse(data.toString("utf8")) as { voices: unknown };
        if (code !== 0 || !Array.isArray(voices)) return fail();
        end();
        resolve(voices.filter(isVoiceName).slice(0, MAX_VOICES));
      } catch {
        fail();
      }
    });
  });
}

/** The Mac's voice, which can always say what other voices there are. */
export type MacVoice = VoiceSource & Required<Pick<VoiceSource, "voices">>;

/** Probe without speaking or requesting access. An unavailable voice keeps Call out of the app. */
export async function macVoice(start: StartVoice, signal: AbortSignal): Promise<MacVoice | null> {
  if (signal.aborted) return null;
  const available = await new Promise<boolean>((resolve) => {
    const child = start("--voice");
    let seen = false;
    let ended = false;
    const finish = (ok: boolean) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      if (!ok) child.kill();
      resolve(ok);
    };
    const fail = () => finish(false);
    // As long as Dictate's check: the first run after an install or an update can be slow.
    const timer = setTimeout(fail, 10_000);
    signal.addEventListener("abort", fail, { once: true });
    const complete = readLines(
      child,
      (value) => {
        if (
          seen ||
          !value ||
          typeof value !== "object" ||
          Object.keys(value).length !== 1 ||
          !("available" in value) ||
          value.available !== true
        )
          return fail();
        seen = true;
      },
      fail,
    );
    child.once("close", (code) => finish(code === 0 && seen && complete()));
    if (signal.aborted) fail();
  }).catch(() => false);
  if (!available || signal.aborted) return null;
  let active: VoicePlayback | undefined;
  return {
    voices: () => voicesHere(start, signal),
    speak(text, settings, report) {
      active?.stop();
      const refused = () => {
        report(failure());
        return { stop: () => 0 };
      };
      const { voice, pace } = settings;
      if (
        signal.aborted ||
        text.length > 64_000 ||
        !text.isWellFormed() ||
        text.includes("\0") ||
        (voice !== null && !isVoiceName(voice)) ||
        !Number.isFinite(pace) ||
        pace < 0.5 ||
        pace > 2
      )
        return refused();
      let child: ReturnType<StartVoice>;
      try {
        child = start("--speak");
      } catch {
        return refused();
      }
      let upTo = 0;
      let closed = false;
      let timeout: ReturnType<typeof setTimeout>;
      let force: ReturnType<typeof setTimeout> | undefined;
      const playback: VoicePlayback = {
        stop() {
          if (active === playback) {
            active = undefined;
            signal.removeEventListener("abort", stop);
            clearTimeout(timeout);
            if (!closed) {
              child.stdin.destroy();
              force = setTimeout(() => {
                if (!closed) child.kill();
              }, 500);
              force.unref();
            }
          }
          return upTo;
        },
      };
      const stop = () => playback.stop();
      const fail = () => {
        if (active !== playback) return;
        stop();
        report(failure());
      };
      active = playback;
      signal.addEventListener("abort", stop, { once: true });
      timeout = setTimeout(fail, 65_000);
      child.once("close", () => {
        closed = true;
        clearTimeout(force);
        fail();
      });
      readLines(
        child,
        (value) => {
          if (active !== playback) return;
          if (!value || typeof value !== "object" || Object.keys(value).length !== 1) return fail();
          if ("done" in value && value.done === true) {
            upTo = text.length;
            stop();
            report({ kind: "done" });
            return;
          }
          if (!("spoken" in value)) return fail();
          const cut = value.spoken;
          if (
            typeof cut !== "number" ||
            !Number.isSafeInteger(cut) ||
            cut <= upTo ||
            cut >= text.length ||
            (text.charCodeAt(cut) >= 0xdc00 && text.charCodeAt(cut) <= 0xdfff)
          )
            return fail();
          upTo = cut;
          timeout.refresh();
          report({ kind: "spoken", upTo });
        },
        fail,
      );
      if (signal.aborted) {
        stop();
        return playback;
      }
      try {
        child.stdin.write(JSON.stringify({ text, voice, pace }) + "\n");
      } catch {
        fail();
      }
      return playback;
    },
  };
}
