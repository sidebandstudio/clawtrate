import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "@playwright/test";
import { standInMac } from "../packages/engine/test/stand-in-mac.ts";
import { startAccountsEngine } from "./accounts-engine.ts";
import { askingPip } from "./asked-in-chat.ts";

test("#4856: a bot finishes typing on a busy Mac when its own last key is counted late", async ({
  page,
}) => {
  const { host, mac, use, landed } = standInMac("cG5n");
  mac.focus = "TextEdit";
  // The first piece reached TextEdit, but its last key is missing from the Mac's count.
  // Even the check before the next piece takes until that key is counted, past the old 200 ms.
  let counted: Promise<void> | undefined;
  mac.typing = (piece) => {
    if (piece !== 1) return;
    use("key", -1);
    counted = delay(400).then(() => use("key"));
  };
  mac.checking = () => counted;

  const engine = await startAccountsEngine({ claude: true, codex: true }, { mac: host });
  try {
    const { ask, card, said } = await askingPip(page, engine);
    const text = "The garden opens at nine, and the gate stays open until six.";
    await ask(["computer", { action: "screenshot" }], ["computer", { action: "type", text }]);
    await card.getByRole("button", { name: "Allow for this run" }).click();
    await expect(said("Input sent. Check the result with a screenshot.")).toBeVisible();
    expect(
      landed
        .filter(([app]) => app === "TextEdit")
        .map(([, part]) => part)
        .join(""),
    ).toBe(text);
  } finally {
    await engine.remove();
  }
});
