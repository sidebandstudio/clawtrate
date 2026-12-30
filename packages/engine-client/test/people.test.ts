// The people of a shared engine as an app reads and changes them (#3617), against a real engine in
// this process: nothing of them in any build, and with them on who is listed, what each may be
// asked for, and the engine's own words for what it refuses. Every person is a stand-in.
import { once } from "node:events";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { UnclaimedRoutine } from "@clawtrate/core";
import { PEOPLE } from "@clawtrate/engine/people";
import { expect, it, onTestFinished } from "vitest";
import type { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  addDevice,
  addPerson,
  createTask,
  openTestRecord,
  taskIdOf,
  testRecord,
} from "../../engine/test/helpers.ts";
import { owner as localOwner, serve } from "../../engine/test/socket.ts";
import { DEVICE_SESSION_ENDED, RETRY_FIRST_MS } from "../src/index.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

const listed = async (app: Peer) => {
  const read = await app.apply({ type: "listPeople" });
  if (read.kind !== "listed") throw new Error("The people weren't read.");
  return read;
};

it("#3617: no build shows the people of a shared engine, and the engine lists none", async () => {
  expect(PEOPLE).toBe(false);
  const served = await engine([]);
  // An app that would show them has none to show from an engine without them.
  for (const app of [await peer(served.address), await peer(served.address, { people: true })]) {
    await connected(app.client);
    expect(app.client.state).not.toHaveProperty("people");
    expect(await app.apply({ type: "listPeople" })).toEqual({ kind: "failed" });
  }
  // And this version of the app shows none from an engine that has them.
  const shared = await engine([], { people: true });
  const owner = await peer(shared.address);
  await connected(owner.client);
  expect(owner.client.state).not.toHaveProperty("people");
});

it("#7154: the shell tells the owner when the first teammate joins, even without a people list", async () => {
  const shared = await engine([], { people: true });
  const owner = await peer(shared.address);
  await until(owner.client, (state) => state.discovery.botsRead != null);
  expect(owner.client.state.hasTeam).toBe(false);
  const { code } = (await owner.client.call("person.invite", { name: "Sam", role: "member" })) as {
    code: string;
  };
  const sam = await peer(shared.address, { pair: { code, name: "Sam's phone" } });
  await until(sam.client, (state) => state.discovery.botsRead != null);
  expect(sam.client.state.hasTeam).toBe(true);
  expect(sam.client.state).not.toHaveProperty("people");
  await until(owner.client, (state) => state.hasTeam === true);
  expect(owner.client.state).not.toHaveProperty("people");
});

it("#3617: the owner reads who is here, gives a role, and removes someone, each told to the page at once", async () => {
  const shared = await engine([], { people: true });
  const owner = await peer(shared.address, { people: true });
  const version = () => owner.client.state.people;
  await until(owner.client, (state) => state.people !== undefined);
  expect(await listed(owner)).toEqual({
    kind: "listed",
    people: [{ owner: true, role: "owner", you: true, addsDevice: true, devices: [] }],
    invites: [],
    may: { invites: ["owner", "manager", "member"], change: true },
  });
  expect(await owner.apply({ type: "setOwnerName", name: "Robin" })).toEqual({ kind: "done" });

  const before = version();
  const code = (await owner.client.call("person.invite", { name: "Sam", role: "member" })) as {
    code: string;
    codeId: string;
    personId: string;
    expiresAt: number;
  };
  await until(owner.client, (state) => state.people !== before);
  const { codeId, personId, expiresAt } = code;
  expect((await listed(owner)).invites).toEqual([
    { codeId, personId, expiresAt, name: "Sam", role: "member", mine: true },
  ]);

  // A code taken back is open no more, and there is nothing left of it to take back.
  const other = (await owner.client.call("person.invite", { name: "Kit", role: "member" })) as {
    codeId: string;
  };
  const cancel = () => owner.apply({ type: "cancelPersonCode", codeId: other.codeId });
  expect((await listed(owner)).invites).toHaveLength(2);
  const open = version();
  expect(await cancel()).toEqual({ kind: "done" });
  await until(owner.client, (state) => state.people !== open);
  expect((await listed(owner)).invites.map(({ name }) => name)).toEqual(["Sam"]);
  expect(await cancel()).toEqual({ kind: "refused", reason: "That code isn't open any more." });

  const invited = version();
  const sam = await peer(shared.address, {
    pair: { code: code.code, name: "Sam's phone" },
    people: true,
  });
  await until(owner.client, (state) => state.people !== invited);
  const joined = await listed(owner);
  expect(joined.invites).toEqual([]);
  expect(joined.people).toEqual([
    { name: "Robin", owner: true, role: "owner", you: true, addsDevice: true, devices: [] },
    {
      id: personId,
      name: "Sam",
      role: "member",
      addsDevice: true,
      devices: [{ id: expect.any(String), name: "Sam's phone" }],
    },
  ]);
  // A Member's app has no list, and no change of theirs is taken.
  await connected(sam.client);
  expect(sam.client.state).not.toHaveProperty("people");
  expect(await sam.apply({ type: "listPeople" })).toEqual({ kind: "failed" });
  expect(await sam.apply({ type: "removePerson", personId })).toMatchObject({ kind: "refused" });

  expect(await owner.apply({ type: "setPersonRole", personId, role: "manager" })).toEqual({
    kind: "done",
  });
  // Their device connects again, and is told what it may do now.
  await until(sam.client, (state) => state.connection.status === "reconnecting");
  sam.clock.advance(RETRY_FIRST_MS);
  await until(sam.client, (state) => state.people !== undefined);
  // A Manager reads the same people, with nothing of theirs to change, Members alone to invite and
  // a device to add for themselves.
  const theirs = await listed(sam);
  expect(theirs).toMatchObject({
    people: [{ name: "Robin" }, { name: "Sam", you: true, role: "manager" }],
    may: { invites: ["member"], change: false },
  });
  expect(theirs.people.map(({ addsDevice }) => addsDevice)).toEqual([undefined, true]);

  expect(await owner.apply({ type: "removePerson", personId })).toEqual({ kind: "done" });
  expect((await listed(owner)).people).toHaveLength(1);
  // A refusal comes in the engine's own words.
  expect(await owner.apply({ type: "setPersonRole", personId, role: "member" })).toEqual({
    kind: "refused",
    reason: expect.stringMatching(/\.$/),
  });
});

it("#3617: an Owner who is made a Member or removed loses the list with nothing said to have failed", async () => {
  const shared = await engine([], { people: true });
  const owner = await peer(shared.address, { people: true });
  await connected(owner.client);
  const { code, personId } = (await owner.client.call("person.invite", {
    name: "Noor",
    role: "owner",
  })) as { code: string; personId: string };
  const noor = await peer(shared.address, { pair: { code, name: "Noor's phone" }, people: true });
  await until(noor.client, (state) => state.people !== undefined);
  const seen: unknown[] = [];
  onTestFinished(noor.client.store.subscribe(() => seen.push(noor.client.state.connection.error)));
  await owner.apply({ type: "setPersonRole", personId, role: "member" });
  await until(noor.client, (state) => state.connection.status === "reconnecting");
  noor.clock.advance(RETRY_FIRST_MS);
  await until(noor.client, (state) => state.connection.status === "connected" && !state.people);
  expect(noor.client.state).not.toHaveProperty("people");
  expect(seen.filter(Boolean)).toEqual([]);
  await owner.apply({ type: "removePerson", personId });
  await until(noor.client, (state) => state.connection.status !== "connected");
  // Their device is told that it is let in no more, and nothing before that.
  expect(new Set(seen.filter(Boolean))).toEqual(
    new Set([expect.objectContaining({ code: DEVICE_SESSION_ENDED })]),
  );
});

it("#3617: a routine that is nobody's is listed for the owner to take as theirs, and leaves the list once taken", async () => {
  const shared = await engine([], { people: true });
  const owner = await peer(shared.address, { people: true });
  await until(owner.client, (state) => state.people !== undefined);
  const botId = await bot(owner);
  const make = (app: Peer, name: string) =>
    app.client.command("checkin.create", {
      botId,
      name,
      text: "Look at the garden beds.",
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
      target: "new-task",
    });
  const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
  const old = await peer(shared.address, { pair: { code, name: "Old phone" }, people: true });
  await connected(old.client);
  // One the owner made is theirs already.
  await make(owner, "Water");
  await make(old, "Digest");
  const unclaimed = async (app: Peer) => {
    const read = await app.apply({ type: "listUnclaimedRoutines" });
    return read.kind === "listed" ? read.routines : read.kind;
  };
  const [digest, ...more] = (await unclaimed(owner)) as UnclaimedRoutine[];
  expect(more).toEqual([]);
  expect(digest).toEqual({
    id: expect.any(String),
    botId,
    name: "Digest",
    schedule: expect.objectContaining({ kind: "every", everyMs: 3_600_000 }),
    mark: expect.any(String),
  });
  // To anyone but the owner the engine says of none that it is nobody's, and gives them none.
  expect(await unclaimed(old)).toEqual([]);
  const claim = (mark: string) => ({ type: "claimRoutine", routineId: digest!.id, mark }) as const;
  expect(await old.apply(claim(digest!.mark))).toMatchObject({ kind: "refused" });
  // Changed since it was listed: it is taken only as the list has it now.
  await old.client.command("checkin.update", { checkInId: digest!.id, text: "Look at the pond." });
  expect(await owner.apply(claim(digest!.mark))).toEqual({
    kind: "refused",
    reason: "the routine has changed since.",
  });
  const [now] = (await unclaimed(owner)) as UnclaimedRoutine[];
  expect(await owner.apply(claim(now!.mark))).toEqual({ kind: "done" });
  expect(await unclaimed(owner)).toEqual([]);
});

it.each([
  ["the owner unmarks a team device", true, true],
  ["the first teammate joins", false, true],
  ["the owner unmarks a device without a team", true, false],
] as const)(
  "#5913: open and cached chats refresh after reconnecting when %s",
  async (_, marked, team) => {
    const detail = "Private meeting at noon";
    const input = { query: "planning" };
    const e = await engine([
      [
        {
          ...{ type: "work", id: "calendar", kind: "tool_call", status: "completed" },
          title: "mcp__clawtrate__read_calendar",
          input,
          detail,
        },
        { type: "say", pieces: ["Done."] },
      ],
    ]);
    const me = await peer(e.address);
    const botId = await bot(me);
    const chat = async () => {
      const { key } = await me.apply({ type: "createTask", botId, text: "Look", label: null });
      await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
      return key;
    };
    const open = await chat();
    const cached = await chat();
    me.client.stop();
    await e.close();

    const path = join(e.home, "record.sqlite");
    const record = openTestRecord(path);
    const db = new DatabaseSync(path);
    const credential = addDevice(record, db, null, ["read", "operate", "manage"], marked);
    if (marked && team) addPerson(db);
    db.close();
    let line: WebSocket | undefined;
    let blocked = false;
    const { port } = await serve(record, {
      bufferedAmount(socket) {
        line ??= socket;
        return blocked && socket === line ? 1024 * 1024 : 0;
      },
    });
    const phone = await peer(`ws://127.0.0.1:${port}/ws`, { credential, cacheClosedTasks: 1 });
    const { client } = phone;
    for (const key of [open, cached]) {
      client.follow(key);
      await until(client, (state) => state.transcripts[key]?.status === "ready");
      if (marked) expect(client.record(key)!.messages[0]?.directInstruction).toBe(true);
      expect(client.record(key)).toMatchObject({
        items: [{ status: "completed", detail }],
        requests: [],
      });
    }
    client.unfollow(cached);
    const { turnId, id: itemId } = client.record(open)!.items[0]!;
    const step = () => client.read("task.item", { taskId: open, turnId, itemId });
    expect(await step()).toMatchObject({ item: { input, detail } });
    // A read queued behind another chat's follow makes the engine cut the socket on losing access.
    blocked = true;
    client.follow("another");
    await once(line!, "message");
    const read = step();
    await once(line!, "message");
    if (marked) {
      const deviceId = record.deviceRows().all()[0]!.id;
      const owner = await localOwner(port);
      expect(await owner.call("device.owner.unmark", { deviceId })).toMatchObject({ ok: true });
    } else {
      const payload = { personId: "sam", name: "Sam", role: "member" };
      const joined = record.commit({ id: "join", kind: "person.join", payload, at: Date.now() });
      expect(joined.receipt.status).toBe("accepted");
    }
    await until(client, (state) => state.connection.status === "reconnecting");
    phone.clock.advance(RETRY_FIRST_MS);
    const retried = await read;
    if (team) {
      expect(retried).toMatchObject({ item: { detail: null } });
      expect(retried).not.toHaveProperty("item.input");
    } else expect(retried).toMatchObject({ item: { input, detail } });
    client.follow(cached);
    expect.soft(client.state.transcripts[cached]?.status).toBe("loading");
    for (const key of [open, cached]) {
      await until(
        client,
        ({ transcripts }) => transcripts[key]?.status === "ready" && !transcripts[key].behind,
      );
      if (marked)
        expect.soft(client.record(key)!.messages[0]).not.toHaveProperty("directInstruction");
      if (!team) continue;
      expect
        .soft(client.record(key)!.items[0])
        .toMatchObject({ status: "completed", detail: null });
      expect.soft(client.state.transcripts[key]?.runs[0]?.steps[0]).toMatchObject({
        status: "done",
        result: { text: "" },
      });
    }
  },
);

it("#5913: from an older engine, open chats go on from their cursors when the first teammate joined meanwhile", async () => {
  const path = join(tempDir("older-engine-"), "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  const credential = addDevice(record, db, null, ["read", "operate", "manage"]);
  db.close();
  const { port } = await serve(record);
  // An engine from before `settledPrompts` doesn't echo it.
  const reshape = ({ t, value }: Record<string, unknown>) => {
    if (t === "answer") delete (value as Record<string, unknown> | null)?.settledPrompts;
  };
  const phone = await peer(`ws://127.0.0.1:${port}/ws`, { credential, reshape });
  const { client } = phone;
  const chats = ["a", "b", "c"].map((id) => taskIdOf(createTask(record, id)));
  for (const key of chats) {
    client.follow(key);
    await until(client, (state) => state.transcripts[key]?.status === "ready");
  }
  phone.sockets.at(-1)!.socket.terminate();
  await until(client, (state) => state.connection.status === "reconnecting");
  const payload = { personId: "sam", name: "Sam", role: "member" };
  const joined = record.commit({ id: "join", kind: "person.join", payload, at: Date.now() });
  expect(joined.receipt.status).toBe("accepted");
  phone.clock.advance(RETRY_FIRST_MS);
  await until(client, (state) => state.connection.ownersAlone);
  await until(client, ({ transcripts }) =>
    chats.every((key) => transcripts[key]?.status === "ready" && !transcripts[key].behind),
  );
  expect(phone.sockets).toHaveLength(2);
  expect(phone.sockets[1]!.sent.filter(({ stream }) => stream === "task")).toEqual(
    chats.map((taskId) => ({ t: "follow", stream: "task", taskId, after: expect.any(Number) })),
  );
});
