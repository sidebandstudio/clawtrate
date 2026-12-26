// A code for a person of the engine in use, on the desktop host (#3617): whom it is for goes to the
// engine as it was asked, the engine says why not in its own words, and the local network is turned
// on only when that is what a code for this app's own engine lacks. The engine is a stand-in.
import type { CodeFor } from "@clawtrate/core";
import { EngineRefusal, parseEngineLink, type EngineClient } from "@clawtrate/engine-client";
import { KEY_GONE } from "@clawtrate/engine/key-words";
import { LAN_NO_ADDRESS, lanPortTaken } from "@clawtrate/engine/wire";
import { expect, it } from "vitest";
import type { DevicesOn } from "../src/host/paired-devices.ts";
import { answerPersonCodeCommand } from "../src/main/person-code-commands.ts";

const PIN = "madeupPIN".padEnd(42, "q") + "A";
const LAN = `${[192, 168, 1, 20].join(".")}:4791`;
const SAM: CodeFor = { name: "Sam", role: "member" };
const TAKEN = "Someone here already has that name.";

const made = (more: object = {}) => ({
  code: "MADEUPCODEABCDEFGHIJ",
  host: LAN,
  pin: PIN,
  expiresAt: 1_000,
  codeId: "code-1",
  personId: "sam",
  ...more,
});
const far = () => made({ host: "studio.tailnet.example", pin: undefined });
const refuse = (words: string) => () => {
  throw new EngineRefusal(words);
};
type Answers = Record<string, (() => unknown)[]>;

/** The engine in use, which gives each call its next answer, the last one again and again. */
function engineOf(answers: Answers, on: Omit<DevicesOn, "client"> = { self: null }, phone = true) {
  const calls: [string, unknown][] = [];
  const client = {
    state: { connection: { phoneCodes: phone } },
    call: async (kind: string, payload: unknown) => {
      calls.push([kind, payload]);
      const left = answers[kind];
      if (left === undefined) throw new EngineRefusal("No such call.");
      return (left.length > 1 ? left.shift()! : left[0]!)();
    },
  } as unknown as EngineClient;
  return { on: { client, ...on }, calls };
}
const ask = (
  on: DevicesOn | null,
  { person = SAM, instead }: { person?: CodeFor; instead?: string } = {},
  caller = () => true,
) =>
  answerPersonCodeCommand(
    { type: "personCode", person, ...(instead !== undefined && { instead }) },
    on,
    caller,
  );

it("#3617: a code on this app's own engine is for the local network, and carries the pin and whom it is for", async () => {
  const { on, calls } = engineOf({ "person.invite": [made] });
  const answer = await ask(on);
  expect(calls).toEqual([["person.invite", { name: "Sam", role: "member", lan: true }]]);
  expect(answer).toEqual({
    kind: "made",
    link: expect.any(String),
    expiresAtMs: 1_000,
    codeId: "code-1",
    personId: "sam",
  });
  expect(parseEngineLink((answer as { link: string }).link)).toMatchObject({ host: LAN, pin: PIN });
});

it("#3617: the local network is turned on only when the engine has no address on it, and the code is asked for once more", async () => {
  const listens = () => ({ port: 4791, pin: PIN, addresses: [LAN] });
  const { on, calls } = engineOf({
    "person.invite": [refuse(LAN_NO_ADDRESS), made],
    "lan.on": [listens],
  });
  expect(await ask(on)).toMatchObject({ kind: "made" });
  expect(calls.map(([kind]) => kind)).toEqual(["person.invite", "lan.on", "person.invite"]);
  // What keeps it from listening is said, and no code asked for.
  for (const [lan, why] of [
    [refuse(lanPortTaken(4791)), { kind: "port-taken", port: 4791 }],
    [() => ({ ...listens(), addresses: [] }), { kind: "no-network" }],
  ] as const) {
    const off = engineOf({ "person.invite": [refuse(LAN_NO_ADDRESS)], "lan.on": [lan] });
    expect(await ask(off.on)).toEqual(why);
    expect(off.calls).toHaveLength(2);
  }
});

it("#3617: a refusal comes through in the engine's words, and turns nothing on", async () => {
  const { on, calls } = engineOf({ "person.invite": [refuse(TAKEN)] });
  expect(await ask(on)).toEqual({ kind: "refused", reason: TAKEN });
  expect(calls).toHaveLength(1);
  expect(await ask(engineOf({ "person.invite": [refuse(KEY_GONE)] }).on)).toEqual({
    kind: "no-key",
    why: "gone",
  });
  const lost = () => {
    throw new Error("The connection closed.");
  };
  expect(await ask(engineOf({ "person.invite": [lost] }).on)).toEqual({ kind: "failed" });
  // A link a device wouldn't read back is never handed on.
  for (const wrong of [{ pin: "short" }, { personId: undefined }])
    expect(await ask(engineOf({ "person.invite": [() => made(wrong)] }).on)).toEqual({
      kind: "failed",
    });
});

it("#3617: a port another program holds is said as one, also where this Mac's background engine refuses the code itself", async () => {
  const words = lanPortTaken(4791);
  const said = { kind: "port-taken", port: 4791 };
  for (const on of [{ self: null }, { self: "mine", thisMac: { homeId: "h" } }]) {
    const { on: used, calls } = engineOf({ "person.invite": [refuse(words)] }, on);
    expect(await ask(used)).toEqual(said);
    expect(calls).toHaveLength(1);
  }
  const again = engineOf({
    "person.invite": [refuse(LAN_NO_ADDRESS), refuse(words)],
    "lan.on": [() => ({ port: 4791, pin: PIN, addresses: [LAN] })],
  });
  expect(await ask(again.on)).toEqual(said);
});

it("#3617: another device for someone is asked for by who they are, once the open code before it has ended", async () => {
  const { on, calls } = engineOf({
    "person.device.code": [made],
    // Used meanwhile: it can't be ended, and needn't be.
    "person.invite.cancel": [refuse("No such code.")],
  });
  expect(await ask(on, { person: { personId: "sam" }, instead: "before" })).toMatchObject({
    kind: "made",
  });
  expect(calls).toEqual([
    ["person.invite.cancel", { codeId: "before" }],
    ["person.device.code", { personId: "sam", lan: true }],
  ]);
});

it("#3617: a code on another computer leads where this app reaches it, or where a phone would", async () => {
  const there = engineOf({ "person.invite": [far] }, { self: "mine" });
  expect(await ask(there.on)).toMatchObject({ kind: "made", host: "studio.tailnet.example" });
  expect(there.calls).toEqual([["person.invite", SAM]]);
  for (const on of [
    { self: "mine", ssh: { homeId: "h", name: "studio" } },
    { self: "mine", thisMac: { homeId: "h" } },
  ]) {
    const near = engineOf({ "person.invite": [far] }, on);
    expect(await ask(near.on)).toMatchObject({ kind: "made" });
    expect(near.calls).toEqual([["person.invite", { ...SAM, phone: true }]]);
    // Where no other computer can reach it there is no code to ask for.
    const none = engineOf({ "person.invite": [far] }, on, false);
    expect(await ask(none.on)).toEqual({ kind: "no-way-in" });
    expect(none.calls).toEqual([]);
  }
});

it("#3617: only the app's own page gets a code, and only while it is there", async () => {
  const { on, calls } = engineOf({
    "person.invite": [refuse(LAN_NO_ADDRESS), made],
    "person.invite.cancel": [() => null],
    "lan.on": [() => ({ port: 4791, pin: PIN, addresses: [LAN] })],
  });
  expect(await ask(null)).toEqual({ kind: "failed" });
  expect(await ask(on, {}, () => false)).toEqual({ kind: "failed" });
  expect(calls).toEqual([]);
  // Gone while the code before it ended, and while the local network came on.
  let left = 1;
  expect(await ask(on, { instead: "before" }, () => left-- > 0)).toEqual({ kind: "failed" });
  expect(calls.map(([kind]) => kind)).toEqual(["person.invite.cancel"]);
  left = 3;
  expect(await ask(on, {}, () => left-- > 0)).toEqual({ kind: "failed" });
  expect(calls.map(([kind]) => kind)).toEqual(["person.invite.cancel", "person.invite", "lan.on"]);
});
