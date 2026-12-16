// The two update calls on an engine whose switch is off (`IN_APP_UPDATE`), as on Linux: neither has
// a scope or is answered, so an app takes the engine for one from before them, and the update
// program it was given never starts.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { callScope } from "../src/wire/scopes.ts";
import { owner, SECRET } from "./socket.ts";

import type * as UpdateCalls from "../src/update-calls.ts";

vi.mock("../src/update-calls.ts", async (actual) => ({
  ...(await actual<typeof UpdateCalls>()),
  IN_APP_UPDATE: false,
}));

describe("with the in-app update off", () => {
  it("neither call has a scope or an answer, and nothing starts", async () => {
    expect(callScope("engine.update")).toBeUndefined();
    expect(callScope("engine.update.check")).toBeUndefined();
    const started: string[] = [];
    const engine = await startEngine({
      home: tempDir("update-off-"),
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      update: async (args) => {
        started.push(args.join(" "));
        return '{"available":"2.0.0","current":"1.0.0"}';
      },
    });
    onTestFinished(() => engine.close());
    const me = await owner(engine.port);
    for (const kind of ["engine.update.check", "engine.update"]) {
      me.send({ t: "call", id: kind, kind, payload: { now: true } });
      let answer = await me.next();
      while (answer.t !== "answer" || answer.id !== kind) answer = await me.next();
      expect(answer).toMatchObject({ ok: false });
    }
    expect(started).toEqual([]);
  });
});
