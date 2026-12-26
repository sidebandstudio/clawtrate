// A home that bots came from before is known again by every path to it, on a disk that ignores
// capitals: a stand-in here, as in packages/import/test/caseless-disk.ts.
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, renameSync } from "node:fs";
import type * as Fs from "node:fs";
import { basename, dirname, join } from "node:path";
import type * as Sqlite from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { makeHermesHome } from "../../import/test/hermes/make-hermes-home.ts";
import { makeHome } from "../../import/test/make-home.ts";
import { homeIds, readOpenClawHome } from "@clawtrate/import";
import { startEngine, type ImportFrom, type ImportRow } from "../src/index.ts";
import { sourcesOf } from "../src/import/known-homes.ts";
import type { StateView } from "../src/types.ts";
import { owner, SECRET } from "./socket.ts";

const disk = vi.hoisted(() => ({
  folders: [] as string[],
  /** Whether it gives a folder's own name for a path in other capitals. */
  givesNames: true,
  /** A folder it gives another path for altogether, and that path. */
  gives: undefined as [folder: string, path: string] | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const { caselessFs } = await import("../../import/test/caseless-disk.ts");
  const mocked = caselessFs(await importOriginal<typeof Fs>(), disk.folders);
  const { native } = mocked.realpathSync;
  mocked.realpathSync.native = ((path: string) => {
    const real = disk.givesNames ? native(path) : mocked.realpathSync(path);
    const [folder, other] = disk.gives ?? [];
    return folder !== undefined && real.startsWith(folder)
      ? other + real.slice(folder.length)
      : real;
  }) as typeof native;
  return mocked;
});
vi.mock("node:sqlite", async (importOriginal) => {
  const { caselessSqlite } = await import("../../import/test/caseless-disk.ts");
  const fs = await vi.importActual<typeof Fs>("node:fs");
  return caselessSqlite(fs, await importOriginal<typeof Sqlite>(), disk.folders);
});
beforeEach(() => {
  disk.folders.splice(0);
  disk.givesNames = true;
  disk.gives = undefined;
});

const inCapitals = (path: string) => join(dirname(path), basename(path).toUpperCase());

/** Brings every bot over into the engine at `home`, from the one home there is or the one at `path`. */
async function bringOver(home: string, importFrom: ImportFrom, path?: string): Promise<ImportRow> {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    importFrom,
  });
  try {
    const peer = await owner(engine.port);
    const ask = async (t: "read" | "command", kind: string, payload: object): Promise<unknown> => {
      // A command's id is its own for good: a second engine at this home knows the first one's.
      const id = `ask-${randomUUID()}`;
      peer.send({ t, id, kind, payload });
      for (;;) {
        const frame = await peer.next();
        if (frame.id !== id) continue;
        expect(frame).toMatchObject({ ok: true });
        return t === "command" ? frame.made : frame.value;
      }
    };
    const at = path === undefined ? {} : { path };
    const { homes } = (await ask("read", "import.homes", at)) as { homes: { id: string }[] };
    expect(homes).toHaveLength(1);
    const from = { home: homes[0]!.id, ...at };
    const { bots } = (await ask("read", "import.preview", from)) as { bots: { source: string }[] };
    const [importId] = (await ask("command", "import.start", {
      ...from,
      bots: bots.map((bot) => bot.source),
      agent: "codex",
    })) as string[];
    return await vi.waitFor(
      async () => {
        const row = (await ask("read", "import.result", { importId })) as ImportRow;
        expect(row.status).toBe("done");
        return row;
      },
      { timeout: 10_000, interval: 20 },
    );
  } finally {
    await engine.close();
  }
}

const made = (row: ImportRow) => row.bots.map(({ source, botId }) => ({ source, botId }));
/** What a run that finds everything here already brings. */
const nothingNew = (row: ImportRow) =>
  row.bots.map((bot) => [bot.made, bot.came.chats, bot.came.schedules, bot.came.messages]);

const products = {
  OpenClaw() {
    const home = makeHome();
    const dir = join(home.root, ".openclaw");
    renameSync(home.dir, dir);
    return { root: realpathSync(home.root), name: ".openclaw", setting: "OPENCLAW_STATE_DIR" };
  },
  Hermes() {
    const { root } = makeHermesHome();
    return { root: realpathSync(root), name: ".hermes", setting: "HERMES_HOME" };
  },
};

it("#2112: each bot and routine keeps the id it is recorded under, and a new one takes its home's", () => {
  const { root, dir } = makeHome();
  disk.folders.push(root);
  const typed = inCapitals(dir);
  const home = readOpenClawHome(dir, { home: root });
  const [first, own] = homeIds(typed, []) as [string, string];
  const routine = home.schedules[0]!;
  const job = `schedule:${routine.source.agent ?? ""}:${routine.source.job ?? ""}`;
  /** What a record that knows these sources gives. */
  const sources = (known: string[]) =>
    sourcesOf(
      {
        hasSourceOf: (start: string) => known.some((each) => each.startsWith(start)),
        botOfSource: (source: string) => (known.includes(source) ? "bot" : undefined),
        checkInOfSource: () => undefined,
        checkInSourceRemoved: (source: string) => known.includes(source),
      } as unknown as StateView,
      "openclaw",
      home,
      [typed],
    );
  const [main, research] = home.bots.map((bot) => bot.id) as [string, string];
  const both = sources([`openclaw:${own}:${main}`, `openclaw:${first}:${research}`]);
  expect(both.bots.get(main)).toBe(`openclaw:${own}:${main}`);
  expect(both.bots.get(research)).toBe(`openclaw:${first}:${research}`);
  const one = sources([`openclaw:${first}:${research}`, `openclaw:${own}:${job}`]);
  expect(one.bots.get(main)).toBe(`openclaw:${first}:${main}`);
  expect(one.schedules.get(routine)).toBe(`openclaw:${own}:${job}`);
  expect(sources([]).bots.get(main)).toBe(`openclaw:${own}:${main}`);
});

describe.each(["OpenClaw", "Hermes"] as const)("a home of %s brought over before", (product) => {
  /** The home, by its own path and in capitals; a person's folder with none; and an engine. */
  const start = () => {
    const { root, name, setting } = products[product]();
    disk.folders.push(root);
    const nobody = join(tempDir("nobody-"), "home");
    mkdirSync(nobody);
    const dir = join(root, name);
    return {
      engine: join(tempDir("known-homes-"), "engine"),
      dir,
      capitals: inCapitals(dir),
      /** Found under the person's own folder. */
      listed: { home: root, env: {} },
      /** Found by the setting alone. */
      set: (path: string) => ({ home: nobody, env: { [setting]: path } }),
      both: (path: string) => ({ home: root, env: { [setting]: path } }),
      none: { home: nobody, env: {} },
    };
  };
  const again = (first: ImportRow, second: ImportRow) => {
    expect(first.bots.length).toBeGreaterThan(1);
    expect(first.bots.every((bot) => bot.made === true)).toBe(true);
    expect(made(second)).toEqual(made(first));
    expect(nothingNew(second)).toEqual(
      first.bots.map(() => [undefined, undefined, undefined, undefined]),
    );
  };

  it("#2112: is known by a path in other capitals, chosen or set", async () => {
    const e = start();
    const first = await bringOver(e.engine, e.listed);
    again(first, await bringOver(e.engine, e.none, e.capitals));
    again(first, await bringOver(e.engine, e.set(e.capitals)));
    again(first, await bringOver(e.engine, e.both(e.capitals)));
  });

  it("#2112: is known from a chosen folder when it came by the setting's capitals", async () => {
    const e = start();
    disk.givesNames = false;
    const first = await bringOver(e.engine, e.set(e.capitals));
    disk.givesNames = true;
    again(first, await bringOver(e.engine, e.set(e.capitals), e.dir));
  });

  it("#2112: is known by its path, whatever other path the disk gives for it", async () => {
    const e = start();
    const top = dirname(e.dir);
    disk.gives = [top, join(tempDir("one-"), "share")];
    const first = await bringOver(e.engine, e.set(e.dir));
    disk.gives = [top, join(tempDir("two-"), "share")];
    again(first, await bringOver(e.engine, e.set(e.dir)));
    disk.gives = undefined;
    again(first, await bringOver(e.engine, e.set(e.dir)));
  });

  it("#2112: comes over from a chosen folder when the person's own can't be listed", async () => {
    const e = start();
    const gone = { home: join(tempDir("nobody-"), "gone"), env: {} };
    const first = await bringOver(e.engine, gone, e.dir);
    again(first, await bringOver(e.engine, gone, e.dir));
  });

  it("#2112: keeps its record when that was made from the setting's capitals", async () => {
    const e = start();
    disk.givesNames = false;
    const first = await bringOver(e.engine, e.set(e.capitals));
    disk.givesNames = true;
    again(first, await bringOver(e.engine, e.both(e.capitals)));
  });

  it("#2112: keeps its record when the same path is chosen again, whatever capitals that has", async () => {
    const e = start();
    disk.givesNames = false;
    const first = await bringOver(e.engine, e.none, e.capitals);
    disk.givesNames = true;
    again(first, await bringOver(e.engine, e.none, e.capitals));
  });
});
