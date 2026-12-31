// What an installed version asks before Restart to Update stops a working bot, for the upgrade
// trial (trial.ts). This is the one place that knows the question: its words come from the app's
// own code, and whether a version asks at all comes from that version's own installed files.

import { join } from "node:path";
import { appScripts, holdsLiteral } from "../../apps/desktop/packaging/app-scripts.ts";
import { quitAsk } from "../../apps/desktop/src/main/menu-bar.ts";
import type { QuitQuestion } from "./first-window.ts";

/** The question about `bot` at work, as Windows shows it (`showWindowsQuit` in src/main/index.ts). */
export function workingQuestion(bot: string): QuitQuestion {
  const own = {
    bots: [{ id: "bot", name: bot }],
    tasksByBot: { bot: [{ key: "bot", botId: "bot", status: "running" }] },
  } as unknown as Parameters<typeof quitAsk>[0];
  const { message, detail = "", buttons } = quitAsk(own, null, true)!.dialog;
  // Windows offers no Keep working, since closing the window quits there.
  const press = buttons.find((each) => each !== "Cancel" && each !== "Keep working")!;
  return { message, detail, press, stay: "Cancel" };
}

/**
 * Whether the app installed in `location` asks on Windows before a quit stops a bot. That
 * question's dialog alone is asked with `noLink: true, signal`, and a build keeps both names. A
 * version from before the question has the Mac's words but not those options. Without those words,
 * this isn't the app's code, and nothing is known.
 */
export function asksBeforeQuit(location: string): boolean {
  const scripts = appScripts(join(location, "resources", "app.asar"));
  if (!scripts.some((text) => holdsLiteral(text, workingQuestion("").press)))
    throw new Error("the older version's own code has no words for a quit");
  return scripts.some((text) => /\bnoLink:\s*(?:!0|true),\s*signal\b/.test(text));
}
