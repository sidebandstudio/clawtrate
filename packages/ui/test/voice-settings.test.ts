// The voice and the speed Settings › Voice keeps on this device, and what a call reads with.
import { scriptedCallSpeech, scriptedVoice, type VoiceSource } from "@clawtrate/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCallSession } from "../src/call-session.ts";
import { voiceSettings } from "../src/voice-settings.ts";

let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const source = (names: readonly string[]): VoiceSource =>
  Object.assign(scriptedVoice(), { voices: async () => names });

it("#4658: with nothing chosen a reply is read in the device's own voice at its own speed", () => {
  const settings = voiceSettings(source(["Ava"]));
  expect(settings.get()).toEqual({ voice: null, pace: 1 });
  expect(settings.inUse()).toEqual({ voice: null, pace: 1 });
  // A speed that isn't one of the choices is the voice's own.
  kept.set("clawtrate.voicePace", "9");
  expect(settings.get().pace).toBe(1);
});

it("#4658: a chosen voice is used once the device says it has it, and its own voice when it doesn't", async () => {
  const settings = voiceSettings(source(["Ava", "Tom"]));
  settings.chooseVoice("Tom");
  settings.chooseSpeed(1.3);
  expect(settings.inUse()).toEqual({ voice: null, pace: 1.3 });
  await settings.names();
  expect(settings.inUse()).toEqual({ voice: "Tom", pace: 1.3 });
  // Removed from the device since: still what was chosen, and not what is used.
  const later = voiceSettings(source(["Ava"]));
  await later.names();
  expect(later.get().voice).toBe("Tom");
  expect(later.inUse()).toEqual({ voice: null, pace: 1.3 });
  later.chooseVoice(null);
  later.chooseSpeed(1);
  expect([...kept.keys()]).toEqual([]);
});

it("#4658: a call starts with the voice and speed kept then", () => {
  const sent: unknown[] = [];
  let settings = { voice: "Ava" as string | null, pace: 1.15 };
  const session = createCallSession({
    key: "k",
    speech: scriptedCallSpeech({ readyAfterMs: 0 }),
    voice: scriptedVoice(),
    invoke: ((command: unknown) => {
      sent.push(command);
      return new Promise(() => {});
    }) as never,
    onChange: () => {},
    settings: () => settings,
  });
  session.start();
  session.hangUp();
  settings = { voice: null, pace: 1 };
  session.start();
  session.hangUp();
  expect(sent).toEqual([
    { type: "startCall", key: "k", voice: "Ava", pace: 1.15 },
    { type: "startCall", key: "k", voice: null, pace: 1 },
  ]);
});
