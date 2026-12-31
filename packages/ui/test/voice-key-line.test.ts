import { expect, it } from "vitest";
import { VOICE_KEY_WORDS } from "../src/VoiceKeyLine.tsx";

it("#8614: the speech note distinguishes a missing key from a saved key without asking for it in chat", () => {
  expect(VOICE_KEY_WORDS.paste("ElevenLabs")).toBe(
    "Dictate needs a key for ElevenLabs on this device.",
  );
  expect(VOICE_KEY_WORDS.saved("ElevenLabs")).toBe(
    "Your ElevenLabs key is saved, but Dictate isn't using it.",
  );
});
