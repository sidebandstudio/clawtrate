// The notification service extension's own words (docs/design/push.md, option B), run with the
// Mac's Swift and CryptoKit: the key the app keeps, a brief the engine sealed to it, and what the
// alert says with "Show what bots say" off, on, and when the brief doesn't open.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sealBrief } from "../../../packages/engine/src/devices/brief.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import type { SecureStoreLike } from "../src/host/keychain.ts";
import { BRIEF_KEY_ITEM, createPushShare } from "../src/host/push.ts";

describe("F-710: the notification service extension", () => {
  it.skipIf(process.platform !== "darwin")(
    "shows the fixed words while the switch is off, the opened brief while it is on, and the fixed words for a brief that doesn't open",
    async () => {
      const items = new Map<string, string>();
      const keychain: SecureStoreLike = {
        getItemAsync: async (name) => items.get(name) ?? null,
        setItemAsync: async (name, value) => void items.set(name, value),
        deleteItemAsync: async (name) => void items.delete(name),
      };
      const key = await createPushShare(keychain, 0, (count) => randomBytes(count)).key();
      const brief = sealBrief(key, "Cleared 14 GB of old transcodes on the media box.");
      const source = ["../notification-service/BriefAlert.swift", "./fixtures/brief-alert.swift"]
        .map((path) => readFileSync(new URL(path, import.meta.url), "utf8"))
        .join("\n");
      const scratch = tempDir("brief-alert-swift-");
      const result = execFileSync("xcrun", ["swift", "-", items.get(BRIEF_KEY_ITEM)!, brief], {
        env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch },
        input: source,
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(result.trim().split(/\r?\n/)).toEqual([
        "rfc When I grow up, I want to be a watermelon",
        "off Otto | Finished.",
        "on Otto | Cleared 14 GB of old transcodes on the media box.",
        "tampered Otto | Finished.",
        "other key Otto | Finished.",
        "no brief nil | Has a question for you.",
        "not base64 Otto | Finished.",
        "unreadable key true",
      ]);
    },
    65_000,
  );
});
