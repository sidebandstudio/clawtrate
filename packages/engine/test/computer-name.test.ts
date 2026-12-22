// #4509: a computer's own name on a screen and in the engine's sentences, without a final ".local".
import { expect, it } from "vitest";
import { shownComputer } from "../src/computer-name.ts";
import { computerNames } from "../src/computer-names.ts";
import { createMachineHub } from "../src/remote.ts";
import type { EngineRecord } from "../src/record.ts";
import { testRecord } from "./helpers.ts";
import { manualClock, owner, serve } from "./socket.ts";

it.each([
  ["studio.local", "studio"],
  ["Studio-Mac.LOCAL.", "Studio-Mac"],
  ["studio", "studio"],
  ["studio.example.net", "studio.example.net"],
  ["local", "local"],
  [".local", ".local"],
  ["Ada's Mac", "Ada's Mac"],
])("#4509: %s is shown as %s", (name, shown) => {
  expect(shownComputer(name)).toBe(shown);
});

it("#4509: two computers that would share a name are each shown in full", () => {
  const known = ["studio.local", "Studio", "mini.local"];
  expect(known.map((name) => shownComputer(name, known))).toEqual([
    "studio.local",
    "Studio",
    "mini",
  ]);
  // The full name tells two of the same name no more apart than the short one.
  expect(shownComputer("mini.local", ["mini.local", "mini.local"])).toBe("mini");
});

/** A computer that joined to run bots, or a phone, as the engine keeps it. */
const joins = (record: EngineRecord, id: string, name: string, scope: "work" | "read" = "work") =>
  record.deviceRows().insert({
    id,
    name,
    scopes: [scope],
    tokenHash: id.padEnd(64, "0"),
    host: null,
    createdAt: 1,
    lastSeenAt: 1,
    claimed: true,
    pushAddress: null,
    pushChoices: null,
    pushKey: null,
  });

it("#4509: the engine's sentences compare its own computer with the ones that run its bots now", () => {
  const record = testRecord();
  const names = computerNames(record.deviceRows(), "studio.local");
  joins(record, "phone", "studio", "read");
  joins(record, "mini", "mini.local");
  expect([names.own(), names.machine("mini")]).toEqual(["studio", "mini"]);
  // Its own computer is one of those a joined one is compared with.
  expect(computerNames(record.deviceRows(), "mini").machine("mini")).toBe("mini.local");
  // A phone isn't one of them.
  expect(names.machine("phone")).toBeUndefined();
  joins(record, "other", "studio");
  expect([names.own(), names.machine("other")]).toEqual(["studio.local", "studio"]);
  record.deviceRows().remove("other");
  expect([names.own(), names.machine("other")]).toEqual(["studio", undefined]);
  expect(computerNames(record.deviceRows(), undefined).own()).toBeUndefined();
});

it("#4509: a move that is refused names the computer as shown, and in full beside its namesake", async () => {
  const record = testRecord();
  joins(record, "mini", "mini.local");
  const server = await serve(record, {
    clock: manualClock(),
    machines: createMachineHub({ names: () => [] }),
  });
  record.commit({
    id: "make",
    kind: "bot.create",
    payload: { name: "Pip", job: "", agent: "codex" },
    at: 1,
  });
  const me = await owner(server.port);
  const botId = record.view((state) => state.bots()).find((bot) => bot.name === "Pip")!.id;
  const move = async (id: string) => {
    me.send({
      t: "command",
      id,
      kind: "bot.relocate",
      payload: { botId, worksOn: "mini", subscription: "codex" },
    });
    return ((await me.next()) as { reason?: string }).reason;
  };
  expect(await move("one")).toBe("mini isn't connected, so Pip stayed where it was.");
  joins(record, "namesake", "mini");
  expect(await move("two")).toBe("mini.local isn't connected, so Pip stayed where it was.");
});
