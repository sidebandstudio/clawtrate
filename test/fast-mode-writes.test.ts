// Fast mode is off unless the person turns it on (packages/core/src/fast-mode.ts).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Off unless the person turns it on: the two switches are the only writes of a speed. Setup, a new
// bot, a copy of a bot and every other flow write none. A file that names fast mode and isn't here
// fails this test: check it writes no speed, then add it with what it does.
describe("every place in Clawtrate that names fast mode", () => {
  const ROOT = fileURLToPath(new URL("../", import.meta.url));
  const SCANNED = ["packages/core/src", "packages/ui/src", "apps/desktop/src", "apps/mobile/src"];
  const NAMES_IT: Record<string, string> = {
    "packages/core/src/fast-mode.ts": "reads a row's speed; the words",
    "packages/core/src/accounts.ts": "reads the bot's and the gateway's default, and models.list",
    "packages/core/src/accounts-engine.ts": "reads the bot's default; setFastMode writes it",
    "packages/core/src/bot-profile.ts": "reads the bot's and the gateway's defaults for the phone",
    "packages/core/src/state-bounds.ts": "keeps the row's three fields",
    "packages/core/src/bridge.ts": "checks the switches' commands",
    "packages/core/src/client.ts": "passes the bot's switch on; keeps a row's speed",
    "packages/core/src/task-model.ts": "writeTaskModel sends the task's switch",
    "packages/ui/src/TaskModel.tsx": "the task's switch",
    "packages/ui/src/task-model.ts": "the grey line after the task's switch",
    "packages/ui/src/bots/FastModeSwitch.tsx": "the switches",
    "packages/ui/src/bots/BotSettings.tsx": "the bot's switch",
    "packages/ui/src/bots/AskFirstSwitch.tsx":
      "borrows the switch's look for Ask before changes; writes no speed",
    "packages/ui/src/bots/BotMessages.tsx":
      "borrows the switch's look for each bot under Messages from other bots; writes no speed",
    "apps/desktop/src/fixture/accounts.ts": "the pictures' bot switch, as the engine writes it",
    "apps/desktop/src/fixture/task-model.ts": "the pictures' task switch, as core writes it",
    "apps/mobile/src/engine.ts":
      "waits for the engine's list after the bot switch's save; writes none",
    "apps/mobile/src/engine-profile.ts":
      "reads the bot's speed for the phone's profile; writes none",
    "apps/mobile/src/components/FastModeRow.tsx": "the native switch and its label",
    "apps/mobile/src/components/ProfileFastMode.tsx": "the phone's bot switch",
    "apps/mobile/src/components/ProfileBotMessages.tsx":
      "borrows the switch row for each bot under Messages from other bots; writes no speed",
    "apps/mobile/src/components/DeleteBotSheet.tsx":
      "borrows the switch row for removing the bot's folder; writes no speed",
    "apps/mobile/src/screens/BotProfile.tsx": "places the bot switch below Model and Effort",
    "apps/mobile/src/screens/TaskModel.tsx": "the phone's task switch",
  };
  const files = (dir: string): string[] => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    return names.flatMap((name) => {
      if (name === "node_modules" || name === "dist" || name === "test") return [];
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return /\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
    });
  };
  const sources = SCANNED.flatMap((dir) => files(join(ROOT, dir))).map((path) => ({
    path: relative(ROOT, path),
    text: readFileSync(path, "utf8"),
  }));
  const naming = sources.filter(({ text }) => /[fF]astMode|FAST_MODE|fast_mode/.test(text));

  it("is listed, with what it does", () => {
    expect(naming.map(({ path }) => path).sort()).toEqual(Object.keys(NAMES_IT).sort());
  });

  it("writes the bot's default in setFastMode alone, and a task's only through writeTaskModel", () => {
    const sites = (pattern: RegExp) =>
      naming.flatMap(({ path, text }) =>
        [...text.matchAll(pattern)].map((match) => ({ path, at: match.index })),
      );
    const engine = naming.find(({ path }) => path.endsWith("accounts-engine.ts"))!.text;
    const start = engine.indexOf("async setFastMode(");
    const end = engine.indexOf("\n  }\n", start);
    const botWrites = sites(/\bfastModeDefault\s*:/g);
    expect(botWrites.map(({ path }) => path)).toEqual(["packages/core/src/accounts-engine.ts"]);
    expect(botWrites[0]!.at).toBeGreaterThan(start);
    expect(botWrites[0]!.at).toBeLessThan(end);
    // The bot's write is what was pressed: it reads no default to decide.
    expect(engine.slice(start, end)).not.toMatch(/defaults/);
    // A speed as a key of something sent: core's one request, and the switch's save that goes
    // through it (`setTaskModel`).
    expect(
      [...new Set(sites(/[{,]\s*fastMode\b\s*[:},]/g).map(({ path }) => path))].sort(),
    ).toEqual([
      "apps/mobile/src/screens/TaskModel.tsx",
      "packages/core/src/task-model.ts",
      "packages/ui/src/TaskModel.tsx",
    ]);
    for (const { text } of naming) {
      expect(text).not.toMatch(/defaults\s*:\s*\{[^}]*fastMode/);
      expect(text).not.toMatch(/params\s*:\s*\{[^}]*fast_?[mM]ode/);
    }
  });
});
