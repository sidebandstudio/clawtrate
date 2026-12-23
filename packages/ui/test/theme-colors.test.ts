// Every built-in theme's colors as `themeTokens` gives them, recorded in theme-colors.json: a change
// to any of them shows there by theme, side and name. An intended change is recorded again with
// `vitest -u`.

import { expect, it } from "vitest";
import { themeTokens } from "../src/appearance/paint.ts";
import { THEMES } from "../src/appearance/themes.ts";

it("#3428: every built-in theme's colors, in both appearances and message styles, are the ones recorded", async () => {
  const colors = Object.fromEntries(
    THEMES.flatMap((theme) =>
      (["light", "dark"] as const).flatMap((mode) =>
        (["accent", "neutral"] as const).map((bubbles) => [
          `${theme.id} ${mode} ${bubbles}`,
          themeTokens(theme[mode], mode, bubbles),
        ]),
      ),
    ),
  );
  await expect(`${JSON.stringify(colors, null, 2)}\n`).toMatchFileSnapshot("./theme-colors.json");
});
