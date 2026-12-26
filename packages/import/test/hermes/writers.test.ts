// Who wrote each message of a Hermes chat, from a made-up `state.db`.
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { readHermesHome } from "../../src/index.ts";
import { all } from "../make-home.ts";
import { addHermesChat, hermesDatabase } from "./make-hermes-home.ts";

const robin = { user_id: "9", user_name: "Robin" };
const NOBODY = { who: "person" };
const ROBIN = { who: "person", name: "Robin" };

it.each<[string, Parameters<typeof addHermesChat>[1], object | undefined]>([
  ["a direct message", { source: "telegram", kind: "dm", origin: robin }, ROBIN],
  ["one with no name", { source: "telegram", kind: "dm" }, NOBODY],
  [
    "one with no id of its own",
    { source: "telegram", kind: "dm", origin: robin, id: null },
    NOBODY,
  ],
  ["one from before kinds were kept", { source: "telegram", origin: robin }, NOBODY],
  [
    "one person's part of a group",
    { source: "slack", kind: "group", key: "agent:main:slack:group:-7:9", origin: robin },
    ROBIN,
  ],
  [
    "a group's shared chat",
    { source: "slack", kind: "group", key: "agent:main:slack:group:-7", origin: robin },
    NOBODY,
  ],
  ["a channel of a service it doesn't know", { source: "plugin", kind: "channel" }, NOBODY],
  [
    "a webhook",
    { source: "webhook", kind: "webhook", origin: { user_name: "gmail" }, id: null },
    { who: "webhook", name: "gmail" },
  ],
  ["another agent's", { source: "a2a", kind: "dm" }, NOBODY],
  ["a Terminal's", { source: "cli" }, undefined],
  ["an app's", { source: "local", kind: "dm", origin: { user_id: "uid:501" } }, undefined],
  ["another program's", { source: "api_server", kind: "dm" }, undefined],
])("a message of %s chat has the writer Hermes keeps", async (_, chat, writer) => {
  const dir = tempDir("hermes-writers-");
  const db = hermesDatabase(join(dir, "state.db"), 35);
  addHermesChat(db, chat);
  db.close();
  const messages = await all(readHermesHome(dir).bots[0]!.chats[0]!.messages());
  expect(messages.map((each) => each.writer)).toEqual([writer, undefined]);
});

it.each([
  ["dm", true],
  ["group", undefined],
])("a %s chat marks a message with no name after another such: %s", async (kind, same) => {
  const dir = tempDir("hermes-writers-");
  const db = hermesDatabase(join(dir, "state.db"), 35);
  const key = "agent:main:telegram:group:-7:9";
  const more = [null, "m-2", null, null];
  addHermesChat(db, { source: "telegram", kind, key, origin: robin, id: null, more });
  db.close();
  const messages = await all(readHermesHome(dir).bots[0]!.chats[0]!.messages());
  const next = same ? { ...NOBODY, same } : NOBODY;
  expect(messages.flatMap(({ writer }) => writer ?? [])).toEqual([
    NOBODY,
    next,
    ROBIN,
    NOBODY,
    next,
  ]);
});
