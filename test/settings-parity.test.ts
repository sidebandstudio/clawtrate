// Every action a person can take in Settings and on Computers needs a bot tool that takes it too,
// or a reason it needs none. The actions are read from the screens' own code, so a new button
// shows up here without anyone listing it. test/settings-parity.json sorts each one.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ANSWERED } from "../packages/engine-client/src/session.ts";
import { TOOLS } from "../packages/engine/src/tools/server.ts";
import { SETTINGS_TOOLS } from "../packages/engine/src/tools/subscriptions.ts";

const ROOT = join(import.meta.dirname, "..");
const UI = join(ROOT, "packages/ui/src");
const LIST = "test/settings-parity.json";

// The two screens, and the folders whose files belong to them. A file reached from elsewhere,
// such as the shared buttons, is read for actions but its own imports are not followed.
const ROOTS = ["Settings.tsx", "bots/BotSettings.tsx"];
const SCREEN_FOLDERS = ["bots/", "setup/", "usage/", "appearance/"];

// How many actions waited for a tool when the list began. The list may only get shorter; this
// count holds it where git cannot show the list on main, as in a shallow checkout.
const NOT_YET_AT_START = 60;

interface Parity {
  readonly tools: Readonly<Record<string, string>>;
  readonly notYet: readonly string[];
  readonly reads: readonly string[];
  readonly person: readonly string[];
  readonly gateway: readonly string[];
  readonly otherTools: readonly string[];
}

const parity = JSON.parse(readFileSync(join(ROOT, LIST), "utf8")) as Parity;

/** Every command type the bridge carries, from its one union in core. */
function bridgeKinds(): Set<string> {
  const source = readFileSync(join(ROOT, "packages/core/src/bridge.ts"), "utf8");
  const start = source.indexOf("export type BridgeCommand");
  const end = source.indexOf("export type", start + 1);
  return new Set(
    [...source.slice(start, end).matchAll(/\|\s*\{\s*type:\s*"([A-Za-z]+)"/g)].map((m) => m[1]!),
  );
}

/** Every bridge command the two screens send, by the files that send it. */
function screenActions(): Map<string, Set<string>> {
  const kinds = bridgeKinds();
  const roots = ROOTS.map((file) => resolve(UI, file));
  const read = new Map<string, string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (read.has(file)) continue;
    const source = readFileSync(file, "utf8");
    read.set(file, source);
    const path = relative(UI, file);
    if (!roots.includes(file) && !SCREEN_FOLDERS.some((folder) => path.startsWith(folder))) {
      continue;
    }
    for (const m of source.matchAll(/(?:^|\n)\s*import\s[^;]*?from\s+"(\.[^"]+)"/g)) {
      const next = resolve(dirname(file), m[1]!);
      if (next.startsWith(UI) && /\.tsx?$/.test(next) && existsSync(next)) queue.push(next);
    }
  }
  const actions = new Map<string, Set<string>>();
  for (const [file, source] of read) {
    for (const m of source.matchAll(/\btype:\s*"([A-Za-z]+)"/g)) {
      const kind = m[1]!;
      if (!kinds.has(kind)) continue;
      const files = actions.get(kind) ?? new Set<string>();
      files.add(relative(UI, file));
      actions.set(kind, files);
    }
  }
  return actions;
}

/** The list as main has it, or null where git can't show it. */
function listOnMain(): Parity | null {
  for (const ref of ["origin/main", "HEAD^"]) {
    try {
      const text = execFileSync("git", ["show", `${ref}:${LIST}`], {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      return JSON.parse(text) as Parity;
    } catch {
      // Not on that ref, or no such ref in this checkout.
    }
  }
  return null;
}

function sorted(list: Iterable<string>): string[] {
  return [...list].sort();
}

describe("#4093: Settings and Computers actions and the bot's tools", () => {
  const actions = screenActions();
  const listed = [
    ...Object.keys(parity.tools),
    ...parity.notYet,
    ...parity.reads,
    ...parity.person,
    ...parity.gateway,
  ];

  it("#4093: finds the screens' actions in their code", () => {
    // The scan reaches both screens' own buttons: a broken scan would make every check vacuous.
    expect(actions.get("setBotModel")).toBeDefined();
    expect(actions.get("signInAgent")).toBeDefined();
    expect(actions.get("machineAdd")).toBeDefined();
    expect(actions.size).toBeGreaterThan(100);
  });

  it("#4093: every action has a tool, or sits on exactly one list that says why not", () => {
    expect(sorted(listed)).toEqual(sorted(actions.keys()));
    expect(listed.length).toBe(new Set(listed).size);
  });

  it("#4093: each action's tool is a Settings tool the engine offers, and each one is used", () => {
    const settingsTools = new Set(SETTINGS_TOOLS.map((tool) => tool.name));
    const offered = new Set(TOOLS.map((tool) => tool.name));
    for (const tool of Object.values(parity.tools)) {
      expect(settingsTools.has(tool), tool).toBe(true);
      expect(offered.has(tool), tool).toBe(true);
    }
    expect(sorted(new Set(Object.values(parity.tools)))).toEqual(sorted(settingsTools));
  });

  it("#4093: every engine tool is a Settings tool or one listed as something else", () => {
    const settingsTools = SETTINGS_TOOLS.map((tool) => tool.name);
    expect(sorted(TOOLS.map((tool) => tool.name))).toEqual(
      sorted([...settingsTools, ...parity.otherTools]),
    );
  });

  it("#4093: only actions the engine doesn't answer are listed as the gateway's", () => {
    for (const action of parity.gateway) expect(action in ANSWERED, action).toBe(false);
    for (const action of [...Object.keys(parity.tools), ...parity.person]) {
      expect(action in ANSWERED, action).toBe(true);
    }
  });

  it("#4093: the not-yet list only gets shorter", () => {
    const main = listOnMain();
    if (main) {
      const before = new Set(main.notYet);
      expect(parity.notYet.filter((action) => !before.has(action))).toEqual([]);
    }
    expect(parity.notYet.length).toBeLessThanOrEqual(NOT_YET_AT_START);
  });
});
