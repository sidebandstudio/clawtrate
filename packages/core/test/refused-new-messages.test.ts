// A delete refused for messages its person hasn't seen, said by the error's own field and never by
// its words, also across a host; and the place it is held to, as a window sends it.
import { expect, it } from "vitest";
import {
  bridgeError,
  parseBridgeCommand,
  refusalFields,
  refusedActiveRun,
  refusedNewMessages,
} from "../src/index.ts";

const WORDS = "This chat has new messages.";

it("#5911: the refusal is known by its field, and crosses a host with it", () => {
  const refused = Object.assign(new Error(WORDS), { kind: "new-messages" });
  expect(refusedNewMessages(refused)).toBe(true);
  expect(refusedActiveRun(refused)).toBe(false);
  expect(refusalFields(refused)).toEqual({ kind: "new-messages" });
  const nothing = [undefined, undefined, undefined, undefined] as const;
  const thrown = bridgeError(WORDS, ...nothing, "new-messages");
  expect([refusedNewMessages(thrown), thrown.message]).toEqual([true, WORDS]);
  for (const other of [new Error(WORDS), { kind: "active-run" }, null, "new-messages"])
    expect(refusedNewMessages(other), String(other)).toBe(false);
});

const stamp = { gatewayId: "engine-a", target: 1 };
const chat = { type: "deleteTask", key: "task-1", stamp };
const review = {
  ...{ nameDigest: null, createdAt: 2, workspace: null, folder: "own" },
  ...{ sharedWith: [], sharedOmitted: 0 },
};

it("#7342: a delete carries which apps its question named, at most as many as an engine keeps", () => {
  const apps = { reviewedApps: 2, reviewedAppIds: ["lifts", "budget"] };
  const deletes = (given: object) => [
    { ...chat, ...given },
    {
      ...{ type: "deleteBot", botId: "otto", stamp, deleteFiles: true, typed: "Otto" },
      reviewed: { ...review, ...given },
    },
  ];
  for (const command of deletes(apps)) expect(parseBridgeCommand(command)).toEqual(command);
  const many = Array.from({ length: 101 }, (_, i) => `app-${i}`);
  for (const reviewedAppIds of ["lifts", [1], many])
    for (const command of deletes({ ...apps, reviewedAppIds }))
      expect(() => parseBridgeCommand(command)).toThrow("invalid app");
});

it("#5911: a delete carries the place its question was opened at, or none", () => {
  const bot = {
    ...{ type: "deleteBot", botId: "otto", stamp, deleteFiles: false },
    ...{ reviewed: review, typed: "Otto" },
  };
  expect(parseBridgeCommand({ ...chat, type: "readTaskDelete" })).toEqual({
    ...chat,
    type: "readTaskDelete",
  });
  for (const command of [chat, bot]) {
    expect(parseBridgeCommand(command)).toEqual(command);
    expect(parseBridgeCommand({ ...command, seen: 41 })).toEqual({ ...command, seen: 41 });
    for (const seen of [-1, 1.5, "41", null])
      expect(() => parseBridgeCommand({ ...command, seen })).toThrow("invalid place");
  }
});
