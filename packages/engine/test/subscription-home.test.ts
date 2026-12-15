// A subscription's own folder: made new, private, in the engine's home when a person adds one with
// none; removed with the subscription only while it is empty and still the folder the engine made.
// Anything in it keeps it whole; a folder the person gave, and an agent's own default, are never
// touched; and what became of it stays readable once the subscription is gone.
import { randomUUID } from "node:crypto";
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
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  COMMAND_SCOPES,
  subscriptionDeciders,
  type EngineRecord,
  type Payload,
} from "../src/index.ts";
import { SUBSCRIPTIONS_FOLDER, subscriptionEffectHandlers } from "../src/subscriptions/home.ts";
import { BEFORE_MADE_HOME, recordPath, testRecord } from "./helpers.ts";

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
