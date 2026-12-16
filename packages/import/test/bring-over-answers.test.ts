// What the app's bring-over panel reads from a home: each bot's model, why a home can't be read,
// whether a folder the person chose is a home, and a store a newer OpenClaw wrote.
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { MAX_SETTINGS_BYTES } from "../src/config.ts";
import {
  chosenHomeKind,
  readHermesHome,
  readOpenClawHome,
  whyCantReadHermesHome,
  whyCantReadOpenClawHome,
} from "../src/index.ts";
import { makeHermesHome } from "./hermes/make-hermes-home.ts";
import { all, holdAlone, makeAgentDatabase, makeHome, write } from "./make-home.ts";

const AGENT_DB = "agents/main/agent/openclaw-agent.sqlite";

/** Makes `folder` one that can't be listed until the returned function puts it back. */
function unlistable(folder: string): () => void {
  if (process.platform === "win32") return holdAlone(folder);
  chmodSync(folder, 0o300);
  return () => chmodSync(folder, 0o700);
}

/** A home whose settings file holds `settings` as written, with bot `main`'s chats. */
function homeWith(settings: string): string {
  const dir = tempDir("oc-answers-");
  write(join(dir, "openclaw.json"), settings);
  makeAgentDatabase(join(dir, AGENT_DB));
  return dir;
}

/** A folder made for the test, as the system resolves it: no link on the way to it. */
const realTemp = (prefix: string) => realpathSync(tempDir(prefix));

const models = (bots: { id: string; model?: string }[]) =>
  Object.fromEntries(bots.map((bot) => [bot.id, bot.model]));

describe("a bot's model", () => {
  it("is the one OpenClaw's settings name for it, and none when they name none", () => {
    const made = makeHome();
    expect(models(readOpenClawHome(made.dir).bots)).toEqual({
      main: undefined,
      research: "openai/gpt-5.5",
    });
    expect("model" in (readOpenClawHome(made.dir).bots[0] ?? {})).toBe(false);
  });

  it("is an entry's `primary`, else the defaults' model, in either form", () => {
    const dir = homeWith(
      JSON.stringify({
        agents: {
          defaults: { model: { primary: "anthropic/claude-opus-4-6", fallbacks: ["other/x"] } },
          entries: {
            main: {},
            helper: { model: { primary: " openai/gpt-5.5 " } },
            blank: { model: "  " },
            named: { model: "anthropic/claude-sonnet-4-6" },
          },
        },
      }),
    );
    expect(models(readOpenClawHome(dir).bots)).toEqual({
      main: "anthropic/claude-opus-4-6",
      helper: "openai/gpt-5.5",
      blank: "anthropic/claude-opus-4-6",
      named: "anthropic/claude-sonnet-4-6",
    });
  });

  it("is a Hermes profile's `model`, or its `default`, and none from a `model` naming no id", () => {
    const made = makeHermesHome();
    write(
      join(made.coder, "config.yaml"),
      "model:\n  default: anthropic/claude-sonnet-4-6\n  provider: anthropic\n",
    );
    write(join(made.writer, "config.yaml"), "model: openai/gpt-5.5\n");
    // The root profile's `model` holds only a key: no model, and the key is never read.
    const home = readHermesHome(made.dir);
    expect(models(home.bots)).toEqual({
      default: undefined,
      coder: "anthropic/claude-sonnet-4-6",
      writer: "openai/gpt-5.5",
    });
    expect(JSON.stringify(home)).not.toContain("config-key");
  });
});

describe("why a home can't be read", () => {
  it("is nothing for a home that can be", () => {
    expect(whyCantReadOpenClawHome(makeHome().dir)).toBeUndefined();
    expect(whyCantReadHermesHome(makeHermesHome().dir)).toBeUndefined();
  });

  it("is `folder` when its folder can't be listed or is gone", () => {
    const dir = homeWith("{}");
    expect(whyCantReadOpenClawHome(join(dir, "gone"))).toBe("folder");
    expect(whyCantReadHermesHome(join(dir, "gone"))).toBe("folder");
    const hermes = makeHermesHome().dir;
    // Searchable, not listable: on Windows, held by another program that shares nothing.
    const restore = [dir, hermes].map((folder) => unlistable(folder));
    try {
      expect(whyCantReadOpenClawHome(dir)).toBe("folder");
      expect(whyCantReadHermesHome(hermes)).toBe("folder");
    } finally {
      for (const each of restore) each();
    }
  });

  it("is `settings` when OpenClaw's settings are not JSON5, too large or not a plain file", () => {
    expect(whyCantReadOpenClawHome(homeWith("{ not json5 at all"))).toBe("settings");
    const large = `{ agents: {} }${" ".repeat(MAX_SETTINGS_BYTES)}`;
    expect(whyCantReadOpenClawHome(homeWith(large))).toBe("settings");
    const folder = homeWith("{}");
    rmSync(join(folder, "openclaw.json"));
    mkdirSync(join(folder, "openclaw.json"));
    expect(whyCantReadOpenClawHome(folder)).toBe("settings");
  });

  it("is `settings` when a Hermes profile's settings can't be read", () => {
    const made = makeHermesHome();
    write(join(made.coder, "config.yaml"), "skills: [unclosed\n");
    expect(whyCantReadHermesHome(made.dir)).toBe("settings");
  });
});

describe("a folder the person chooses", () => {
  it("is an OpenClaw home with `openclaw.json`, or a Hermes home with `config.yaml` or `state.db`", () => {
    const root = realTemp("chosen-");
    write(join(root, "claw/openclaw.json"), "{}");
    write(join(root, "hermes/config.yaml"), "model: openai/gpt-5.5\n");
    write(join(root, "hermes-db/state.db"), "");
    write(join(root, "both/openclaw.json"), "{}");
    write(join(root, "both/config.yaml"), "");
    expect(chosenHomeKind(join(root, "claw"), [])).toBe("openclaw");
    expect(chosenHomeKind(join(root, "hermes"), [])).toBe("hermes");
    expect(chosenHomeKind(join(root, "hermes-db"), [])).toBe("hermes");
    expect(chosenHomeKind(join(root, "both"), [])).toBe("openclaw");
  });

  it("is refused through a link on the way, as not a home, as a file, or gone, naming a link and gone", () => {
    const root = realTemp("chosen-");
    write(join(root, "real/claw/openclaw.json"), "{}");
    symlinkSync(join(root, "real"), join(root, "via"));
    symlinkSync(join(root, "real/claw"), join(root, "last"));
    write(join(root, "plain/notes.md"), "");
    write(join(root, "settings-folder/openclaw.json/inside"), "");
    expect(chosenHomeKind(join(root, "real/claw"), [])).toBe("openclaw");
    expect(chosenHomeKind(join(root, "via/claw"), [])).toBe("link");
    expect(chosenHomeKind(join(root, "last"), [])).toBe("link");
    expect(chosenHomeKind(join(root, "plain"), [])).toBeUndefined();
    expect(chosenHomeKind(join(root, "settings-folder"), [])).toBeUndefined();
    expect(chosenHomeKind(join(root, "plain/notes.md"), [])).toBeUndefined();
    expect(chosenHomeKind(join(root, "gone"), [])).toBe("missing");
  });
});

describe("a chosen folder the caller keeps out", () => {
  it("is refused when it is one of them or inside one, as the system resolves them", () => {
    const root = realTemp("chosen-");
    write(join(root, "engine/config.yaml"), "");
    write(join(root, "engine/bots/a/openclaw.json"), "{}");
    write(join(root, "engine-other/config.yaml"), "");
    symlinkSync(join(root, "engine"), join(root, "engine-link"));
    const keepOut = [join(root, "engine-link")];
    expect(chosenHomeKind(join(root, "engine"), keepOut)).toBeUndefined();
    expect(chosenHomeKind(join(root, "engine/bots/a"), keepOut)).toBeUndefined();
    // A folder whose name only starts the same is not inside it.
    expect(chosenHomeKind(join(root, "engine-other"), keepOut)).toBe("hermes");
    expect(chosenHomeKind(join(root, "engine/bots/a"), [])).toBe("openclaw");
  });
});

describe("a bot's database a newer OpenClaw wrote", () => {
  /** Bot `main`'s database at a newer schema, changed by `sql`. */
  const newer = (sql: string) => {
    const dir = homeWith(JSON.stringify({ agents: { entries: { main: {} } } }));
    const path = join(dir, AGENT_DB);
    rmSync(path);
    makeAgentDatabase(path, 48);
    const writer = new DatabaseSync(path);
    writer.exec(sql);
    writer.close();
    return readOpenClawHome(dir);
  };

  it("counts under `storesFromNewer`, not `unreadableStores`, when a column it reads is gone", () => {
    const home = newer("ALTER TABLE session_windows DROP COLUMN created_at;");
    const left = home.summary.each[0]?.left;
    expect(left?.storesFromNewer).toBe(1);
    expect(left?.unreadableStores).toBe(0);
  });

  it("is not counted at all when it still has every column the reader reads", async () => {
    const home = newer("ALTER TABLE session_nodes ADD COLUMN later_field TEXT;");
    const left = home.summary.each[0]?.left;
    expect(left?.storesFromNewer).toBe(0);
    expect(left?.unreadableStores).toBe(0);
    const chats = home.bots[0]?.chats ?? [];
    expect(chats.length).toBeGreaterThan(0);
    expect((await all(chats[0]!.messages())).length).toBeGreaterThan(0);
  });

  it("is still `unreadableStores` when it can't be opened for another reason", () => {
    const dir = homeWith(JSON.stringify({ agents: { entries: { main: {} } } }));
    rmSync(join(dir, AGENT_DB));
    mkdirSync(join(dir, AGENT_DB));
    const left = readOpenClawHome(dir).summary.each[0]?.left;
    expect(left?.unreadableStores).toBe(1);
    expect(left?.storesFromNewer).toBe(0);
  });
});
