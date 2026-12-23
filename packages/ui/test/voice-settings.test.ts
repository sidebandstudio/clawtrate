// The voice and the speed Settings › Voice keeps on this device, and what a call reads with.
import { scriptedCallSpeech, scriptedVoice, type VoiceSource } from "@clawtrate/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCallSession } from "../src/call-session.ts";
import { languageName } from "../src/settings/VoicePage.tsx";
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

it("#4658: with nothing chosen a call reads in the device's own voice at its own speed, and looks for nothing", () => {
  const settings = voiceSettings(source(["Ava"]));
  expect(settings.get()).toEqual({ voice: null, pace: 1 });
  expect(settings.forCall()).toEqual({ voice: null, pace: 1 });
  // A speed that isn't one of the choices is the voice's own.
  kept.set("clawtrate.voicePace", "9");
  expect(settings.get().pace).toBe(1);
});

it("#4658: each call looks for the chosen voice on the device, and reads in the device's own when it's gone or the list can't be read", async () => {
  let here: () => Promise<readonly string[]> = async () => ["Ava", "Tom"];
  const settings = voiceSettings(Object.assign(scriptedVoice(), { voices: () => here() }));
  settings.chooseVoice("Tom");
  settings.chooseSpeed(1.3);
  expect(await settings.forCall()).toEqual({ voice: "Tom", pace: 1.3 });
  // Removed while the app is open.
  here = async () => ["Ava"];
  expect(await settings.forCall()).toEqual({ voice: null, pace: 1.3 });
  here = () => Promise.reject(new Error("The voices couldn’t be read."));
  expect(await settings.forCall()).toEqual({ voice: null, pace: 1.3 });
  // Still what the person chose.
  expect(settings.get().voice).toBe("Tom");
  settings.chooseVoice(null);
  settings.chooseSpeed(1);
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

it("#4658: a call waits for the device to say it has the chosen voice, and one hung up meanwhile is never made", async () => {
  const sent: unknown[] = [];
  const known: ((settings: { voice: string | null; pace: number }) => void)[] = [];
  const session = createCallSession({
    key: "k",
    speech: scriptedCallSpeech({ readyAfterMs: 0 }),
    voice: scriptedVoice(),
    invoke: ((command: unknown) => {
      sent.push(command);
      return new Promise(() => {});
    }) as never,
    onChange: () => {},
    settings: () => new Promise((resolve) => known.push(resolve)),
  });
  session.start();
  session.hangUp();
  known[0]!({ voice: "Ava", pace: 1 });
  session.start();
  await Promise.resolve();
  expect(sent).toEqual([]);
  known[1]!({ voice: "Tom", pace: 1.3 });
  await Promise.resolve();
  expect(sent).toEqual([{ type: "startCall", key: "k", voice: "Tom", pace: 1.3 }]);
  session.hangUp();
});

it("#4658: a language is named in its own words, with its region only where there are several of it", () => {
  const tags = ["de-DE", "en-GB", "en-US", "es-ES", "fr-FR", "zh-CN", "zh-TW"];
  expect(tags.map((tag) => languageName(tag, tags))).toEqual([
    "Deutsch",
    "English (UK)",
    "English (US)",
    "Español",
    "Français",
    "中文（中国）",
    "中文（台灣）",
  ]);
  expect(languageName("de-DE", [...tags, "de-AT"])).toBe("Deutsch (Deutschland)");
});
