import { expect, it } from "vitest";
import { toDiscordText } from "../src/discord.ts";
import { toSlackText } from "../src/slack.ts";

it("#8651: Slack and Discord keep the reason without a computer, Voice or Updates action", () => {
  for (const show of [toSlackText, toDiscordText]) {
    for (const [reason, target] of [
      ["Clawtrate on Studio can't show that computer.", "computer/one/device/home-1"],
      ["Dictation on Studio needs a key.", "speech-key/one/device/openai"],
      ["Clawtrate on Studio needs an update.", "updates/one/device"],
    ] as const) {
      const link = "[Open](clawtrate-setting:place/" + target + ")";
      expect(show(reason + " " + link)).toBe(reason + " This link is unavailable here.");
      expect(show(link)).toBe("This link is unavailable here.");
      expect(show("`" + link + "`")).toBe("`" + link + "`");
    }
  }
});

it("#9306: Slack and Discord keep the reason without a link to their own page in Connections", () => {
  for (const show of [toSlackText, toDiscordText]) {
    for (const service of ["slack", "discord"]) {
      const link = `[Open it in Connections](clawtrate-setting:place/connections/one "${service}")`;
      expect(show("Clawtrate can connect it. " + link)).toBe(
        "Clawtrate can connect it. This link is unavailable here.",
      );
      expect(show("`" + link + "`")).toBe("`" + link + "`");
    }
  }
});
