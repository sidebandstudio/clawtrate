// A file that two devices of one person may have in a draft (#8907): the first sent it with a message
// and never heard whether that arrived, and the second took the message back. Taken off on one of
// them, it stays with the other. Against a real engine in this process and a paired phone.
import { randomUUID } from "node:crypto";
import type { ScriptStep } from "@clawtrate/agents";
import {
  AttachmentStore,
  unsureSend,
  type AttachmentInfo,
  type BridgeSession,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { SENDS_ITSELF_MS } from "../src/client.ts";
import { createEngineSession, ENGINE_ATTACHMENTS, RETRY_MAX_MS } from "../src/index.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

const DAY = 24 * 60 * 60_000;
const NAMES = ["computer", "phone"] as const;
type Name = (typeof NAMES)[number];

/** One device: its app, and the window that shows the chat. */
type Device = { me: Peer; store: AttachmentStore; window: BridgeSession };

/** A window of the app `me` on the chat, which knows nothing of an earlier one, as after a restart. */
async function open(me: Peer, key: string): Promise<Device> {
  const store = new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS });
  const window = createEngineSession(me.client, { attachments: store });
  await window.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  return { me, store, window };
}

/** `files` are the engine's, kept with the draft; `added` are the device's own. */
const send = (
  { window }: Device,
  key: string,
  text: string,
  files: AttachmentInfo[] = [],
  added: string[] = [],
) =>
  window.apply({
    ...{ type: "sendMessage", key, text, mode: "queue", engineFiles: files },
    attachmentIds: [...files.map(({ id }) => id), ...added],
  });
const add = ({ store }: Device, name: string) =>
  store.add({ fileName: name, mimeType: "text/plain" }, name.length, () =>
    Buffer.from(name).toString("base64"),
  ).id;
const messageOf = ({ me }: Device, key: string, text: string) =>
  me.client.record(key)?.messages.find((each) => each.text === text);
const takeOff = ({ window }: Device, { id }: AttachmentInfo) =>
  window.apply({ type: "releaseAttachments", attachmentIds: [id] });

/**
 * A computer and a phone of one person in a chat whose bot is busy. The computer has a draft with
 * seeds.txt, which the engine keeps, and sends it. The phone takes the message back before the
 * computer hears that it arrived, so both have a draft with that file. `older`: the phone's
 * app is from before a take-back had an id of its own.
 */
async function inBothDrafts({ older = false } = {}) {
  const busy: ScriptStep[] = [{ type: "pause", ms: 1 }];
  const agent = { clock: { sleep: () => new Promise<void>(() => {}) } };
  let running = await engine([busy], { agent });
  /** Everything the engine sent the phone. */
  const told: string[] = [];
  const owner = await peer(running.address);
  const botId = await bot(owner);
  const { key } = await owner.apply({ type: "newTask", botId, label: "Plan" });
  const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
  const paired = await peer(running.address, {
    pair: { code, name: "iPhone" },
    reshape: (frame) => void told.push(JSON.stringify(frame)),
  });
  await connected(paired.client);
  const devices = { computer: await open(owner, key), phone: await open(paired, key) };
  const { computer, phone } = devices;
  await send(computer, key, "Please wait");

  const { messageId } = await send(computer, key, "First", [], [add(computer, "seeds.txt")]);
  await until(owner.client, () => messageOf(computer, key, "First"));
  const back = await computer.window.apply({ type: "takeBackMessage", key, messageId });
  const file = back.attachments[0]!;

  owner.hold.when = ({ t }) => t === "result" || t === "answer" || t === "task.events";
  const sending = send(computer, key, "Plant these", [file]).then(
    () => null,
    (error: unknown) => error,
  );
  const there = await until(paired.client, () => messageOf(phone, key, "Plant these"));
  owner.client.pause();
  owner.clock.advance(SENDS_ITSELF_MS);
  expect(unsureSend(await sending)).toBe(true);
  if (older) await paired.client.command("queued.take-back", { messageId: there.id });
  else {
    const draft = await phone.window.apply({ type: "takeBackMessage", key, messageId: there.id });
    expect(draft.attachments).toEqual([file]);
  }
  /** The computer's connection is back. */
  const online = async () => {
    owner.hold.when = null;
    owner.hold.frames = [];
    owner.client.retry();
    await connected(owner.client);
  };
  /** The app of `name` starts again. */
  const restart = async (name: Name) => {
    // The computer's as a whole: a new app has nothing of what the last one knew.
    const me = name === "computer" ? await peer(running.address) : paired;
    await connected(me.client);
    devices[name] = await open(me, key);
  };
  /** The engine starts again, with both devices connected. */
  const restartEngine = async () => {
    await running.close();
    running = await engine([busy], { agent, home: running.home });
    for (const { me } of [computer, phone]) {
      await until(me.client, (state) => state.connection.status === "reconnecting");
      me.routeTo(running);
      me.clock.advance(RETRY_MAX_MS);
      await connected(me.client);
    }
  };
  const later = (ms: number) => running.clock.advance(ms);
  return { key, file, devices, online, restart, restartEngine, later, told };
}

/** Whether the engine still has the file, once it has answered all `device` asked before. */
const isThere = ({ me }: Device, key: string, { id }: AttachmentInfo) =>
  me.client.read("task.file", { taskId: key, fileId: id, offset: 0 }).then(
    () => true,
    () => false,
  );

/** What `device` sends of its draft arrives with exactly `names`. */
async function arrives(
  device: Device,
  key: string,
  files: AttachmentInfo[],
  names: string[],
  added: string[] = [],
) {
  const text = `Sent with ${names.join(", ") || "nothing"} ${randomUUID()}`;
  await send(device, key, text, files, added);
  const sent = await until(device.me.client, () => messageOf(device, key, text));
  expect(sent.files.map(({ name }) => name)).toEqual(names);
  for (const { id, name } of sent.files) {
    const read = await device.me.client.read("task.file", { taskId: key, fileId: id, offset: 0 });
    expect(Buffer.from((read as { bytes: string }).bytes, "base64").toString()).toBe(name);
  }
}

describe.each([
  ["computer", "phone"],
  ["phone", "computer"],
] as const)("a file in two drafts, taken off on the %s", (one, other) => {
  it(`#8907: stays in the draft on the ${other}, which sends it whole`, async () => {
    const { key, file, devices, online } = await inBothDrafts();
    await online();
    await takeOff(devices[one], file);
    // What the person took it off of goes without it.
    await arrives(devices[one], key, [], []);
    await arrives(devices[other], key, [file], ["seeds.txt"]);
  });

  it(`#8907: stays in the draft on the ${other} when it was taken off with no connection`, async () => {
    const { key, file, devices, online } = await inBothDrafts();
    if (one === "phone") {
      await online();
      devices.phone.me.client.pause();
    }
    await takeOff(devices[one], file);
    if (one === "phone") {
      devices.phone.me.client.retry();
      await connected(devices.phone.me.client);
    } else await online();
    await arrives(devices[one], key, [], []);
    await arrives(devices[other], key, [file], ["seeds.txt"]);
  });

  it.each([
    ["app on this device", [one]],
    ["app on both devices", NAMES],
  ] as const)(
    `#8907: stays in the draft on the ${other} when the %s started again before`,
    async (_, names) => {
      const { key, file, devices, online, restart } = await inBothDrafts();
      await online();
      for (const name of names) await restart(name);
      await takeOff(devices[one], file);
      await arrives(devices[one], key, [], []);
      await arrives(devices[other], key, [file], ["seeds.txt"]);
    },
  );

  it(`#8907: stays in the draft on the ${other} when the engine started again before`, async () => {
    const { key, file, devices, online, restartEngine } = await inBothDrafts();
    await online();
    await restartEngine();
    await takeOff(devices[one], file);
    await arrives(devices[one], key, [], []);
    await arrives(devices[other], key, [file], ["seeds.txt"]);
  });

  it(`#8907: stays in the draft on the ${other} with an app from before on either device`, async () => {
    const { key, file, devices, online } = await inBothDrafts({ older: true });
    await online();
    // As every app so far asks for it.
    const asked = devices[one].me.client.call("file.drop", { fileId: file.id });
    await expect(asked).rejects.toThrow("That file may be in a draft on another device.");
    await arrives(devices[one], key, [], []);
    await arrives(devices[other], key, [file], ["seeds.txt"]);
  });

  it(`#8907: stays in the draft on the ${other} when that sent it and took it back once more`, async () => {
    const { key, file, devices, online } = await inBothDrafts();
    await online();
    const { messageId } = await send(devices[other], key, "Again", [file]);
    await until(devices[other].me.client, () => messageOf(devices[other], key, "Again"));
    await devices[other].window.apply({ type: "takeBackMessage", key, messageId });
    await takeOff(devices[one], file);
    await arrives(devices[one], key, [], []);
    await arrives(devices[other], key, [file], ["seeds.txt"]);
  });

  it(`#8907: added again there it goes as its own file, and the ${other} keeps the one it has`, async () => {
    const { key, file, devices, online } = await inBothDrafts();
    await online();
    await takeOff(devices[one], file);
    await arrives(devices[one], key, [], ["seeds.txt"], [add(devices[one], "seeds.txt")]);
    await arrives(devices[other], key, [file], ["seeds.txt"]);
  });
});

it("#8907: a file in two drafts, taken off both, goes after its 30 days, and no app is told of the two", async () => {
  const { key, file, devices, online, later, told } = await inBothDrafts();
  await online();
  for (const name of NAMES) await takeOff(devices[name], file);
  for (const name of NAMES) expect(await isThere(devices[name], key, file)).toBe(true);
  later(31 * DAY);
  expect(await isThere(devices.phone, key, file)).toBe(false);
  expect(told.join()).toContain("files.returned");
  expect(told.join()).not.toContain("twoDrafts");
});

it.each(NAMES)(
  "#8907: a file sent and taken back on the %s alone still goes from the engine at once when taken off",
  async (name) => {
    const { key, devices, online } = await inBothDrafts();
    await online();
    const device = devices[name];
    const { messageId } = await send(device, key, "Beds", [], [add(device, "beds.txt")]);
    await until(device.me.client, () => messageOf(device, key, "Beds"));
    const back = await device.window.apply({ type: "takeBackMessage", key, messageId });
    const beds = back.attachments[0]!;
    expect(await isThere(device, key, beds)).toBe(true);
    await takeOff(device, beds);
    expect(await isThere(device, key, beds)).toBe(false);
  },
);
