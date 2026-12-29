// A client through an update whose new version migrates the record and never opens: that version
// turns every connection away while it is closed, so the client never holds anything of it; what
// the client tries to send meanwhile is refused by the client itself, as not connected, so nothing
// reaches an engine; and once the record is put back and the engine opens again, the client holds
// what a fresh one does.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import type { ClawtrateState } from "@clawtrate/core";
import { startEngine } from "@clawtrate/engine";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { askControl } from "../../engine/src/control.ts";
import { CLOSED_MS } from "../../engine/src/record-switch.ts";
import { SCHEMA_VERSION } from "../../engine/src/schema.ts";
import { BEFORE_LAST_MIGRATION } from "../../engine/test/helpers.ts";
import { freePort } from "../../engine/test/socket.ts";
import { bot, connected, manualClock, peer, SECRET, until } from "./engine.ts";

const addressOf = (engine: { port: number }) => `ws://127.0.0.1:${engine.port}/ws`;

/** The messages a task's conversation holds, by id and who wrote them. */
const held = (state: ClawtrateState, key: string) =>
  (state.transcripts[key]?.items ?? []).map((item) => `${item.role} ${item.id}`);

describe("a client through an update whose new version never opened", () => {
  it("never holds what that start had, sends nothing to it, and after the record is put back holds what a fresh client does", async () => {
    const home = join(tempDir("restore-"), "home");
    const platform = process.platform;
    const base = {
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      env: {},
      port: 0,
      control: { platform },
    };
    const status = async () =>
      (await askControl(home, { request: "status" }, platform).catch(() => undefined))?.reason;
    const settling = async () => {
      while ((await status()) !== "settling") await new Promise((done) => setImmediate(done));
    };

    // Open, with a bot, a task and a message.
    // On a port no other test's server is given while it is closed.
    const port = await freePort();
    const first = await startEngine({ ...base, port, clock: manualClock(), version: "1.0.0" });
    const me = await peer(addressOf(first));
    const start = me.client.state.connection.engineStartId;
    const botId = await bot(me);
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    await me.apply({ type: "openSession", key });
    await me.apply({ type: "sendMessage", key, text: "Before", mode: "auto", attachmentIds: [] });
    await until(me.client, (state) => held(state, key).length === 1);
    await first.close();
    // As the release before the last migration left it.
    const lower = new DatabaseSync(join(home, "record.sqlite"));
    // Its mark too: that release opened it to apps at its own schema.
    lower.exec(
      `${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${SCHEMA_VERSION - 1}' WHERE key IN ('schema_version', 'opened_for_schema');`,
    );
    lower.close();

    // The new version migrates and stays closed: the client is turned away, and what it sends waits.
    const stop = new AbortController();
    const second = startEngine({
      ...base,
      // Only this start needs to turn connections away at the original address.
      port: first.port,
      clock: manualClock(),
      version: "2.0.0",
      stop: stop.signal,
    });
    await settling();
    for (let tries = 0; tries < 3; tries += 1) me.clock.advance(30_000);
    expect(me.client.state.connection.status).not.toBe("connected");
    await expect(
      me.apply({ type: "sendMessage", key, text: "Meanwhile", mode: "auto", attachmentIds: [] }),
    ).rejects.toThrow(
      "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
    );
    // It never opens: stopped while closed, it puts the record back.
    stop.abort();
    await expect(second).rejects.toThrow("stopped before it opened");

    // The engine opens again on the record put back.
    const clock = manualClock();
    const third = startEngine({ ...base, clock, version: "2.0.0" });
    await settling();
    clock.advance(CLOSED_MS);
    const engine = await third;
    onTestFinished(() => engine.close());
    me.routeTo({ address: addressOf(engine) });
    while (me.client.state.connection.status !== "connected") {
      me.clock.advance(30_000);
      await new Promise((done) => setImmediate(done));
    }
    await connected(me.client);
    expect(me.client.state.connection.engineStartId).not.toBe(start);
    expect(me.sockets.at(-1)!.requested).toBe(addressOf(first));
    const fresh = await peer(addressOf(engine));
    await connected(fresh.client);
    await fresh.apply({ type: "openSession", key });
    await until(fresh.client, (state) => held(state, key).length === 1);
    expect(held(me.client.state, key)).toEqual(held(fresh.client.state, key));
  });
});
