// A real engine with a team, for the tests of what each person may do: stand-in people, no real ones.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ScriptStep } from "@clawtrate/agents";
import type { ClawtrateState } from "@clawtrate/core";
import { addDevice, addPerson, testRecord } from "../../engine/test/helpers.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

const WAITS: ScriptStep[] = [{ type: "pause", ms: 600_000 }];
const sleep = () => new Promise<void>(() => {});

/** An engine with one bot, on which the owner has a chat, and the owner's app there. */
export async function alone() {
  const e = await engine([[{ type: "say", pieces: ["Done."] }]]);
  const me = await peer(e.address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  await say(me, key, "Go");
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  return { e, me, botId, key };
}

export async function say(who: Peer, key: string, text: string) {
  await who.apply({ type: "openSession", key });
  await who.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
}

/**
 * The same engine with a team: the owner's app, and Sam's, in the role given, whose own chat is
 * `own`. With `asks` false the bot's program can't be held to ask first, so no Member can use it.
 * `before`: a message in the owner's chat from a device nobody marked, sent before the team, or what
 * changes the record while no engine has it open. `people`: the owner may change what each may do.
 */
export async function team(
  asks = true,
  role: "member" | "manager" | "owner" = "member",
  before?: string | ((db: DatabaseSync, botId: string, home: string) => void),
  people = false,
) {
  const { e, me, botId, key } = await alone();
  me.client.stop();
  await e.close();
  const path = join(e.home, "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  if (typeof before === "string") {
    const { at } = db.prepare("SELECT max(occurred_at) AS at FROM events").get() as { at: number };
    record.commit({
      ...{ id: "before", kind: "message.send", payload: { taskId: key, text: before } },
      ...{ at: at + 1, from: { allowed: "manage", owner: false } },
    });
  }
  addPerson(db, "sam", role);
  const credential = addDevice(record, db, "sam", [
    "read",
    "operate",
    ...(role === "member" ? [] : (["manage"] as const)),
  ]);
  /** One of the owner's kind of devices, from before the team, that nobody was given. */
  const unmarked = addDevice(record, db, null, ["read", "operate", "manage"]);
  if (typeof before === "function") before(db, botId, e.home);
  db.close();
  record.close();
  const agent = { clock: { sleep }, capabilities: { asksEveryTime: asks } };
  const shared = await engine([WAITS, WAITS], { home: e.home, agent, people });
  const [owner, sam] = [await peer(shared.address), await peer(shared.address, { credential })];
  await connected(owner.client);
  await connected(sam.client);
  const { key: own } = await sam.apply({ type: "newTask", botId, label: "Mine" });
  for (const { client } of [sam, owner]) await until(client, (state) => row(state, own));
  return { address: shared.address, owner, sam, credential, unmarked, botId, key, own };
}

/** A chat as the sidebar has it. */
export const row = (state: ClawtrateState, key: string) =>
  Object.values(state.tasksByBot)
    .flat()
    .find((task) => task.key === key);

/** The engine is paused after the first request, so the newer ones can stay queued. */
export async function fillTeamHistory(client: Peer["client"], taskId: string, botId: string) {
  for (let i = 0; i < 101; i++)
    await client.command("task.handTo", { taskId, botId, text: "Next " + i });
}
