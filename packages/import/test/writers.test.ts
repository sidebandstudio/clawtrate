// Who wrote each message of an OpenClaw chat, as the reader says it: by the chat's key and entry, or
// by the message's own fields.
import { expect, it } from "vitest";
import { toMessage } from "../src/message.ts";
import { withWriters, writerByKey } from "../src/writers.ts";
import { all, message } from "./make-home.ts";

/** Where WhatsApp's own ids of groups end. */
const GROUP_HOST = "g.us";

it.each([
  ["telegram:group:-7", "person"],
  ["telegram:group:-7:topic:3", "person"],
  ["telegram:work:group:-7", "person"],
  ["discord:channel:7", "person"],
  ["slack:channel:c1:thread:17.2", "person"],
  ["group:abc", "person"],
  [`1203@${GROUP_HOST}`, "person"],
  ["discord:guild-1:channel-2", "person"],
  ["telegram:direct:99", "person"],
  ["telegram:work:dm:99", "person"],
  ["direct:99", "person"],
  ["hook:5f0c", "webhook"],
  ["main", undefined],
  ["main:thread:17.2", undefined],
  ["global", undefined],
  ["dashboard:1", undefined],
  ["cron:job:run:1", undefined],
  ["subagent:1", undefined],
  ["agent:other:discord:channel:7", undefined],
])("a chat kept under %s is written by: %s", (key, who) => {
  expect(writerByKey(`agent:main:${key}`)?.who).toBe(who);
});

it("a webhook has the name its chat's key gives it", () => {
  expect(writerByKey("agent:main:hook:gmail:m1")).toEqual({ who: "webhook", name: "gmail" });
});

const APP = { messageProvider: "webchat", senderId: "1", senderName: "Sam" };
const typed = { requesterOrigin: APP };
const service = (senderIsOwner: boolean, senderName: string) => ({
  senderIsOwner,
  senderName,
  transport: { channel: "telegram" },
});
const profile = { requesterOrigin: { ...APP, operatorProfileId: "p" } };
const by = (id: string) => ({ ...typed, transport: { clients: [{ id }] } });
const OWNER = { who: "owner" };
const ROBIN = { who: "person", name: "Robin" };

const writers = async (key: string, chatType: string | undefined, metas: object[]) => {
  const rows = async function* () {
    for (const [seq, { provenance, ...meta }] of metas.entries() as Iterable<
      [number, { provenance?: string }]
    >) {
      const kept = { __openclaw: meta, ...(provenance && { provenance: { kind: provenance } }) };
      yield toMessage(message(`m${seq}`, "user", "Hello", kept), { home: "h", seq }, 0)!;
    }
  };
  const read = await all(withWriters(`agent:main:${key}`, chatType, rows()));
  expect(read.every((each) => !("said" in each))).toBe(true);
  return read.map(({ writer }) => writer);
};

it.each<[string, object, object | undefined]>([
  ["typed in the app or a Terminal", typed, OWNER],
  ["typed in an app that names itself", by("openclaw-tui"), OWNER],
  ["sent by another program", by("gateway-client"), undefined],
  ["with no sender", { requesterOrigin: { messageProvider: "webchat" } }, undefined],
  ["from another chat", { ...typed, provenance: "inter_session" }, undefined],
  ["from a profile not known to be the owner's", profile, undefined],
  ["from the owner's profile", { ...profile, senderIsOwner: true }, OWNER],
  ["suggested by someone else", { ...typed, suggestedBy: { id: "2" } }, undefined],
  ["a group's", { senderUsername: "Robin", requesterOrigin: { chatType: "group" } }, ROBIN],
  ["through a service", service(false, "Robin"), undefined],
  ["with nothing said of it", {}, undefined],
])("a message of the main chat %s", async (_, meta, writer) => {
  expect(await writers("main", "group", [meta])).toEqual([writer]);
});

it("a message through a service in a main chat is nobody's known, whatever OpenClaw says of its sender", async () => {
  const said = [service(true, "Sam"), service(false, "Robin"), service(true, "Robin"), typed];
  expect(await writers("main", "direct", said)).toEqual([undefined, undefined, undefined, OWNER]);
});

it("a one-to-one chat marks each message with no name after the first, until somebody is named", async () => {
  const kim = { senderName: "Kim" };
  const person = { who: "person" };
  const same = { who: "person", same: true };
  const named = { who: "person", name: "Kim" };
  const said = [{}, {}, {}, kim, {}, {}];
  const marked = [person, same, same, named, person, same];
  expect(await writers("telegram:direct:99", "direct", said)).toEqual(marked);
  const each = [person, person, person, named, person, person];
  expect(await writers("telegram:group:-7", "group", said)).toEqual(each);
  const webhook = { who: "webhook", name: "direct" };
  expect(await writers("hook:direct:7", undefined, [{}, {}])).toEqual([webhook, webhook]);
});

it("a chat only its entry calls a group has each sender's name", async () => {
  expect(await writers("plugin:7", "group", [{ senderName: "Robin" }, {}])).toEqual([
    ROBIN,
    { who: "person" },
  ]);
  expect(await writers("main", "group", [{ senderName: "Robin" }])).toEqual([undefined]);
});
