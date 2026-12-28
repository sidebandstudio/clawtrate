// What a connection's app is told of what its person may not ask for, so it offers none of it: the
// engine's computer (`cantRunComputer`), what is its owner's alone (`ownersAlone`), and each paired
// device they can't rename or remove (`cantChange`, and `mayRemove`). Each is held to what the engine answers. Each
// person here is a stand-in written into the row. No agent runs.
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { COMPUTER_KINDS, IMPORT_KINDS, OWNERS_KINDS, PEOPLE_KINDS } from "../src/devices/roles.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { commandScope, readScope } from "../src/wire/scopes.ts";
import type { Scope } from "../src/wire/frames.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, owner, serve, type Frame, type Peer } from "./socket.ts";

const DEVICES: Scope[] = ["read", "operate", "manage"];

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}
let ids = 0;
async function request(peer: Peer, t: "call" | "command" | "read", kind: string, payload: Frame) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => (frame.t === "answer" || frame.t === "result") && frame.id === id);
}

/**
 * An engine and the apps on it: its owner's, three people's, one nobody marked, one that joined
 * since the team began and waits to be marked, and one marked as the owner's. `more`: whose another
 * device each is, by its id in `others`.
 */
async function people(more: readonly string[] = []) {
  const path = recordPath();
  const record = testRecord(path);
  onTestFinished(() => record.close());
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const tokens = {
    manager: addDevice(record, db, "kit", DEVICES),
    member: addDevice(record, db, "sam", DEVICES),
    second: addDevice(record, db, "noor", DEVICES),
    nobody: addDevice(record, db, null, DEVICES),
    waiting: addDevice(record, db, null, DEVICES, false, Date.now()),
    marked: addDevice(record, db, null, DEVICES, true),
  };
  const others = more.map((person) => {
    addDevice(record, db, person, DEVICES);
    return String(db.prepare("SELECT id FROM devices ORDER BY rowid DESC LIMIT 1").get()!.id);
  });
  const server = await serve(record, { macComputer: true });
  const peers: Record<string, Peer> = { owner: await owner(server.port) };
  const idOf = (where: string) =>
    String(db.prepare(`SELECT id FROM devices WHERE ${where}`).get()!.id);
  const device: Record<string, string> = {
    manager: idOf("person_id = 'kit'"),
    member: idOf("person_id = 'sam'"),
    second: idOf("person_id = 'noor'"),
    nobody: idOf("person_id IS NULL AND owner_device = 0 AND created_at = 0"),
    waiting: idOf("person_id IS NULL AND owner_device = 0 AND created_at > 0"),
    marked: idOf("owner_device = 1"),
  };
  const enter = async (who: keyof typeof tokens) => {
    const peer = await connect(server.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: tokens[who] });
    await until(peer, (frame) => frame.t === "welcome");
    peers[who] = peer;
  };
  for (const who of Object.keys(tokens)) await enter(who as keyof typeof tokens);
  const team = () => {
    addPerson(db, "kit", "manager");
    addPerson(db, "sam");
    addPerson(db, "noor", "owner");
  };
  /** Which of the words each app is told, on the connection it has. */
  const told = async () => {
    const words: Record<string, string[]> = {};
    for (const [who, peer] of Object.entries(peers)) {
      peer.send({ t: "follow", stream: "shell" });
      const shell = await until(peer, (frame) => frame.t === "shell");
      peer.send({ t: "unfollow", stream: "shell" });
      words[who] = ["onlyReads", "cantRunComputer", "ownersAlone"].filter(
        (word) => shell[word] === true,
      );
    }
    return words;
  };
  /** The devices `who` is told they can't change, by whose each is; null where they get no list. */
  const kept = async (who: string) => {
    const { ok, value } = await request(peers[who]!, "read", "devices.list", {});
    if (ok !== true) return null;
    const listed = value as { id: string; cantChange?: true }[];
    expect(listed).toHaveLength(Object.keys(device).length);
    return Object.keys(device).filter(
      (whose) => listed.find((each) => each.id === device[whose])!.cantChange === true,
    );
  };
  return { peers, device, others, enter, team, told, kept };
}

/** The answers by which the engine says that a request isn't for that person or device. */
const NOT_THEIRS =
  /^(not allowed$|Only the owner can do this\.|This device isn't marked as yours|To add a device of yours)/;

it("#3617: what an app is told of the engine's computer and of the owner's own is what the engine answers it, for every kind", async () => {
  const { peers, team, told } = await people();
  team();
  const words = await told();
  // `device.code.create` has a rule of its own beside the roles': its codes are for the original
  // owner's devices.
  const owners = [...IMPORT_KINDS, ...OWNERS_KINDS, "device.code.create"];
  const computers = [...COMPUTER_KINDS, ...PEOPLE_KINDS].filter((kind) => !owners.includes(kind));
  for (const [who, peer] of Object.entries(peers)) {
    const says = (word: string) => words[who]!.includes(word);
    const refused = async (kind: string) => {
      const t = commandScope(kind) ? "command" : readScope(kind) ? "read" : "call";
      const { ok, reason } = await request(peer, t, kind, {});
      return ok !== true && NOT_THEIRS.test(String(reason));
    };
    for (const kind of owners)
      expect(await refused(kind), `${who} ${kind}`).toBe(says("ownersAlone"));
    // A device nobody marked is told that it only reads, which leaves out more.
    for (const kind of computers)
      expect(await refused(kind), `${who} ${kind}`).toBe(
        says("cantRunComputer") || says("onlyReads"),
      );
  }
});

it("#3617: each person's app is told what of the engine is not theirs to change, by the role they have now", async () => {
  const { peers, enter, team, told } = await people();
  team();
  const every = {
    owner: [],
    marked: [],
    second: ["ownersAlone"],
    manager: ["cantRunComputer", "ownersAlone"],
    member: ["cantRunComputer", "ownersAlone"],
    nobody: ["onlyReads", "ownersAlone"],
    waiting: ["cantRunComputer", "ownersAlone"],
  };
  expect(await told()).toEqual(every);
  // Given another role, their device is connected again by the engine, and its shell goes by that.
  for (const [role, words] of [
    ["owner", ["ownersAlone"]],
    ["manager", every.manager],
    ["member", every.member],
  ] as const) {
    const was = peers.manager!;
    const set = { personId: "kit", role };
    expect(await request(peers.owner!, "command", "person.role.set", set)).toMatchObject({
      ok: true,
    });
    expect(await was.closed, role).toBe(1001);
    await enter("manager");
    expect(await told(), role).toEqual({ ...every, manager: words });
  }
});

it("#6461: only a team Owner may make the computer ask about free models again", async () => {
  const { peers, team } = await people();
  team();
  const set = (who: string, payload: Record<string, boolean>) =>
    request(peers[who]!, "command", "settings.set", payload);
  const owners = ["owner", "marked", "second"];
  expect(await set("owner", { freeModels: true })).toMatchObject({ ok: true });
  for (const who of Object.keys(peers).filter((each) => !owners.includes(each))) {
    const result = await set(who, { resetFreeModels: true });
    expect(result.ok, who).toBe(false);
    expect(String(result.reason), who).toMatch(NOT_THEIRS);
  }
  for (const who of owners) {
    expect(await set(who, { resetFreeModels: true }), who).toMatchObject({ ok: true });
    expect(await set("owner", { freeModels: true })).toMatchObject({ ok: true });
  }
});

it("#5467: with a team, OpenCode's free models are an Owner's to choose: the engine refuses everyone else, whose app is told so", async () => {
  const { peers, team, told } = await people();
  team();
  const words = await told();
  const choose = (who: string) =>
    request(peers[who]!, "command", "settings.set", { freeModels: true });
  const owners = ["owner", "marked", "second"];
  for (const who of Object.keys(peers).filter((each) => !owners.includes(each))) {
    const { ok, reason } = await choose(who);
    expect(ok, who).toBe(false);
    expect(String(reason), who).toMatch(NOT_THEIRS);
    expect(
      words[who]!.some((word) => word === "cantRunComputer" || word === "onlyReads"),
      who,
    ).toBe(true);
  }
  for (const who of owners) expect(await choose(who), who).toMatchObject({ ok: true });
});

it("#3617: a listed device says it can't be changed where renaming and removing it are refused, and only there", async () => {
  const { peers, device, team, kept } = await people();
  team();
  const all = Object.keys(device);
  expect(await kept("owner")).toEqual([]);
  expect(await kept("marked")).toEqual([]);
  expect(await kept("second")).toEqual(["marked"]);
  expect(await kept("manager")).toEqual(all);
  for (const who of Object.keys(peers)) {
    const cant = await kept(who);
    if (cant === null) continue;
    for (const whose of all) {
      const deviceId = device[whose]!;
      const renamed = await request(peers[who]!, "call", "device.rename", {
        ...{ deviceId, name: `${whose}, by ${who}` },
      });
      expect(renamed.ok, `${who} renames ${whose}`).toBe(!cant.includes(whose));
    }
  }
  const removes = async (who: string, whose: string) =>
    (await request(peers[who]!, "call", "device.revoke", { deviceId: device[whose]! })).ok;
  expect(await removes("manager", "member")).toBe(false);
  expect(await removes("second", "marked")).toBe(false);
  expect(await removes("second", "member")).toBe(true);
});

it("#3617: beside a device they can't rename, another of their own says that they may remove it, and the engine takes that", async () => {
  const { peers, device, others, team } = await people(["kit", "noor"]);
  const [managers, seconds] = others as [string, string];
  const listed = async (who: string) => {
    const { value } = await request(peers[who]!, "read", "devices.list", {});
    return (value as { id: string; cantChange?: true; mayRemove?: true }[]).flatMap((each) =>
      each.mayRemove ? [each] : [],
    );
  };
  for (const who of Object.keys(peers)) if (who !== "member") expect(await listed(who)).toEqual([]);
  team();
  for (const who of ["owner", "marked", "second"]) expect(await listed(who), who).toEqual([]);
  // Their own device in use isn't another, and one that is nobody's has none.
  expect(await listed("manager")).toMatchObject([{ id: managers, cantChange: true }]);
  const removes = async (deviceId: string) =>
    (await request(peers.manager!, "call", "device.revoke", { deviceId })).ok;
  for (const id of [seconds, device.member!, device.nobody!, device.marked!])
    expect(await removes(id)).toBe(false);
  expect(await removes(managers)).toBe(true);
  expect(await listed("manager")).toEqual([]);
});

it("#3617: with one person on the engine no app is told any of it", async () => {
  const { peers, told, kept } = await people();
  const words = await told();
  for (const who of Object.keys(peers)) {
    expect(words[who], who).toEqual([]);
    expect(await kept(who), who).toEqual([]);
  }
});
