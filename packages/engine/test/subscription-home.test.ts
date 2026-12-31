// A subscription's own folder: made new, private, in the engine's home when a person adds one with
// none; removed with the subscription only while it is empty and still the folder the engine made.
// Anything in it keeps it whole; a folder the person gave, and an agent's own default, are never
// touched; and what became of it stays readable once the subscription is gone.
import { randomUUID } from "node:crypto";
import type * as nodeFs from "node:fs";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  COMMAND_SCOPES,
  subscriptionDeciders,
  type EngineRecord,
  type Payload,
} from "../src/index.ts";
import {
  birthTimesOwn,
  identityOf,
  sameFolder,
  SUBSCRIPTIONS_FOLDER,
  subscriptionEffectHandlers,
} from "../src/subscriptions/home.ts";
import { BEFORE_MADE_HOME, recordPath, testRecord } from "./helpers.ts";

/** Folders under `under` are read as on a file system that keeps no birth time: Node gives 0. */
const noBirth = vi.hoisted(() => ({ under: undefined as string | undefined }));
vi.mock("node:fs", async (actual) => {
  const real = await actual<typeof nodeFs>();
  const blind = <T extends (...args: never[]) => unknown>(stat: T): T =>
    ((...args: Parameters<T>) => {
      const found = stat(...args) as { birthtimeNs?: bigint; birthtimeMs?: number } | undefined;
      const path = String(args[0]);
      if (found === undefined || noBirth.under === undefined || !path.startsWith(noBirth.under))
        return found;
      if (typeof found.birthtimeNs === "bigint") found.birthtimeNs = 0n;
      if (typeof found.birthtimeMs === "number") found.birthtimeMs = 0;
      return found;
    }) as T;
  const lstatSync = blind(real.lstatSync);
  const statSync = blind(real.statSync);
  return { ...real, default: { ...real, lstatSync, statSync }, lstatSync, statSync };
});
const readWithNoBirth = (folder: string) => {
  noBirth.under = folder;
  onTestFinished(() => void (noBirth.under = undefined));
};

const commit = (record: EngineRecord, kind: string, payload: Payload) =>
  record.commit({ id: randomUUID(), kind, payload, at: 5000 });
const refusal = (result: ReturnType<typeof commit>) => result.receipt.error;
const madeId = (result: ReturnType<typeof commit>) => result.receipt.made[0] as string;

/**
 * A record whose subscriptions live in an engine home of their own, and its worker, which runs a
 * removal's cleanup; `beforeCheck` runs where a sign-in under way would be ended, and answers
 * false for one whose program would not end.
 */
function engine(beforeCheck: (id: string) => boolean | void = () => {}) {
  const engineHome = realpathSync(tempDir("engine-home-"));
  const path = recordPath();
  const record = testRecord(path, {
    newId: randomUUID,
    deciders: subscriptionDeciders({ engineHome }),
  });
  const ended: string[] = [];
  const worker = record.startWorker({
    handlers: subscriptionEffectHandlers(engineHome, {
      endSignIn: async (id) => {
        ended.push(id);
        return beforeCheck(id) !== false;
      },
    }),
  });
  const add = (name = "Work") => {
    const result = commit(record, "subscription.add", { agent: "codex", name });
    expect(refusal(result)).toBeNull();
    const id = madeId(result);
    return { id, home: record.view((state) => state.subscription(id))!.home! };
  };
  const remove = async (id: string, more: Payload = {}) => {
    const result = commit(record, "subscription.remove", { subscriptionId: id, ...more });
    await worker.drain();
    return result;
  };
  const removal = (id: string) => {
    const read = record.readers()["subscription.removal"]!({ subscriptionId: id });
    return "value" in read ? (read.value as { outcome: string; home: string }) : read;
  };
  const effects = () => {
    const db = new DatabaseSync(path);
    try {
      return db
        .prepare("SELECT kind, status FROM effects WHERE kind = 'subscription.home.remove'")
        .all()
        .map((row) => ({ ...row }));
    } finally {
      db.close();
    }
  };
  return { engineHome, record, worker, ended, add, remove, removal, effects };
}

describe("a subscription added with no folder", () => {
  it("gets a new folder of its own, private, in the engine's home", () => {
    const e = engine();
    const first = e.add("Work");
    const second = e.add("Side");
    expect(first.home).toBe(join(e.engineHome, SUBSCRIPTIONS_FOLDER, first.id));
    expect(second.home).not.toBe(first.home);
    expect(statSync(first.home).isDirectory()).toBe(true);
    if (process.platform !== "win32") expect(statSync(first.home).mode & 0o777).toBe(0o700);
    expect(e.record.view((state) => state.subscription(first.id))).toMatchObject({
      homeMade: true,
      homeChanged: false,
    });
  });

  it("is refused where the engine has no home, or its subscriptions' folder is a link", () => {
    const bare = testRecord(recordPath(), { deciders: subscriptionDeciders() });
    expect(refusal(commit(bare, "subscription.add", { agent: "codex", name: "Work" }))).toBe(
      "The home is the full path of a folder.",
    );
    const e = engine();
    const elsewhere = realpathSync(tempDir("elsewhere-"));
    symlinkSync(elsewhere, join(e.engineHome, SUBSCRIPTIONS_FOLDER));
    expect(refusal(commit(e.record, "subscription.add", { agent: "codex", name: "Work" }))).toBe(
      "Its folder couldn't be made.",
    );
  });

  it("removed and added again, gets another id and another folder; the old one is never taken up", async () => {
    const e = engine();
    const first = e.add("Work");
    writeFileSync(join(first.home, "auth.json"), "sample");
    await e.remove(first.id);
    const again = e.add("Work");
    expect(again.id).not.toBe(first.id);
    expect(again.home).not.toBe(first.home);
    expect(readFileSync(join(first.home, "auth.json"), "utf8")).toBe("sample");
  });

  it("is confirmed at its own path, in the engine's home", () => {
    const e = engine();
    const { id } = e.add();
    expect(refusal(commit(e.record, "subscription.home.confirm", { subscriptionId: id }))).toBe(
      null,
    );
  });
});

describe("removing a subscription whose folder the engine made", () => {
  it("removes it when it is empty, and says so once the subscription is gone", async () => {
    const e = engine();
    const { id, home } = e.add();
    expect(e.removal(id)).toEqual({ refused: "No subscription was removed under that id." });
    await e.remove(id);
    expect(existsSync(home)).toBe(false);
    expect(e.removal(id)).toMatchObject({ outcome: "deleted", home });
    expect(e.record.view((state) => state.subscription(id))).toBeUndefined();
  });

  it("keeps it whole when anything is in it, its bots moved to the one named", async () => {
    const e = engine();
    const work = e.add("Work");
    const side = e.add("Side");
    const bot = madeId(
      commit(e.record, "bot.create", {
        name: "Ada",
        job: "Helps.",
        agent: "codex",
        subscription: work.id,
      }),
    );
    mkdirSync(join(work.home, "custom"));
    writeFileSync(join(work.home, "custom", "notes.md"), "sample");
    writeFileSync(join(work.home, "auth.json"), "sample");
    expect(refusal(await e.remove(work.id, { moveBotsTo: side.id }))).toBeNull();
    expect(e.removal(work.id)).toMatchObject({
      outcome: "kept",
      reason: "holds-files",
      home: work.home,
    });
    expect(readFileSync(join(work.home, "custom", "notes.md"), "utf8")).toBe("sample");
    expect(readFileSync(join(work.home, "auth.json"), "utf8")).toBe("sample");
    expect(e.record.shell().bots.find((each) => each.id === bot)?.subscription).toBe(side.id);
  });

  it("keeps it whole when a file with a name its agent uses is in it, with no bot to move", async () => {
    const e = engine();
    const { id, home } = e.add();
    writeFileSync(join(home, "config.toml"), "sample");
    expect(refusal(await e.remove(id))).toBeNull();
    expect(e.removal(id)).toMatchObject({ outcome: "kept" });
    expect(readFileSync(join(home, "config.toml"), "utf8")).toBe("sample");
  });

  it("keeps it whole when a link is in it, and never touches what the link leads to", async () => {
    const e = engine();
    const { id, home } = e.add();
    const outside = join(realpathSync(tempDir("outside-")), "target.txt");
    writeFileSync(outside, "untouched");
    symlinkSync(outside, join(home, "shortcut"));
    await e.remove(id);
    expect(e.removal(id)).toMatchObject({ outcome: "kept" });
    expect(readFileSync(outside, "utf8")).toBe("untouched");
    expect(readFileSync(join(home, "shortcut"), "utf8")).toBe("untouched");
  });

  it("keeps what was put at its path in its place: another folder, or a link to one", async () => {
    for (const how of ["replaced", "link"] as const) {
      const e = engine();
      const { id, home } = e.add();
      const aside = join(e.engineHome, "aside");
      renameSync(home, aside);
      if (how === "replaced") mkdirSync(home);
      else symlinkSync(aside, home);
      await e.remove(id);
      expect(e.removal(id), how).toMatchObject({ outcome: "kept", reason: "not-the-folder" });
      expect(existsSync(home), how).toBe(true);
      expect(existsSync(aside), how).toBe(true);
    }
  });

  it("keeps a folder confirmed in its place: a confirm never makes it the engine's to remove", async () => {
    const e = engine();
    const { id, home } = e.add();
    renameSync(home, join(e.engineHome, "aside"));
    mkdirSync(home);
    expect(refusal(commit(e.record, "subscription.home.confirm", { subscriptionId: id }))).toBe(
      null,
    );
    await e.remove(id);
    expect(e.ended).toEqual([id]);
    expect(e.removal(id)).toMatchObject({ outcome: "kept", reason: "not-the-folder" });
    expect(existsSync(home)).toBe(true);
  });

  it("removes its own folder, empty, after a confirm of that same folder", async () => {
    const e = engine();
    const { id, home } = e.add();
    expect(refusal(commit(e.record, "subscription.home.confirm", { subscriptionId: id }))).toBe(
      null,
    );
    await e.remove(id);
    expect(e.removal(id)).toMatchObject({ outcome: "deleted" });
    expect(e.removal(id)).not.toHaveProperty("reason");
    expect(existsSync(home)).toBe(false);
  });

  it("keeps it when what holds it was moved and a link put in its place", async () => {
    const e = engine();
    const { id, home } = e.add();
    const parent = join(e.engineHome, SUBSCRIPTIONS_FOLDER);
    const moved = join(e.engineHome, "moved");
    renameSync(parent, moved);
    symlinkSync(moved, parent);
    await e.remove(id);
    expect(e.removal(id)).toMatchObject({ outcome: "kept" });
    expect(existsSync(join(moved, id))).toBe(true);
    expect(existsSync(home)).toBe(true);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "says it couldn't check a folder it can't reach, and leaves it",
    async () => {
      const e = engine();
      const { id, home } = e.add();
      const parent = join(e.engineHome, SUBSCRIPTIONS_FOLDER);
      chmodSync(parent, 0o000);
      onTestFinished(() => chmodSync(parent, 0o700));
      await e.remove(id);
      chmodSync(parent, 0o700);
      expect(e.removal(id)).toMatchObject({ outcome: "unchecked", reason: "unreachable" });
      expect(existsSync(home)).toBe(true);
    },
  );

  it("says it didn't check the folder when a sign-in's program won't end, and leaves it", async () => {
    const e = engine(() => false);
    const { id, home } = e.add();
    await e.remove(id);
    expect(e.ended).toEqual([id]);
    expect(e.removal(id)).toMatchObject({ outcome: "unchecked", reason: "unreachable" });
    expect(existsSync(home)).toBe(true);
  });

  for (const when of ["it was made", "it is removed"] as const) {
    it(`keeps it, empty, where the system gives no birth time when ${when}: it can't be proven the one made`, async () => {
      const e = engine();
      if (when === "it was made") readWithNoBirth(e.engineHome);
      const { id, home } = e.add();
      if (when === "it is removed") readWithNoBirth(e.engineHome);
      await e.remove(id);
      expect(e.removal(id)).toMatchObject({ outcome: "kept", reason: "not-the-folder" });
      expect(existsSync(home)).toBe(true);
    });
  }

  it("keeps it, empty, when its identity was kept with no birth time", async () => {
    const e = engine();
    const { id, home } = e.add();
    const [handler] = Object.values(subscriptionEffectHandlers(e.engineHome));
    const report = await handler!({
      payload: { subscriptionId: id, home, made: `${statSync(home, { bigint: true }).ino}:0` },
    } as never);
    expect(report!.payload).toMatchObject({ end: "kept", reason: "not-the-folder" });
    expect(existsSync(home)).toBe(true);
  });

  it("ends a sign-in under way first; a file it leaves keeps the folder", async () => {
    let home = "";
    const e = engine(() => writeFileSync(join(home, "auth.json"), "sample"));
    const added = e.add();
    home = added.home;
    await e.remove(added.id);
    expect(e.ended).toEqual([added.id]);
    expect(e.removal(added.id)).toMatchObject({ outcome: "kept" });
    expect(readFileSync(join(home, "auth.json"), "utf8")).toBe("sample");
  });

  it("is cleaned up once: a second removal is refused, and the cleanup run again changes nothing", async () => {
    const e = engine();
    const { id, home } = e.add();
    await e.remove(id);
    expect(refusal(await e.remove(id))).toBe("That subscription does not exist.");
    expect(e.effects()).toEqual([{ kind: "subscription.home.remove", status: "succeeded" }]);
    // The cleanup again, as a restart might run it: the record keeps what it said first.
    const [handler] = Object.values(subscriptionEffectHandlers(e.engineHome));
    const report = await handler!({
      payload: { subscriptionId: id, home, made: "1:0" },
    } as never);
    expect(refusal(commit(e.record, report!.kind, report!.payload))).toBeNull();
    expect(e.removal(id)).toMatchObject({ outcome: "deleted" });
  });
});

describe("which folder this is: its inode and its birth time", () => {
  const read = (ino: bigint, birthtimeNs: bigint, ctimeNs: bigint) =>
    ({ ino, birthtimeNs, ctimeNs }) as BigIntStats;

  it("keeps a birth time equal to the change time only where it is known to be the folder's own", () => {
    expect(identityOf(read(5n, 10n, 10n), true)).toBe("5:10");
    expect(identityOf(read(5n, 10n, 10n), false)).toBe("5:0");
    for (const own of [true, false]) {
      expect(identityOf(read(5n, 10n, 12n), own), String(own)).toBe("5:10");
      expect(identityOf(read(5n, 0n, 12n), own), String(own)).toBe("5:0");
    }
  });

  it("knows birth times are a folder's own on a Mac, and on Linux once /proc shows one apart from its change time", () => {
    const proc = (birthtimeNs: bigint, ctimeNs: bigint) => () => ({ birthtimeNs, ctimeNs });
    const unread = () => {
      throw new Error("ENOENT");
    };
    expect(birthTimesOwn("darwin", unread)).toBe(true);
    // Read with statx: none kept for /proc, so 0 against its change time.
    expect(birthTimesOwn("linux", proc(0n, 5n))).toBe(true);
    expect(birthTimesOwn("linux", proc(3n, 5n))).toBe(true);
    // The change time in its place, as where statx can't be used: nothing is proven.
    expect(birthTimesOwn("linux", proc(5n, 5n))).toBe(false);
    expect(birthTimesOwn("linux", unread)).toBe(false);
    for (const platform of ["win32", "freebsd"] as const) {
      expect(birthTimesOwn(platform, proc(0n, 5n)), platform).toBe(false);
    }
  });

  it("is the same folder only on the same inode and a birth time known and the same", () => {
    expect(sameFolder("5:10", read(5n, 10n, 99n))).toBe(true);
    // Kept with its device in front, as one once was.
    expect(sameFolder("7:5:10", read(5n, 10n, 99n))).toBe(true);
    expect(sameFolder("5:10", read(5n, 11n, 99n))).toBe(false);
    expect(sameFolder("6:10", read(5n, 10n, 99n))).toBe(false);
    // No birth time, kept or read: nothing proves it the same.
    expect(sameFolder("5:0", read(5n, 10n, 99n))).toBe(false);
    expect(sameFolder("5:0", read(5n, 0n, 99n))).toBe(false);
    expect(sameFolder("5:10", read(5n, 0n, 99n))).toBe(false);
  });
});

describe("confirming the same folder again", () => {
  /**
   * A record whose folders' birth times are their own unless `own` is false (as on a Mac, or on
   * Linux with statx), or as this system's are with `system`, which a restart opens again.
   */
  function confirming(own: boolean | "system" = true) {
    const engineHome = realpathSync(tempDir("engine-home-"));
    const path = recordPath();
    const open = () =>
      testRecord(path, {
        newId: randomUUID,
        deciders: subscriptionDeciders({
          engineHome,
          ...(own === "system" ? {} : { birthTimesOwn: own }),
        }),
      });
    let record = open();
    /** Models seen for it, as a look saves them. */
    const seeModels = (id: string) => {
      const models = [{ id: "alpha-model", name: "Alpha" }];
      const result = commit(record, "subscription.models", { subscriptionId: id, models });
      expect(refusal(result)).toBeNull();
    };
    /** A subscription on `home`, or on its own folder given none, with models seen. */
    const add = (home?: string) => {
      const result = commit(record, "subscription.add", { agent: "codex", name: "Work", home });
      expect(refusal(result)).toBeNull();
      const id = madeId(result);
      seeModels(id);
      return { id, home: record.view((state) => state.subscription(id))!.home! };
    };
    const confirm = (id: string) => {
      const result = commit(record, "subscription.home.confirm", { subscriptionId: id });
      expect(refusal(result)).toBeNull();
      return result.events.map((event) => event.kind);
    };
    const kept = (id: string) => ({
      identity: record.view((state) => state.subscription(id))!.homeIdentity,
      models: record.view((state) => state.subscriptionState(id)?.models ?? null),
    });
    const raw = (sql: string, ...values: string[]) => {
      const db = new DatabaseSync(path);
      try {
        db.prepare(sql).run(...values);
      } finally {
        db.close();
      }
    };
    const restart = () => {
      record.close();
      record = open();
    };
    return { add, seeModels, confirm, kept, raw, restart };
  }
  /** Its inode and birth time as the system gives them. */
  const real = (home: string) => {
    const found = statSync(home, { bigint: true });
    return `${found.ino}:${found.birthtimeNs}`;
  };
  const folders = [
    ["its own folder", () => undefined],
    ["a folder the person gave", () => realpathSync(tempDir("given-"))],
  ] as const;

  for (const [what, folder] of folders) {
    it(`keeps its identity and its models after files are written in ${what}, a restart included`, () => {
      const c = confirming();
      const { id, home } = c.add(folder());
      expect(c.confirm(id)).toEqual(["subscription.home.confirmed"]);
      const before = c.kept(id);
      expect(before.identity).toBe(real(home));
      expect(before.models).toContain("alpha-model");

      writeFileSync(join(home, "auth.json"), "sample");
      expect(c.confirm(id)).toEqual(["subscription.home.confirmed"]);
      expect(c.kept(id)).toEqual(before);
      c.restart();
      mkdirSync(join(home, "sessions"));
      expect(c.confirm(id)).toEqual(["subscription.home.confirmed"]);
      expect(c.kept(id)).toEqual(before);
    });

    it(`reads ${what} kept with the same inode and another birth time, or none, as another folder`, () => {
      const c = confirming();
      const { id, home } = c.add(folder());
      const [ino, birth] = real(home).split(":");
      for (const other of [`${ino}:${BigInt(birth!) + 1n}`, `${ino}:0`]) {
        c.raw("UPDATE subscriptions SET home_identity = ? WHERE id = ?", other, id);
        c.restart();
        c.confirm(id);
        expect(c.kept(id), other).toEqual({ identity: real(home), models: null });
        c.seeModels(id);
      }
    });
  }

  // Real folders on Linux, read as the engine reads them there, where a new folder's birth time is
  // often its change time until something is written in it.
  for (const [what, folder] of folders) {
    it.runIf(process.platform === "linux")(
      `on Linux, keeps the identity and models of ${what} after files are written in it, a restart included`,
      () => {
        expect(birthTimesOwn()).toBe(true);
        const c = confirming("system");
        const { id, home } = c.add(folder());
        const before = c.kept(id);
        expect(before.identity).toBe(real(home));
        writeFileSync(join(home, "auth.json"), "sample");
        expect(c.confirm(id)).toEqual(["subscription.home.confirmed"]);
        expect(c.kept(id)).toEqual(before);
        c.restart();
        mkdirSync(join(home, "sessions"));
        expect(c.confirm(id)).toEqual(["subscription.home.confirmed"]);
        expect(c.kept(id)).toEqual(before);
        expect(before.models).toContain("alpha-model");
      },
    );
  }

  it("keeps an identity kept with its device in front when it is the same folder", () => {
    const c = confirming();
    const { id, home } = c.add(realpathSync(tempDir("given-")));
    c.raw("UPDATE subscriptions SET home_identity = ? WHERE id = ?", `7:${real(home)}`, id);
    c.restart();
    expect(c.confirm(id)).toEqual(["subscription.home.confirmed"]);
    expect(c.kept(id)).toMatchObject({ identity: `7:${real(home)}` });
    expect(c.kept(id).models).toContain("alpha-model");
  });

  it("where the system keeps no birth time, keeps the inode alone, as it did, whatever is written in it", () => {
    const c = confirming();
    const given = realpathSync(tempDir("given-"));
    readWithNoBirth(given);
    const { id } = c.add(given);
    const before = c.kept(id);
    expect(before.identity).toBe(`${statSync(given, { bigint: true }).ino}:0`);
    writeFileSync(join(given, "auth.json"), "sample");
    c.restart();
    expect(c.confirm(id)).toEqual(["subscription.home.confirmed"]);
    expect(c.kept(id)).toEqual(before);
  });
});

describe("removing a subscription whose folder the person gave", () => {
  it("never touches it, and says it stays", async () => {
    const e = engine();
    const given = realpathSync(tempDir("given-"));
    const id = madeId(
      commit(e.record, "subscription.add", { agent: "codex", name: "Mine", home: given }),
    );
    await e.remove(id);
    expect(e.effects()).toEqual([]);
    expect(e.removal(id)).toMatchObject({ outcome: "given", home: given });
    expect(existsSync(given)).toBe(true);
  });

  it("#6327: a kept folder inside the person's own is told of in short, and stays whole in the record", async () => {
    const own = realpathSync(tempDir("person-"));
    vi.stubEnv("HOME", own);
    vi.stubEnv("USERPROFILE", own);
    onTestFinished(() => void vi.unstubAllEnvs());
    const e = engine();
    const given = join(own, "work-account");
    mkdirSync(given);
    const id = madeId(
      commit(e.record, "subscription.add", { agent: "codex", name: "Mine", home: given }),
    );
    await e.remove(id);
    const sign = process.platform === "win32" ? "%USERPROFILE%" : "~";
    expect(e.removal(id)).toMatchObject({ outcome: "given", home: join(sign, "work-account") });
    expect(e.record.view((state) => state.subscriptionRemoval(id))?.home).toBe(given);
    expect(existsSync(given)).toBe(true);
  });

  it("never removes an agent's own default", async () => {
    const e = engine();
    expect(refusal(await e.remove("codex"))).not.toBeNull();
    expect(e.effects()).toEqual([]);
  });

  it("takes no report of how a cleanup ended from a client", () => {
    // Only the engine's worker reports it: the kind has no scope a client could hold.
    expect(Object.hasOwn(COMMAND_SCOPES, "subscription.home.cleaned")).toBe(false);
    expect(Object.hasOwn(COMMAND_SCOPES, "subscription.remove")).toBe(true);
  });
});

describe("migration 36", () => {
  it("keeps every subscription, each one's folder its person's, and starts no removal record", () => {
    const path = recordPath();
    testRecord(path).close();
    const given = realpathSync(tempDir("given-"));
    const db = new DatabaseSync(path);
    db.exec(`
      ${BEFORE_MADE_HOME}
      INSERT INTO subscriptions (id, agent, name, home, home_identity, created_at)
        VALUES ('w', 'codex', 'Work', '${given}', NULL, 1);
      UPDATE meta SET value = '35' WHERE key = 'schema_version';
    `);
    const before = db.prepare("SELECT * FROM subscriptions").all();
    db.close();

    testRecord(path).close();
    const after = new DatabaseSync(path);
    onTestFinished(() => after.close());
    expect(after.prepare("SELECT * FROM subscriptions").all()).toEqual(
      before.map((row) => ({ ...row, home_made: 0, made_identity: null })),
    );
    expect(after.prepare("SELECT count(*) AS n FROM subscription_removals").get()).toEqual({
      n: 0,
    });
    expect(() =>
      after
        .prepare(
          `INSERT INTO subscription_removals (subscription_id, agent, name, home, outcome, removed_at)
           VALUES ('x', 'codex', 'X', '/x', 'erased', 1)`,
        )
        .run(),
    ).toThrow();
  });
});
