// `engine.update.check` and `engine.update` with `IN_APP_UPDATE` off, as engines before it had it:
// an engine that has never heard of them, whoever asks, though the program that would run the
// update is given. This build has it on; `update-calls.test.ts` has the calls so.
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { IN_APP_UPDATE, type StartUpdate } from "../src/update-calls.ts";
import { CALL_SCOPES, callScope } from "../src/wire/scopes.ts";
import { connect, owner, SECRET, type Frame, type Peer } from "./socket.ts";
import type * as UpdateCalls from "../src/update-calls.ts";

vi.mock("../src/update-calls.ts", async (actual) => ({
  ...(await actual<typeof UpdateCalls>()),
  IN_APP_UPDATE: false,
}));

/** The answer `peer` is sent to a call of `kind` under the id `id`, as it came on the wire. */
async function rawAnswer(peer: Peer, kind: string, id: string, payload: Frame): Promise<string> {
  const before = peer.texts.length;
  peer.send({ t: "call", id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id) break;
  }
  return peer.texts.slice(before).find((text) => (JSON.parse(text) as Frame).id === id)!;
}

describe("with the in-app update switched off", () => {
  it("is on in this build", async () => {
    const built = await vi.importActual<typeof UpdateCalls>("../src/update-calls.ts");
    expect(built.IN_APP_UPDATE).toBe(true);
  });

  it("off, gives neither call a scope", () => {
    expect(IN_APP_UPDATE).toBe(false);
    expect(callScope("engine.update")).toBe(undefined);
    expect(callScope("engine.update.check")).toBe(undefined);
    expect(Object.keys(CALL_SCOPES).filter((kind) => /^engine.*update/i.test(kind))).toEqual([]);
  });

  it("answers both calls as a call never heard of, to the owner and a paired phone, starting nothing", async () => {
    const started: string[] = [];
    const start: StartUpdate = async (args) => {
      started.push(args.join(" "));
      return '{"available":"9.0.0","current":"1.0.0"}';
    };
    const engine = await startEngine({
      home: join(tempDir("update-switch-"), "home"),
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      update: start,
    });
    onTestFinished(() => engine.close());
    const me = await owner(engine.port);
    const created = await rawAnswer(me, "device.code.create", "code", { host: null });
    const { code } = (JSON.parse(created) as { value: { code: string } }).value;
    const phone = await connect(engine.port);
    phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Pip's phone" } });
    expect(await phone.next()).toMatchObject({ t: "welcome", scopes: expect.any(Array) });
    for (const peer of [me, phone]) {
      const never = await rawAnswer(peer, "engine.never.heard.of", "ask-1", { now: true });
      expect(never).toBe('{"t":"answer","id":"ask-1","ok":false,"reason":"unknown call"}');
      expect(await rawAnswer(peer, "engine.update.check", "ask-1", {})).toBe(never);
      expect(await rawAnswer(peer, "engine.update", "ask-1", {})).toBe(never);
      expect(await rawAnswer(peer, "engine.update", "ask-1", { now: true })).toBe(never);
    }
    expect(started).toEqual([]);
    // Nothing the engine said to either, its welcome among it, mentions an update.
    for (const text of [...me.texts, ...phone.texts]) expect(text).not.toMatch(/update/i);
  });
});
