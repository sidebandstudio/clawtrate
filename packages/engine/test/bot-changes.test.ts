// Who changed a bot's instructions, and the rest of what it goes by, on a shared engine (#3617): what
// the record keeps of it, what the bot's page is answered, and the one line the owner is sent in a
// chat. What is found changed in the bot's folder is in `bot-changes.windows.test.ts`.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { keepChanges, lookAt } from "../src/bots/changes.ts";
import { removedBots } from "../src/bots/deleted.ts";
import { createBot } from "../src/bots/index.ts";
import type { From } from "../src/turns/speaker.ts";
import { commandScope, READ_SCOPES } from "../src/wire/scopes.ts";
import { DEVICE, engine, instructs, KITS, ME, OWNERS, skill, THEOS } from "./changed-bots.ts";
import { addDevice, addPerson } from "./helpers.ts";
import type { Frame, Peer } from "./socket.ts";

it("#3617: the owner sees who last changed a bot's instructions, and each other part", async () => {
  const e = await engine();
  await instructs(e, e.me, "Be brief.");
  await instructs(e, e.kit, "Be kind.");
  await skill(e, e.kit, "invoices");
  await e.ask(e.me, "call", "bot.memory.add", { scope: "bot", text: "Likes tea." });
  await e.ask(e.kit, "command", "bot.update", { rules: { deny: ["web"] } });
  await e.ask(e.me, "command", "bot.update", { permissions: "full" });
  await e.ask(e.kit, "call", "bot.skill.remove", { name: "invoices" });
  const shown = await e.changes(e.me);
  expect(shown).toEqual([
    { what: "skill", name: "invoices", removed: true, by: { name: "kit" }, at: expect.any(Number) },
    { what: "asking", by: ME, at: expect.any(Number) },
    { what: "rules", by: { name: "kit" }, at: expect.any(Number) },
    { what: "memory", by: ME, at: expect.any(Number) },
    { what: "instructions", by: { name: "kit" }, at: expect.any(Number) },
  ]);
  // Also on a device the owner marked, and nowhere else.
  expect(await e.changes(e.marked)).toEqual(shown);
  expect(await e.changes(e.kit)).toEqual([]);
  expect(await e.changes(e.nobody)).toEqual([]);
});

it("#3617: only the owner is told who else can change a bot, a Member never among them", async () => {
  const e = await engine();
  addPerson(e.db, "sam", "member");
  addPerson(e.db, "noor", "owner");
  const who = (peer: Peer) => e.ask(peer, "read", "bots.changers", {});
  const both = [
    { name: "kit", role: "manager" },
    { name: "theo", role: "manager" },
    { name: "noor", role: "owner" },
  ];
  expect(await who(e.me)).toEqual(both);
  expect(await who(e.marked)).toEqual(both);
  expect(await who(e.kit)).toEqual([]);
  expect(await who(e.nobody)).toEqual([]);
});

it("#3617: who changed a bot goes when the bot is deleted for good", async () => {
  const e = await engine();
  await instructs(e, e.kit, "Be kind.");
  expect(e.db.prepare("SELECT COUNT(*) AS n FROM bot_changes").get()).toEqual({ n: 1 });
  expect(e.record.lastLook(e.otto)).toBeDefined();
  e.db.prepare("UPDATE bots SET status = 'removed' WHERE id = ?").run(e.otto);
  e.commit("bot.settle", { botId: e.otto, work: "purge", ok: true });
  expect(e.db.prepare("SELECT COUNT(*) AS n FROM bot_changes").get()).toEqual({ n: 0 });
  expect(e.record.lastLook(e.otto)).toBeUndefined();
});

it("#3617: a deleted bot is a change of the instructions of the others in its bot teams, from who deleted it, its folder kept or not", async () => {
  const e = await engine();
  const [ada, bea, cy] = [e.bot("Ada"), e.bot("Bea"), e.bot("Cy")];
  const members = [e.otto, ada, bea, cy].map((botId) => ({ botId, role: "" }));
  e.commit("botTeam.create", { name: "Trip", goal: null, leadBotId: ada, members }, OWNERS);
  const last = async (botId: string) =>
    (await e.ask(e.me, "read", "bot.changes", { botId })) as Frame[];
  // The lead alone is told of the others: Kit deletes one of them, and keeps its folder.
  await e.deletes(cy, KITS);
  const kits = { what: "instructions", by: { name: "kit" } };
  expect(await last(ada)).toMatchObject([kits]);
  expect(await last(bea)).toMatchObject([{ what: "instructions", by: ME }]);
  // Each of them is told who leads.
  await e.deletes(ada, THEOS);
  const theos = { what: "instructions", by: { name: "theo" } };
  for (const botId of [e.otto, bea]) expect(await last(botId)).toMatchObject([theos]);
  const { line } = e.begins(OWNERS);
  expect(line).toMatchObject({ people: ["theo"], changes: [{ what: "instructions" }] });
  // Its folder going later tells them nothing new.
  await e.deletes(ada, KITS, "bot.purge");
  for (const botId of [e.otto, bea]) expect(await last(botId)).toMatchObject([theos]);
  expect(await last(ada)).toEqual([]);
});

it("#3617: a bot someone else deleted is told the owner once, with whether its folder went too", async () => {
  const e = await engine();
  await e.deletes(e.otto, KITS);
  // Whether its folder goes too comes right after.
  expect(await e.deleted(e.me)).toEqual({ bots: [], wait: true });
  e.clock.advance(10_000);
  const line = {
    ...{ id: expect.any(Number), botId: e.otto, name: "Otto" },
    ...{ at: expect.any(Number), by: "kit" },
  };
  const kept = { ...line, folderKept: true };
  const first = await e.deleted(e.me);
  expect(first).toEqual({ bots: [kept] });
  const ids = first.bots.map(({ id }) => id);
  // Nobody else reads them, or can say the owner was told.
  for (const peer of [e.kit, e.nobody]) {
    expect(await e.deleted(peer)).toEqual({ bots: [] });
    await e.ask(peer, "call", "bots.deleted.said", { ids });
  }
  expect(await e.deleted(e.marked)).toEqual(first);
  await e.ask(e.me, "call", "bots.deleted.said", { ids });
  expect(await e.deleted(e.me)).toEqual({ bots: [{ ...kept, told: true }] });
  // Its folder goes after all: the same line, told anew.
  await e.deletes(e.otto, KITS, "bot.purge");
  expect(await e.deleted(e.me)).toEqual({ bots: [{ ...line, forGood: true }] });
  // Both at once is one line from the start.
  const ada = e.bot("Ada");
  await e.deletes(ada, THEOS);
  await e.deletes(ada, THEOS, "bot.purge");
  expect(await e.deleted(e.me)).toMatchObject({
    bots: [
      { name: "Ada", by: "theo", forGood: true },
      { name: "Otto", by: "kit" },
    ],
  });
});

it("#3617: a bot deleted by nobody known names the device, by its name now or its last known one, or nothing", async () => {
  const e = await engine();
  const device = String(
    e.db.prepare("SELECT id FROM devices WHERE person_id IS NULL AND owner_device = 0").get()!.id,
  );
  const from: From = { allowed: "manage", owner: false, device };
  await e.deletes(e.otto, from);
  await e.deletes(e.bot("Ada"), { allowed: "manage", owner: false });
  e.clock.advance(10_000);
  const said = async () =>
    (await e.deleted(e.me)).bots.map(({ name, device }) => (device ? { name, device } : { name }));
  expect(await said()).toEqual([{ name: "Ada" }, { name: "Otto", device: "Phone" }]);
  e.record.deviceRows().rename(device, "Kitchen iPad");
  expect(await said()).toEqual([{ name: "Ada" }, { name: "Otto", device: "Kitchen iPad" }]);
  e.record.deviceRows().remove(device);
  expect(await said()).toEqual([{ name: "Ada" }, { name: "Otto", device: "Phone" }]);
});

it("#3617: a change by nobody known names the device, by its name now or its last known one", async () => {
  const e = await engine();
  const { id } = e.db
    .prepare("SELECT id FROM devices WHERE person_id IS NULL AND owner_device = 0")
    .get() as { id: string };
  const phone: From = { allowed: "manage", owner: false, device: id };
  e.commit("bot.update", { botId: e.otto, permissions: "full" }, phone);
  e.commit("bot.update", { botId: e.otto, rules: { deny: ["web"] } }, phone);
  await skill(e, e.kit, "invoices");
  const page = async () =>
    (await e.changes(e.me)).map(({ what, by, device }) => ({ what, by, device }));
  const from = (device: string) => [
    { what: "skill", by: { name: "kit" }, device: undefined },
    { what: "rules", by: undefined, device },
    { what: "asking", by: undefined, device },
  ];
  expect(await page()).toEqual(from("Phone"));
  e.record.deviceRows().rename(id, "Kitchen iPad");
  expect(await page()).toEqual(from("Kitchen iPad"));
  e.record.deviceRows().remove(id);
  expect(await page()).toEqual(from("Phone"));
});

it("#3617: the chat's line names a device only when all of it is from nobody known, on that one device", async () => {
  const e = await engine();
  const { id } = e.db
    .prepare("SELECT id FROM devices WHERE person_id IS NULL AND owner_device = 0")
    .get() as { id: string };
  const phone: From = { allowed: "manage", owner: false, device: id };
  addDevice(e.record, e.db, null, DEVICE);
  const { id: other } = e.db
    .prepare("SELECT id FROM devices WHERE person_id IS NULL AND owner_device = 0 AND id <> ?")
    .get(id) as { id: string };
  let n = 0;
  /** Its rules, other than they were each time. */
  const rules = (from: From) =>
    e.commit("bot.update", { botId: e.otto, rules: n++ % 2 ? null : { deny: ["web"] } }, from);
  const line = () => e.begins(OWNERS).line;

  rules(phone);
  rules(phone);
  e.commit("bot.update", { botId: e.otto, permissions: "full" }, phone);
  expect(line()).toMatchObject({ people: [], unknown: true, device: "Phone" });
  // The same thing from two devices, also when the first of them changed it last.
  rules(phone);
  rules({ ...phone, device: other });
  rules(phone);
  expect(line()).not.toHaveProperty("device");
  // Told, it starts anew.
  rules(phone);
  expect(line()).toMatchObject({ device: "Phone" });
  // Two things from two devices, and one of them from somebody known.
  e.commit("bot.update", { botId: e.otto, permissions: "ask" }, phone);
  e.commit("bot.update", { botId: e.otto, permissions: "full" }, phone);
  rules({ ...phone, device: other });
  expect(line()).not.toHaveProperty("device");
  rules(phone);
  rules(KITS);
  const both = line();
  expect(both).toMatchObject({ people: ["kit"], unknown: true });
  expect(both).not.toHaveProperty("device");
});

it("#3617: a deleted bot's team names the device it was deleted from, for nobody known", async () => {
  const e = await engine();
  const { id: device } = e.db
    .prepare("SELECT id FROM devices WHERE person_id IS NULL AND owner_device = 0")
    .get() as { id: string };
  const members = [e.otto, e.bot("Ada")].map((botId) => ({ botId, role: "" }));
  e.commit("botTeam.create", { name: "Trip", goal: null, leadBotId: e.otto, members }, OWNERS);
  await e.deletes(members[1]!.botId, { allowed: "manage", owner: false, device });
  expect(await e.changes(e.me)).toEqual([
    { what: "instructions", at: expect.any(Number), device: "Phone" },
  ]);
});

it("#3617: a deleted bot is kept only of others, and only while someone else uses the engine", async () => {
  const e = await engine({ team: false });
  const unmarked: From = { allowed: "manage", owner: false, device: "phone" };
  const none = async () => {
    e.clock.advance(20_000);
    expect(await e.deleted(e.me)).toEqual({ bots: [] });
  };
  await e.deletes(e.bot("Ada"), unmarked);
  await none();
  e.team();
  await e.deletes(e.bot("Bea"), OWNERS);
  await none();
  await e.deletes(e.bot("Cy"), KITS);
  e.db.exec("UPDATE people SET removed_at = 1");
  await e.deletes(e.bot("Dot"), unmarked);
  e.clock.advance(20_000);
  // What Kit deleted before they left keeps their name.
  expect(await e.deleted(e.me)).toMatchObject({ bots: [{ name: "Cy", by: "kit" }] });
  expect((await e.deleted(e.me)).bots).toHaveLength(1);
});

it("#3617: a deleted bot that had no folder any more is told as deleted, with neither", async () => {
  const e = await engine();
  rmSync(e.file(""), { recursive: true });
  e.db.prepare("UPDATE bots SET status = 'failed', failure = 'missing' WHERE id = ?").run(e.otto);
  await e.deletes(e.otto, KITS);
  const line = {
    ...{ id: expect.any(Number), botId: e.otto, name: "Otto" },
    ...{ at: expect.any(Number), by: "kit" },
  };
  const told = await e.deleted(e.me);
  expect(told).toEqual({ bots: [line] });
  // An app that asks for the folder to go too says nothing new.
  await e.deletes(e.otto, KITS, "bot.purge");
  expect(await e.deleted(e.me)).toEqual(told);
});

it("#3617: the owner is told of a new bot someone else took back", async () => {
  const e = await engine();
  const scout = e.bot("Scout");
  e.db
    .prepare("INSERT INTO bot_makes VALUES ('make', ?, ?, ?, 'turn', 'message', 1, NULL)")
    .run(scout, e.otto, e.chat(OWNERS));
  await e.deletes(scout, KITS, "bot.make.undo", { makeId: "make" });
  e.clock.advance(10_000);
  const { bots } = await e.deleted(e.me);
  expect(bots).toMatchObject([{ name: "Scout", by: "kit", folderKept: true }]);
  expect(bots).toHaveLength(1);
});

it("#3617: a deleted bot that is put back is told no more, and the newest 50 stay once told", async () => {
  const e = await engine();
  await e.deletes(e.otto, KITS);
  await e.deletes(e.otto, OWNERS, "bot.restore");
  e.clock.advance(20_000);
  expect(await e.deleted(e.me)).toEqual({ bots: [] });
  const old = e.db.prepare(
    `INSERT INTO deleted_bots VALUES (?, 1, 'Old', 'kit', '', '', 'gone', 1, ?, ?)`,
  );
  // The two oldest weren't told yet.
  for (let n = 1; n <= 60; n += 1) old.run(`old-${n}`, -n, n < 59 ? 1 : 0);
  await e.deletes(e.bot("Ada"), KITS);
  e.clock.advance(20_000);
  const { bots } = await e.deleted(e.me);
  expect(bots).toHaveLength(52);
  expect(bots[0]).toMatchObject({ name: "Ada" });
  expect(bots.filter(({ told }) => !told)).toHaveLength(3);
});

it("#9152: whoever may delete a bot reads which can be put back, and only the owner what each lost", async () => {
  const e = await engine();
  e.commit("checkin.create", {
    ...{ botId: e.otto, name: "Hourly", text: "Plan the day." },
    schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
  });
  const ada = e.bot("Ada");
  expect(await e.removed(e.me)).toEqual({ bots: [] });
  await e.deletes(ada, KITS);
  await e.deletes(e.otto, OWNERS);
  const line = (botId: string, name: string, routines: number) => ({
    ...{ botId, name, routines, at: expect.any(Number) },
  });
  const otto = line(e.otto, "Otto", 1);
  // Newest first.
  const both = (first: object) => ({ bots: [first, line(ada, "Ada", 0)] });
  for (const peer of [e.me, e.marked])
    expect(await e.removed(peer)).toEqual(both({ ...otto, accounts: true }));
  for (const peer of [e.kit, e.nobody]) expect(await e.removed(peer)).toEqual(both(otto));
  expect(READ_SCOPES["bots.removed"]).toBe("manage");
  expect(commandScope("bot.restore")).toBe("manage");
  // Right after a delete its folder may still go, so an app asks once more.
  const at = (await e.removed(e.me)).bots[0]!.at;
  const waits = (now: number) =>
    e.record.view((state) => removedBots(state, e.botsRoot, now, false)).wait;
  expect([waits(at + 9_999), waits(at + 10_000)]).toEqual([true, undefined]);
  // Put back, it is on the list no more, and comes back to it with nothing it lost.
  await e.deletes(e.otto, KITS, "bot.restore", { later: true });
  expect((await e.removed(e.me)).bots).toEqual([line(ada, "Ada", 0)]);
  await e.deletes(e.otto, KITS);
  expect((await e.removed(e.me)).bots).toContainEqual(line(e.otto, "Otto", 0));
});

it("#9152: a bot deleted for good, one whose folder is gone or half gone and one that never had one are not among those that can be put back", async () => {
  const e = await engine();
  const [ada, bea, cy, dee] = ["Ada", "Bea", "Cy", "Dee"].map(e.bot) as [
    string,
    string,
    string,
    string,
  ];
  for (const botId of [ada, bea, dee, e.otto]) await e.deletes(botId, OWNERS);
  rmSync(join(e.botsRoot, cy), { recursive: true });
  e.db.prepare("UPDATE bots SET status = 'failed', failure = 'missing' WHERE id = ?").run(cy);
  await e.deletes(cy, OWNERS);
  await e.deletes(ada, OWNERS, "bot.purge");
  const removed = (botId: string) => {
    const row = e.db.prepare("SELECT removed_entry AS entry FROM bots WHERE id = ?").get(botId)!;
    return join(e.botsRoot, ".removed", String(row.entry));
  };
  rmSync(removed(bea), { recursive: true });
  rmSync(join(removed(dee), "bot.json"));
  expect((await e.removed(e.me)).bots).toMatchObject([{ botId: e.otto }]);
});

it("#3617: with no team nothing is kept of who changed a bot, and what was changed before names nobody", async () => {
  const e = await engine({ team: false });
  await instructs(e, e.me, "Be brief.");
  await e.ask(e.me, "command", "bot.update", { rules: { deny: ["web"] } });
  expect(e.begins(OWNERS).line).toBeUndefined();
  e.team();
  expect(await e.changes(e.me)).toEqual([]);
  expect(e.begins(OWNERS).line).toBeUndefined();
});

it("#3617: what others changed is one line, once, as the next turn of the owner's begins", async () => {
  const e = await engine();
  await instructs(e, e.kit, "Be kind.");
  await skill(e, e.kit, "invoices");
  await skill(e, e.kit, "receipts");
  // The owner's own changes are no news to them.
  await e.ask(e.me, "command", "bot.update", { rules: { deny: ["web"] } });
  const times = (await e.changes(e.me)).slice(1).map((each) => Number(each.at));
  // Kit's own chat can't use the account: the line waits.
  expect(e.begins(KITS).line).toBeUndefined();
  expect(e.begins(OWNERS).line).toEqual({
    kind: "bot-changed",
    botId: e.otto,
    people: ["kit"],
    changes: [{ what: "instructions" }, { what: "skill", count: 2 }],
    since: Math.min(...times),
    at: Math.max(...times),
  });
  expect(e.begins(OWNERS).line).toBeUndefined();
  e.commit("bot.update", { botId: e.otto, rules: null }, THEOS);
  expect(e.begins(OWNERS).line).toMatchObject({ people: ["theo"], changes: [{ what: "rules" }] });
});

it("#3617: the tools a bot asks about before each use count as its rules", async () => {
  const e = await engine();
  const askFirst = ["mcp__clawtrate__make_bot"];
  e.commit("bot.update", { botId: e.otto, askFirst }, OWNERS);
  expect(e.begins(OWNERS).line).toBeUndefined();
  e.commit("bot.update", { botId: e.otto, askFirst }, KITS);
  expect(e.begins(OWNERS).line).toBeUndefined();
  e.commit("bot.update", { botId: e.otto, askFirst: null }, KITS);
  expect(e.begins(OWNERS).line).toMatchObject({ people: ["kit"], changes: [{ what: "rules" }] });
});

it("#3617: a line names two people and counts the others", async () => {
  const e = await engine();
  addPerson(e.db, "sam", "manager");
  const rules = [{ deny: ["web"] }, null, { deny: ["web"] }];
  for (const [index, from] of [KITS, THEOS, { ...KITS, person: "sam" }].entries())
    e.commit("bot.update", { botId: e.otto, rules: rules[index] }, from);
  expect(e.begins(OWNERS).line).toMatchObject({
    people: ["kit", "theo"],
    others: 1,
    changes: [{ what: "rules" }],
  });
});

it("#3617: a routine of the owner's nobody touched gets the line too", async () => {
  const e = await engine();
  const made = { botId: e.otto, name: "Mail", text: "Read the mail.", place: "new-task" };
  const schedule = { kind: "every", ms: 3_600_000, anchor: 0 };
  const { receipt } = e.commit("checkin.create", { ...made, schedule }, OWNERS);
  await instructs(e, e.kit, "Be kind.");
  const { events } = e.commit("checkin.run", { checkInId: receipt.made[0] }, OWNERS);
  const ran = events.find((event) => event.kind === "message.sent")!;
  const turnId = e.record.view((state) => state.turnOfMessage(String(ran.payload.messageId)))!.id;
  const began = e.commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
  expect(began.events.at(-2)?.payload.line).toMatchObject({ people: ["kit"] });
});

it("#3617: a bot with no account of the owner's on gets no line until one is", async () => {
  const e = await engine({ account: false });
  await instructs(e, e.kit, "Be kind.");
  expect(e.begins(OWNERS).line).toBeUndefined();
  expect(await e.changes(e.me)).toHaveLength(1);
  const connectionId = e.record.shell().connections![0]!.id;
  const grant = { botId: e.otto, connectionId, capability: "read", mode: "allow" };
  e.commit("grant.set", { ...grant, reviewed: e.record.shell().sequence });
  expect(e.begins(OWNERS).line).toMatchObject({ people: ["kit"] });
});

it("#3617: only the owner's devices are sent the line, as it comes and when the chat is read", async () => {
  const e = await engine();
  await instructs(e, e.kit, "Be kind.");
  const taskId = e.chat(OWNERS);
  const peers = [e.me, e.marked, e.kit, e.nobody];
  const snapshot = async (peer: Peer) => {
    peer.send({ t: "follow", stream: "task", taskId });
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "task.snapshot") return frame.messages as Frame[];
    }
  };
  for (const peer of peers) await snapshot(peer);
  const { turnId } = e.begins(OWNERS, taskId);
  e.end(turnId);
  const live = async (peer: Peer) => {
    const kinds: unknown[] = [];
    for (;;) {
      const frame = await peer.next();
      if (frame.t !== "task.events") continue;
      for (const event of frame.events as { kind: string; payload: Frame }[]) {
        if (event.kind === "message.sent")
          kinds.push((event.payload.line as Frame | undefined)?.kind ?? "message");
        if (event.kind === "turn.ended") return kinds;
      }
    }
  };
  const heard = [];
  for (const peer of peers) heard.push(await live(peer));
  expect(heard).toEqual([
    ["message", "bot-changed"],
    ["message", "bot-changed"],
    ["message"],
    ["message"],
  ]);
  const read = [];
  for (const peer of peers) read.push((await snapshot(peer)).length);
  expect(read).toEqual([2, 2, 1, 1]);
  // Also on an older page of the chat.
  const again = e.begins(OWNERS, taskId).turnId;
  const next = e.record.view((state) => state.turn(again))!.messageId;
  const older = [];
  for (const peer of peers) {
    const page = (await e.ask(peer, "read", "task.history", { taskId, before: next })) as Frame;
    older.push((page.messages as Frame[]).length);
  }
  expect(older).toEqual([2, 2, 1, 1]);
  // And no bot can read it, whichever chat it asks from.
  const given = e.record.givenMessages(taskId, 10)!.messages;
  expect(given.map(({ line }) => line)).toEqual(given.map(() => null));
  // The list's preview is the last message everyone may see.
  const task = e.record.shell().tasks.find(({ id }) => id === taskId);
  expect(JSON.stringify(task)).toContain("Hello");
  // Nor does when the line came show in the list, or in what a bot is told of its chats.
  e.end(again);
  await instructs(e, e.kit, "Newer still.");
  const told = e.begins(OWNERS, taskId);
  expect(told.line).toBeDefined();
  const { sentAt } = e.db
    .prepare(
      `SELECT messages.created_at AS sentAt FROM messages
         JOIN turns ON turns.message_id = messages.id WHERE turns.id = ?`,
    )
    .get(told.turnId) as { sentAt: number };
  const row = e.record.shell().tasks.find(({ id }) => id === taskId);
  expect(row).toMatchObject({ lastMessageAt: sentAt, activityAt: sentAt });
  const own = e.record.view((state) => state.ownTasks(e.otto, undefined, 10)).tasks;
  expect(own.find(({ id }) => id === taskId)?.lastMessageAt).toBe(sentAt);
});

it("#3617: Ask before changes makes a line only while someone else left it off", async () => {
  const e = await engine();
  const set = (permissions: string, from: From) =>
    e.commit("bot.update", { botId: e.otto, permissions }, from);
  set("full", KITS);
  set("ask", KITS);
  expect(e.begins(OWNERS).line).toBeUndefined();
  set("full", KITS);
  expect(e.begins(OWNERS).line).toMatchObject({ people: ["kit"], changes: [{ what: "asking" }] });
  set("ask", THEOS);
  expect(e.begins(OWNERS).line).toBeUndefined();
  expect(await e.changes(e.me)).toMatchObject([{ what: "asking", by: { name: "theo" } }]);
  // Someone else turned it off, but it is off now because the owner turned it off since.
  set("full", KITS);
  set("ask", OWNERS);
  set("full", OWNERS);
  expect(e.begins(OWNERS).line).toBeUndefined();
});

it("#3617: Undo of a bot's own change of Ask before changes is a change from who pressed it", async () => {
  const e = await engine();
  const turnedOn = () => {
    e.commit("bot.update", { botId: e.otto, permissions: "full" }, OWNERS);
    const { taskId } = e.begins(OWNERS);
    const change = { botId: e.otto, taskId, setting: "asking" };
    const { events } = e.commit("bot.setting.change", change);
    return events.find((event) => event.kind === "bot.setting.changed")!.payload.changeId;
  };
  await e.ask(e.me, "call", "bot.setting.undo", { changeId: turnedOn() });
  expect(await e.changes(e.me)).toMatchObject([{ what: "asking", by: ME }]);
  expect(e.begins(OWNERS).line).toBeUndefined();
  await e.ask(e.kit, "call", "bot.setting.undo", { changeId: turnedOn() });
  expect(await e.changes(e.me)).toMatchObject([{ what: "asking", by: { name: "kit" } }]);
  expect(e.begins(OWNERS).line).toMatchObject({ people: ["kit"], changes: [{ what: "asking" }] });
});

it("#6460: editing or clearing only the lead's role changes only its instructions", async () => {
  const e = await engine();
  const ada = e.bot("Ada");
  const members = (role: string) => [
    { botId: e.otto, role },
    { botId: ada, role: "Books visits" },
  ];
  const team = { name: "Homes", leadBotId: e.otto, members: members("Plan") };
  const teamId = e.commit("botTeam.create", team, OWNERS).receipt.made[0]!;
  const last = (botId: string) => e.record.view((state) => state.botChanges(botId).at(-1));
  const helper = last(ada);
  e.commit("botTeam.update", { teamId, revision: 1, members: members("Compare") }, KITS);
  expect(last(e.otto)).toMatchObject({ what: "instructions", person: "kit" });
  expect(last(ada)).toEqual(helper);
  e.commit("botTeam.update", { teamId, revision: 2, members: members("") }, THEOS);
  expect(last(e.otto)).toMatchObject({ what: "instructions", person: "theo" });
  expect(last(ada)).toEqual(helper);
});

it("#3617: a bot team's goal, roles and lead are changes of the instructions of each bot they reach", async () => {
  const e = await engine();
  for (const id of ["ada", "bea"])
    e.db
      .prepare(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
         VALUES (?, ?, 'null', 'codex', 'ask', 1, 'ready', 'codex')`,
      )
      .run(id, id);
  /** Who last changed each bot's instructions, told apart by when. */
  const last = () =>
    e.record.view((state) =>
      [e.otto, "ada", "bea"].map((id) => {
        const { person, sequence } = state.botChanges(id).at(-1) ?? {};
        return { person, sequence };
      }),
    );
  /** Which of Otto, Ada and Bea `work` changed, and from whom. */
  const changed = (work: () => void) => {
    const before = last();
    work();
    return last().map((now, at) => (now.sequence === before[at]!.sequence ? "-" : now.person));
  };
  let revision = 1;
  let teamId = "";
  const members = (roles: string[]) =>
    [e.otto, "ada", "bea"].map((botId, at) => ({ botId, role: roles[at]! }));
  const update = (set: Frame, from: From) =>
    changed(() => void e.commit("botTeam.update", { teamId, revision: revision++, ...set }, from));
  const team = { name: "Trip", goal: "Plan it.", leadBotId: e.otto };
  expect(
    changed(() => {
      const made = e.commit("botTeam.create", { ...team, members: members(["", "", ""]) }, KITS);
      teamId = made.receipt.made[0]!;
      revision = e.record.view((state) => state.botTeams())[0]!.revision;
    }),
  ).toEqual(["kit", "kit", "kit"]);
  expect(update({ goal: "Plan it well." }, THEOS)).toEqual(["theo", "theo", "theo"]);
  // A role is told to the bot that has it and to the lead.
  expect(update({ members: members(["", "Books.", ""]) }, KITS)).toEqual(["kit", "kit", "-"]);
  expect(update({ leadBotId: "bea" }, KITS)).toEqual(["kit", "kit", "kit"]);
  // Its name and an example task say nothing of what they do.
  expect(update({ name: "Trips", example: "Go." }, KITS)).toEqual(["-", "-", "-"]);
  expect(changed(() => void e.commit("botTeam.remove", { teamId }, THEOS))).toEqual([
    "theo",
    "theo",
    "theo",
  ]);
  expect(changed(() => void e.commit("botTeam.restore", { teamId }, KITS))).toEqual([
    "kit",
    "kit",
    "kit",
  ]);
  expect(e.begins(OWNERS).line).toMatchObject({
    people: ["theo", "kit"],
    changes: [{ what: "instructions" }],
  });
  expect(await e.changes(e.me)).toMatchObject([{ what: "instructions", by: { name: "kit" } }]);
});

it("#3617: what a bot remembers brings a line of its own at most once in seven days, and is named beside anything else", async () => {
  const e = await engine();
  const remembers = (text: string) => {
    const { turnId } = e.begins(KITS);
    e.itself(turnId, () => e.write("MEMORY.md", text));
  };
  const DAY = 86_400_000;
  const memory = {
    people: [],
    changes: [],
    runs: { people: ["kit"], changes: [{ what: "memory" }] },
  };
  remembers("- Kit likes tea.\n");
  expect(e.begins(OWNERS).line).toMatchObject(memory);
  e.later(DAY);
  remembers("- Kit likes coffee.\n");
  expect(e.begins(OWNERS).line).toBeUndefined();
  expect(await e.changes(e.me)).toMatchObject([{ what: "memory", run: { by: { name: "kit" } } }]);
  e.later(6 * DAY);
  expect(e.begins(OWNERS).line).toMatchObject(memory);
  // The next day, with something else.
  e.later(DAY);
  remembers("- Kit likes milk.\n");
  await instructs(e, e.kit, "Be kind.");
  expect(e.begins(OWNERS).line).toMatchObject({
    changes: [{ what: "instructions" }],
    runs: { changes: [{ what: "memory" }] },
  });
});

it("#3617: what someone changed and what changed during a run they started are told apart in one line", async () => {
  const e = await engine();
  const { turnId } = e.begins(KITS);
  await instructs(e, e.kit, "Be kind.");
  e.itself(turnId, () => e.write("AGENTS.md", "Be quick.\n"));
  expect(await e.changes(e.me)).toMatchObject([
    { what: "instructions", run: { by: { name: "kit" } } },
  ]);
  const said = { people: ["kit"], changes: [{ what: "instructions" }] };
  expect(e.begins(OWNERS).line).toMatchObject({ ...said, runs: said });
  // What came during a run the owner started is no news to them, but on the bot's page.
  const mine = e.begins(OWNERS);
  e.itself(mine.turnId, () => e.write("AGENTS.md", "Be brief.\n"));
  expect(e.begins(OWNERS).line).toBeUndefined();
  expect(await e.changes(e.me)).toMatchObject([{ what: "instructions", run: { by: ME } }]);
});

it("#3617: with no team nothing is looked at outside a bot's runs", async () => {
  const e = await engine({ team: false });
  expect(e.looks()).toBeUndefined();
  e.write("AGENTS.md", "Be quick.\n");
  await instructs(e, e.me, "Be brief.");
  expect(e.record.lastLook(e.otto)).toBeUndefined();
  expect(e.begins(OWNERS).line).toBeUndefined();
});

it("#3617: beside a large folder a bot works in, a change to its instructions is still told apart", async () => {
  const e = await engine();
  const { turnId } = e.begins(KITS);
  mkdirSync(e.file("site"));
  for (let n = 0; n < 2_001; n += 1) e.write(`site/${n}.txt`, "");
  e.itself(turnId, () => e.write("AGENTS.md", "Be kind.\n"));
  expect(await e.changes(e.me)).toMatchObject([{ what: "instructions" }]);
});

it("#3617: a skill with instructions of its own that is removed, or put back, is a change of that skill alone", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  e.write("skills/invoices/AGENTS.md", "Be exact.\n");
  const last = async () =>
    (await e.changes(e.me)).map(({ what, removed }) => (removed ? `${what} gone` : what));
  const { archived } = (await e.ask(e.kit, "call", "bot.skill.remove", {
    name: "invoices",
  })) as Frame;
  expect(await last()).toEqual(["skill gone"]);
  await e.ask(e.kit, "call", "bot.skill.undo", { archived });
  expect(await last()).toEqual(["skill"]);
});

it("#3617: what changed outside a bot's runs is told also while a run goes that only answers", async () => {
  const e = await engine();
  e.looks();
  // A run that only answers keeps no look, as it writes none of the bot's files.
  e.begins(KITS);
  e.write("AGENTS.md", "Be quick.\n");
  e.looks();
  expect(await e.changes(e.me)).toMatchObject([{ what: "instructions", outside: true }]);
});

it("#3617: a change made in Settings while a turn runs stays theirs who made it", async () => {
  const e = await engine();
  const { turnId } = e.begins(OWNERS);
  const before = lookAt(e.record, e.botsRoot, e.otto);
  await instructs(e, e.kit, "Be kind.");
  keepChanges(e.record, e.botsRoot, before, { turnId }, 20_000);
  expect(await e.changes(e.me)).toMatchObject([{ what: "instructions", by: { name: "kit" } }]);
});

it("#3617: a change to a skill bots share is one of each bot it is on for, from who made it", async () => {
  const e = await engine();
  const { id: iris, createdAt } = createBot(e.botsRoot, { name: "Iris", agent: "codex" });
  e.db
    .prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, 'Iris', 'null', 'codex', 'ask', ?, 'ready', 'codex')`,
    )
    .run(iris, createdAt);
  const last = async (botId = e.otto) => {
    const shown = (await e.ask(e.me, "read", "bot.changes", { botId })) as Frame[];
    return shown.map(({ at: _at, ...each }) => each);
  };
  const named = (name: string, by: Frame, removed = false) => ({
    what: "skill",
    name,
    ...(removed && { removed }),
    by,
  });
  const kit = { name: "kit" };
  const said = { description: "How to do it.", text: "Do it." };
  const shared = (await e.ask(e.me, "call", "library.share", {
    name: "invoices",
    ...said,
    botIds: [e.otto, iris],
  })) as { skillId: string; versionId: string };
  expect(await last()).toEqual([named("invoices", ME)]);
  expect(e.begins(OWNERS).line).toBeUndefined();
  const { skillId } = shared;
  const text = "---\nname: invoices\ndescription: How to do it.\n---\n\nDo more.\n";
  const edited = (await e.ask(e.kit, "call", "library.edit", {
    ...shared,
    text,
    botId: undefined,
  })) as { versionId: string };
  expect(await last()).toEqual([named("invoices", kit)]);
  expect(await last(iris)).toEqual([named("invoices", kit)]);
  expect(e.begins(OWNERS).line).toMatchObject({
    people: ["kit"],
    changes: [{ what: "skill", name: "invoices" }],
  });
  // Its copy comes as the bot's next run starts, before that run's files are looked at.
  await e.library.copies.place(e.otto, "a-turn", false);
  const { turnId } = e.begins(OWNERS);
  e.itself(turnId, () => {});
  expect(await last()).toEqual([named("invoices", kit)]);
  // Off for one bot is no change of the other.
  await e.ask(e.kit, "call", "library.switch", { skillId, on: false });
  expect(await last()).toEqual([named("invoices", kit, true)]);
  expect(await last(iris)).toEqual([named("invoices", kit)]);
  await e.ask(e.me, "call", "library.switch", { skillId, on: true });
  expect(await last()).toEqual([named("invoices", ME)]);
  const { versionId } = edited;
  await e.ask(e.kit, "call", "library.rename", { skillId, versionId, name: "bills" });
  expect(await last(iris)).toEqual([named("invoices", kit, true), named("bills", kit)]);
  await e.ask(e.kit, "call", "library.delete", { skillId });
  expect(await last(iris)).toEqual([named("bills", kit, true), named("invoices", kit, true)]);
});

it("#3617: a bot whose own skill becomes a shared one isn't changed by it", async () => {
  const e = await engine();
  await skill(e, e.kit, "invoices");
  const [before] = await e.changes(e.me);
  await e.ask(e.me, "call", "library.share", { name: "invoices", botIds: [] });
  expect(await e.changes(e.me)).toEqual([before]);
});

it("#3617: a bot's changed copy given to the others is a change of them, and so is its undo", async () => {
  const e = await engine();
  const { id: iris, createdAt } = createBot(e.botsRoot, { name: "Iris", agent: "codex" });
  e.db
    .prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, 'Iris', 'null', 'codex', 'ask', ?, 'ready', 'codex')`,
    )
    .run(iris, createdAt);
  const of = (botId: string) => e.ask(e.me, "read", "bot.changes", { botId }) as Promise<Frame[]>;
  const said = { description: "How to do it.", text: "Do it.", botIds: [e.otto, iris] };
  const { skillId, versionId } = (await e.ask(e.me, "call", "library.share", {
    name: "invoices",
    ...said,
  })) as { skillId: string; versionId: string };
  await e.library.copies.place(iris, "a-turn", false);
  const copy = join(e.botsRoot, iris, "skills/invoices/SKILL.md");
  writeFileSync(copy, `${readFileSync(copy, "utf8")}\nAnd more.\n`);
  const [was] = await of(iris);
  const { hash } = (await e.ask(e.me, "read", "library.files", { skillId, botId: iris })) as Frame;
  const taken = { skillId, versionId, botId: iris, hash };
  const made = (await e.ask(e.kit, "call", "library.edit", taken)) as { versionId: string };
  expect(await of(e.otto)).toMatchObject([{ name: "invoices", by: { name: "kit" } }]);
  expect(await of(iris)).toEqual([was]);
  await e.ask(e.me, "call", "library.undo", { skillId, ...made, botId: undefined });
  expect(await of(e.otto)).toMatchObject([{ name: "invoices", by: ME }]);
  expect(await of(iris)).toEqual([was]);
});

it("#3617: a bot's own skill that gives way to a shared one, and its undo, are changes from who did each", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  const { skillId } = (await e.ask(e.me, "call", "library.share", {
    name: "invoices",
    description: "How to do it.",
    text: "Do it.",
    botIds: [],
  })) as { skillId: string };
  const [mine] = await e.changes(e.me);
  expect(mine).toMatchObject({ name: "invoices", by: ME });
  await e.ask(e.kit, "call", "library.switch", { skillId, on: true, archiveOwn: true });
  expect(await e.changes(e.me)).toMatchObject([{ name: "invoices", by: { name: "kit" } }]);
  await e.ask(e.me, "call", "library.undo", { skillId });
  const [back, ...rest] = await e.changes(e.me);
  expect(back).toMatchObject({ what: "skill", name: "invoices", by: ME });
  // It has its own again, so none is gone.
  expect(back).not.toHaveProperty("removed");
  expect(rest).toEqual([]);
});

for (const how of ["while the bot runs", "when it can't be put in the bot's folder"])
  it(`#3617: a shared skill put back ${how} is a change from who put it back, never one removed`, async () => {
    const e = await engine();
    const shared = { name: "invoices", description: "How to do it.", text: "Do it." };
    await e.ask(e.me, "call", "library.share", { ...shared, botIds: [e.otto] });
    await e.library.copies.place(e.otto, "a-turn", false);
    const { archived } = (await e.ask(e.me, "call", "bot.skill.remove", {
      name: "invoices",
    })) as Frame;
    expect(await e.changes(e.me)).toMatchObject([{ name: "invoices", removed: true, by: ME }]);
    if (how === "while the bot runs") e.begins(OWNERS);
    else {
      chmodSync(e.file("skills"), 0o500);
      onTestFinished(() => chmodSync(e.file("skills"), 0o700));
    }
    await e.ask(e.kit, "call", "bot.skill.undo", { archived });
    expect(existsSync(e.file("skills/invoices"))).toBe(false);
    const [last] = await e.changes(e.me);
    expect(last).toMatchObject({ what: "skill", name: "invoices", by: { name: "kit" } });
    expect(last).not.toHaveProperty("removed");
  });

it("#3617: beside a skill too large to read, a change to a bot's instructions and memory is still told apart", async () => {
  // A folder of too many files is not looked into; one of too many bytes is, as far as they go.
  const large: [files: number, bytes: number, seen: string[]][] = [
    [5_001, 0, []],
    [41, 1024 * 1024, ["charts"]],
  ];
  for (const [files, bytes, seen] of large) {
    const e = await engine();
    const { turnId } = e.begins(KITS);
    const changed = async () => (await e.changes(e.me)).map(({ what, name }) => name ?? what);
    e.itself(turnId, () => {
      mkdirSync(e.file("skills/charts/parts"), { recursive: true });
      const text = "x".repeat(bytes);
      for (let n = 0; n < files; n += 1) e.write(`skills/charts/parts/${n}.js`, text);
    });
    // That there is too much to see all of is itself a change of the instructions, once.
    expect(await changed()).toEqual([...seen, "instructions"]);
    // One more small file moves where the look ends: no change of the skill.
    e.itself(turnId, () => {
      mkdirSync(e.file("memory"), { recursive: true });
      e.write("memory/tea.md", "- Green.\n");
    });
    expect(await changed()).toEqual(["memory", ...seen, "instructions"]);
    e.itself(turnId, () => e.write("AGENTS.md", "Be kind.\n"));
    expect(await changed()).toEqual(["instructions", "memory", ...seen]);
  }
});

it("#3617: beside a skill too large to read, a skill someone adds or removes is still told", async () => {
  const e = await engine();
  mkdirSync(e.file("skills/charts/parts"), { recursive: true });
  for (let n = 0; n < 5_001; n += 1) e.write(`skills/charts/parts/${n}.js`, "x");
  await skill(e, e.kit, "invoices");
  const invoices = { what: "skill", name: "invoices", by: { name: "kit" } };
  const last = async () => (await e.changes(e.me))[0];
  expect(await last()).toMatchObject(invoices);
  expect(await last()).not.toHaveProperty("removed");
  const removed = await e.ask(e.me, "call", "bot.skill.remove", { name: "invoices" });
  expect(await last()).toMatchObject({ ...invoices, removed: true, by: ME });
  const { archived } = removed as { archived: string };
  await e.ask(e.kit, "call", "bot.skill.undo", { archived });
  expect(await last()).toMatchObject(invoices);
  expect(await last()).not.toHaveProperty("removed");
});
