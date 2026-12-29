// A private answer over a real socket: what the app, the engine's events and its whole home folder
// hold of it. Made-up answers and a scripted program.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { StoredEvent } from "@clawtrate/engine/wire";
import { it, onTestFinished, vi } from "vitest";
import { RETRY_FIRST_MS } from "../src/clock.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

/** A task whose bot has asked, with its first question. */
async function asking(me: Peer) {
  const botId = await bot(me, "Wren");
  const made = await me.apply({ type: "createTask", botId, label: "Shed", text: "Open the shed." });
  const question = await until(me.client, (state) => state.transcripts[made.key]?.questions[0]);
  return { key: made.key, questionId: question.id };
}

/** The files under `home` that hold `words`. */
const filesWith = (home: string, words: string) =>
  readdirSync(home, { recursive: true, withFileTypes: true })
    .filter(
      (each) => each.isFile() && readFileSync(join(each.parentPath, each.name)).includes(words),
    )
    .map((each) => each.name);

it("#6447: a private answer shows as answered at its time, here and after a restart, and no file or state has its words", async () => {
  const words = "stand-in-lantern-harbor-305";
  const plain = "stand-in-plain-ribbon-118";
  const question = { type: "ask", kind: "question", prompt: "Which word?" } as const;
  // What the engine logs, to its own log and to the outputs of its program.
  const lines: unknown[] = [];
  const log = (line: string) => void lines.push(line);
  for (const out of [process.stdout, process.stderr])
    vi.spyOn(out, "write").mockImplementation((line) => (lines.push(String(line)), true));
  for (const level of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...said) => void lines.push(...said.map(String)));
  onTestFinished(() => void vi.restoreAllMocks());
  const first = await engine(
    [
      [
        { ...question, id: "private", secret: true },
        { ...question, id: "plain" },
        { type: "say", pieces: ["Opened."] },
      ],
    ],
    { log },
  );
  const events: StoredEvent[] = [];
  const me = await peer(first.address, {
    drop(frame) {
      if (frame.t === "task.events") events.push(...(frame.events as StoredEvent[]));
      return false;
    },
  });
  const { key, questionId } = await asking(me);
  const press = { type: "answerQuestion", key } as const;
  await me.apply({ ...press, questionId, answers: { answer: [words] } });
  const given = await until(me.client, (state) =>
    state.transcripts[key]?.questions.find(
      (each) => each.id === questionId && each.delivery === "given",
    ),
  );
  const { answeredAt } = me.client.record(key)!.requests[0]!;
  assert.ok(answeredAt);
  assert.deepEqual([given.status, given.answers, given.answeredAt], ["answered", null, answeredAt]);

  // The next one is ordinary: its answer is a message, and the same looks find it.
  const other = await until(me.client, (state) =>
    state.transcripts[key]?.questions.find((each) => each.status === "pending"),
  );
  await me.apply({ ...press, questionId: other.id, answers: { answer: [plain] } });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  const told = () => JSON.stringify([events, me.client.state, me.client.record(key)]);
  assert.ok(told().includes(plain));
  assert.ok(filesWith(first.home, plain).length > 0);
  assert.ok(!told().includes(words));
  assert.deepEqual(filesWith(first.home, words), []);
  assert.equal(first.agent.started.length, 1);

  me.client.stop();
  await first.close();
  const reopened = await engine([], { home: first.home, log });
  const back = await peer(reopened.address);
  await connected(back.client);
  await back.apply({ type: "openSession", key });
  const again = await until(back.client, (state) =>
    state.transcripts[key]?.questions.find((each) => each.id === questionId),
  );
  assert.deepEqual(
    [again.status, again.delivery, again.answers, again.answeredAt],
    ["answered", "given", null, answeredAt],
  );
  assert.ok(!JSON.stringify(back.client.state).includes(words));
  assert.deepEqual(filesWith(first.home, words), []);
  assert.equal(reopened.agent.started.length, 0);
  assert.ok(!lines.join().includes(words));
});

it("#6447: a private answer whose connection ends before the engine has it is never sent again, and its question takes a fresh one", async () => {
  const [lost, fresh] = ["stand-in-saddle-comet-436", "stand-in-violin-pebble-790"];
  const question = { type: "ask", id: "word", kind: "question", prompt: "Which word?" } as const;
  const first = await engine([
    [
      { ...question, secret: true },
      { type: "say", pieces: ["Opened."] },
    ],
  ]);
  let cut = true;
  const me = await peer(first.address, {
    withhold: (frame) => cut && frame.kind === "request.answer",
  });
  const { key, questionId } = await asking(me);
  const press = { type: "answerQuestion", key, questionId } as const;
  const sent = () =>
    me.sockets.flatMap((each) => each.sent).filter(({ kind }) => kind === "request.answer").length;
  const going = me.apply({ ...press, answers: { answer: [lost] } }).then(
    () => "taken",
    (error: Error) => error.name,
  );
  await vi.waitFor(() => assert.equal(sent(), 1));
  me.sockets.at(-1)!.socket.terminate();
  cut = false;
  await until(me.client, (state) => state.connection.status === "reconnecting");
  me.clock.advance(RETRY_FIRST_MS);
  await connected(me.client);
  const open = await until(me.client, ({ transcripts: { [key]: chat } }) =>
    chat?.behind ? undefined : chat?.questions.find((each) => each.id === questionId),
  );
  assert.deepEqual([open.status, open.delivery, sent()], ["pending", undefined, 1]);
  assert.equal(await going, "OutcomeUnknownError");

  await me.apply({ ...press, answers: { answer: [fresh] } });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  assert.equal(sent(), 2);
  assert.equal(first.agent.started.length, 1);
  for (const words of [lost, fresh]) {
    assert.deepEqual(filesWith(first.home, words), []);
    assert.ok(!JSON.stringify([me.client.state, me.client.record(key)]).includes(words));
  }
});
