// A bot whose model is asked again (#7313), as the app shows it from a real engine in this process:
// in the run's status line, until the next word, step or end, however the connection went meanwhile.
import type { ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { statusLineFor } from "../../ui/src/live.ts";
import { RETRY_FIRST_MS } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const TRYING: ScriptStep = {
  type: "trying_again",
  trying: { attempt: 3, of: 10, reason: "rate_limit" },
};
const HOLD: ScriptStep = { type: "pause", ms: 1 };
const NEXT: [string, ScriptStep][] = [
  ["word", { type: "say", pieces: ["The fern", " is fine."], unfinished: true }],
  ["step", { type: "work", id: "w", kind: "command", title: "Look" }],
  ["end", { type: "end", outcome: "finished" }],
];

/** A bot at work on `steps`, each pause of which lasts until `go`, in a chat two apps have open. */
async function working(steps: readonly ScriptStep[], options: Parameters<typeof peer>[1] = {}) {
  let go = () => {};
  onTestFinished(() => go());
  const clock = { sleep: () => new Promise<void>((resolve) => (go = resolve)) };
  const { address } = await engine([steps], { agent: { clock } });
  const me = await peer(address, options);
  const other = await peer(address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "createTask", botId, text: "Look", label: null });
  await connected(other.client);
  await other.apply({ type: "openSession", key });
  return { me, other, key, go: () => go() };
}

const run = (me: Peer, key: string) => me.client.state.transcripts[key]?.runs[0];
/** What the app says of a retry, once it has one on this connection. */
const shown = (me: Peer, key: string) =>
  until(me.client, ({ transcripts }) =>
    transcripts[key]?.behind ? null : transcripts[key]?.runs[0]?.retry,
  );
/** The run once the app has the word, the step or the end that came. */
const came = (me: Peer, key: string, what: string) =>
  until(me.client, ({ transcripts }) => {
    const found = transcripts[key]?.behind ? undefined : transcripts[key]?.runs[0];
    if (found === undefined) return null;
    if (what === "word") return found.text !== "" && found;
    if (what === "step") return found.steps.length > 0 && found;
    return found.state === "completed" && found;
  });
const line = (me: Peer, key: string) =>
  statusLineFor(run(me, key)!, me.client.state.transcripts[key]!, {
    connected: true,
    engine: true,
    interactive: true,
  }).phrase;
/** The app's connection cut, and what comes once it is back. */
const cut = async (me: Peer) => {
  me.sockets.at(-1)!.socket.terminate();
  await until(me.client, (state) => state.connection.status === "reconnecting");
  return async () => {
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
  };
};

describe("a run whose model is asked again", () => {
  it.each(NEXT)("#7313: the status line says so until the next %s", async (what, step) => {
    const { me, key, go } = await working([TRYING, HOLD, step, HOLD]);
    expect(await shown(me, key)).toEqual({ attempt: 3, of: 10, reason: "rate_limit" });
    expect(line(me, key)).toBe("Rate limited. Retrying, attempt 3 of 10");
    go();
    expect(await came(me, key, what)).not.toHaveProperty("retry");
    expect(line(me, key)).not.toContain("Retrying");
  });

  it.each(NEXT)(
    "#7313: a %s that came while the connection was lost ends it too",
    async (what, step) => {
      const { me, other, key, go } = await working([TRYING, HOLD, step, HOLD]);
      await shown(me, key);
      const back = await cut(me);
      go();
      await came(other, key, what);
      await back();
      expect(await came(me, key, what)).not.toHaveProperty("retry");
    },
  );

  it("#7313: one that goes on is shown again once the connection is back", async () => {
    const { me, key } = await working([TRYING, HOLD]);
    await shown(me, key);
    await (
      await cut(me)
    )();
    expect(await shown(me, key)).toMatchObject({ attempt: 3 });
    expect(line(me, key)).toBe("Rate limited. Retrying, attempt 3 of 10");
  });

  it("#7313: an app that doesn't say it reads it is never sent it, and its chat looks as before", async () => {
    const sent: unknown[] = [];
    const { me, other, key } = await working([TRYING, HOLD], {
      rewrite: (frame) => {
        if (frame.kind === "connection.understands")
          delete (frame.payload as Record<string, unknown>).tryingAgain;
      },
      drop: (frame) => (sent.push(frame.t), false),
    });
    await shown(other, key);
    // Answered after it: the engine tells every app at once.
    await me.apply({ type: "renameTask", key, label: "Ferns", stamp: stamp(me.client) });
    expect(sent).toContain("task.snapshot");
    expect(sent).not.toContain("task.trying-again");
    expect(run(me, key)).not.toHaveProperty("retry");
  });
});
