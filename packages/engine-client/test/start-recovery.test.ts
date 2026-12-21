// A start of bringing bots over whose answer never came: it goes once, under its own id, and is
// never sent again; the host keeps it for the window that sent it, and the window reads what
// became of it, or keeps it from starting later, through a reference of its own and nothing else.
import { MAX_UNRESOLVED_STARTS, type ClawtrateState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { makeHome } from "../../import/test/make-home.ts";
import { CHANGED_WHILE_CHOOSING } from "@clawtrate/core";
import { START_ELSEWHERE } from "../src/commands/imports.ts";
import { OutcomeUnknownError, ReadCutOff } from "../src/errors.ts";
import { createEngineSession, RETRY_FIRST_MS, SILENT_MS } from "../src/index.ts";
import { ALREADY_WAITING, createRequests, NOT_CONNECTED } from "../src/requests.ts";
import { createStartRecovery, type StartRecovery } from "../src/start-recovery.ts";
import { engine, peer, until, type Peer } from "./engine.ts";

const settle = () => new Promise((done) => setImmediate(done));

describe("F-782: a command sent once under its own id", () => {
  const frames: { id: string; kind: string }[] = [];
  const taking = (frame: { id: string; kind: string }) => {
    frames.push(frame);
    return true;
  };

  it("goes once, is never sent again, and any end of its connection leaves its outcome unknown", async () => {
    for (const end of ["dropped", "silenced", "fail", "forget"] as const) {
      const requests = createRequests("c");
      frames.length = 0;
      const asked = requests.addOnce("import.start", {}, "import-start:1", taking);
      requests[end]();
      requests.resend(taking, { replyQuotes: true });
      await expect(asked, end).rejects.toBeInstanceOf(OutcomeUnknownError);
      await expect(asked, end).rejects.not.toBeInstanceOf(ReadCutOff);
      expect(frames.map((frame) => frame.id)).toEqual(["import-start:1"]);
    }
  });

  it("goes now or not at all, and never twice under one id while it waits", async () => {
    const requests = createRequests("c");
    await expect(requests.addOnce("import.start", {}, "a", null)).rejects.toThrow(NOT_CONNECTED);
    await expect(requests.addOnce("import.start", {}, "a", () => false)).rejects.toThrow(
      NOT_CONNECTED,
    );
    const first = requests.addOnce("import.start", {}, "a", () => true);
    await expect(requests.addOnce("import.start", {}, "a", () => true)).rejects.toThrow(
      ALREADY_WAITING,
    );
    requests.settle({ t: "result", id: "a", ok: true, committed: true, sequence: 1, made: ["i"] });
    expect(await first).toEqual({ sequence: 1, made: ["i"] });
  });

  it("leaves a delayed answer for it, after its connection ended, with nothing to answer", async () => {
    const requests = createRequests("c");
    const asked = requests.addOnce("import.start", {}, "a", () => true);
    requests.dropped();
    await expect(asked).rejects.toBeInstanceOf(OutcomeUnknownError);
    requests.settle({ t: "result", id: "a", ok: true, committed: true, sequence: 1, made: ["i"] });
    // The same id may go again only by a new press of its own: nothing of the old one waits.
    const again = requests.addOnce("import.start", {}, "a", () => true);
    requests.settle({ t: "result", id: "a", ok: true, committed: true, sequence: 2, made: ["j"] });
    expect(await again).toEqual({ sequence: 2, made: ["j"] });
  });

  it("leaves other commands and reads as they were: sent again once after a drop", () => {
    const requests = createRequests("c");
    frames.length = 0;
    void requests.add("command", "task.create", {}, taking).catch(() => {});
    void requests.addOnce("import.start", {}, "import-start:2", taking).catch(() => {});
    requests.dropped();
    requests.resend(taking, { replyQuotes: true });
    expect(frames.map((frame) => frame.kind)).toEqual([
      "task.create",
      "import.start",
      "task.create",
    ]);
  });
});

describe("F-782: the host's starts for one window", () => {
  const refs = () => {
    let n = 0;
    return () => String(++n).padStart(32, "0");
  };

  it("keeps a start only for the document that sent it", () => {
    const kept = createStartRecovery(refs());
    const before = kept.attempt("engine-a", 1);
    kept.newDocument();
    expect(kept.install(before, "import-start:old")).toBeNull();
    const now = kept.attempt("engine-a", 1);
    const ref = kept.install(now, "import-start:new")!;
    expect(kept.held(ref)).toEqual({ startId: "import-start:new", engine: "engine-a", target: 1 });
    kept.newDocument();
    expect(kept.held(ref)).toBeUndefined();
  });

  it(`keeps ${MAX_UNRESOLVED_STARTS} at most, in the order they went: a newer one removes the oldest, an older one late removes none`, () => {
    const kept = createStartRecovery(refs());
    const attempts = Array.from({ length: MAX_UNRESOLVED_STARTS + 2 }, () =>
      kept.attempt("engine-a", 1),
    );
    // The second one's answer is late: those after it are kept first.
    const late = attempts[0]!;
    const refsKept = attempts.slice(1, MAX_UNRESOLVED_STARTS + 1).map((attempt, n) => {
      return kept.install(attempt, `import-start:${n + 1}`)!;
    });
    // At the limit, the earliest start's late unknown answer installs nothing and evicts none.
    expect(kept.install(late, "import-start:0")).toBeNull();
    expect(refsKept.map((ref) => kept.held(ref)?.startId)).toEqual(
      refsKept.map((_, n) => `import-start:${n + 1}`),
    );
    // A newer one removes the oldest held.
    const newest = kept.install(attempts.at(-1)!, "import-start:newest")!;
    expect(kept.held(refsKept[0]!)).toBeUndefined();
    expect(kept.held(newest)?.startId).toBe("import-start:newest");
  });

  it("forgets a start only when released by its own reference: an old release changes nothing newer", () => {
    const kept = createStartRecovery(refs());
    const a = kept.install(kept.attempt("engine-a", 1), "import-start:a")!;
    const b = kept.install(kept.attempt("engine-a", 1), "import-start:b")!;
    kept.release(a);
    kept.release(a);
    kept.release("f".repeat(32));
    expect(kept.held(a)).toBeUndefined();
    expect(kept.held(b)?.startId).toBe("import-start:b");
  });
});

/** The connection the window drew: its engine, target and hello. */
const hello = (state: ClawtrateState) => ({
  gatewayId: state.connection.gatewayId,
  target: state.connection.target,
  hello: state.connection.hello,
  clientId: state.connection.clientId!,
});
const readStamp = (state: ClawtrateState) => ({
  gatewayId: state.connection.gatewayId,
  target: state.connection.target,
  connectedAt: state.connection.connectedAt ?? null,
});

/** An engine with a home of two bots, and a window on it, ready to start bringing them over. */
async function ready(
  options: { recovery?: StartRecovery; withhold?: boolean; liveness?: boolean } = {},
) {
  const made = makeHome();
  const importFrom = { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } };
  const on = await engine([], { importFrom });
  const recovery = options.recovery ?? createStartRecovery();
  const me = await peer(on.address, {
    recovery,
    ...(options.liveness ? { liveness: true } : {}),
    ...(options.withhold ? { withhold: (frame) => frame.kind === "import.start" } : {}),
  });
  const [home] = await me.apply({ type: "importHomes" });
  const bots = (await me.apply({ type: "importPreview", home: home!.id })).bots.map(
    (bot) => bot.source,
  );
  const start = (who: Peer = me, ref?: string) =>
    who.apply({
      type: "importStart",
      home: home!.id,
      bots,
      agent: "codex",
      stamp: readStamp(who.client.state),
      ...(ref === undefined ? {} : { ref }),
    });
  const sent = (kind: string, who: Peer = me) =>
    who.sockets.flatMap(({ sent }) => sent).filter((frame) => frame.kind === kind);
  return { on, me, recovery, start, sent, importFrom };
}

/** Waits until `done` says so, a turn of the event loop at a time. */
async function poll(done: () => boolean) {
  for (let i = 0; i < 500 && !done(); i++) await settle();
  if (!done()) throw new Error("It never happened.");
}

/** Waits for a frame from the engine that `pick` holds. */
async function held(me: Peer, pick: (frame: Record<string, unknown>) => boolean) {
  for (let i = 0; i < 500; i++) {
    const found = me.hold.frames.find(({ frame }) => pick(frame));
    if (found !== undefined) return found;
    await settle();
  }
  throw new Error("No such frame was held.");
}

/** The answer to the start, held: the engine took it. */
const startAnswer = (frame: Record<string, unknown>) =>
  frame.t === "result" && String(frame.id).startsWith("import-start:");

/** The socket the start went on, cut, and the window back on a new connection to the same engine. */
async function cutAndBack(me: Peer) {
  me.sockets.at(-1)!.socket.terminate();
  await until(me.client, (state) => state.connection.status === "reconnecting");
  me.clock.advance(2 * RETRY_FIRST_MS);
  await until(me.client, (state) => state.connection.status === "connected");
}

describe("F-782: a start whose answer never came, on a real engine", () => {
  it("goes as one frame under its own id, is never sent again, and a read on the way back finds the import it made", async () => {
    const { me, start, sent } = await ready();
    me.hold.when = startAnswer;
    const starting = start();
    const answer = await held(me, startAnswer);
    me.hold.when = null;
    await cutAndBack(me);
    const result = await starting;
    expect(result).toEqual({
      importId: null,
      unconfirmed: true,
      ref: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
    const frames = sent("import.start");
    expect(frames).toHaveLength(1);
    expect(frames[0]!.id).toMatch(/^import-start:[0-9a-f]{32}$/);
    // The reference is never the id.
    expect(String(frames[0]!.id)).not.toContain((result as { ref: string }).ref);
    const ref = (result as { ref: string }).ref;
    const found = await me.apply({ type: "importStarted", ref, stamp: hello(me.client.state) });
    expect(found).toEqual({ state: "started", importId: expect.any(String) });
    // The old answer arriving late changes nothing; a resolution the window never received is
    // read again the same, since only the window's release lets it go.
    answer.deliver();
    await settle();
    expect(sent("import.start")).toHaveLength(1);
    expect(await me.apply({ type: "importStarted", ref, stamp: hello(me.client.state) })).toEqual(
      found,
    );
    await me.apply({ type: "importRelease", ref });
    expect(await me.apply({ type: "importStarted", ref, stamp: hello(me.client.state) })).toEqual({
      state: "gone",
    });
    await until(me.client, (state) => state.engineImport === undefined && state.bots.length === 2);
  });

  it("finds no start yet for one that never reached the engine, keeps it from starting later, and a late arrival never runs", async () => {
    const { me, start, sent } = await ready({ withhold: true });
    const starting = start();
    await poll(() => sent("import.start").length === 1);
    await cutAndBack(me);
    const { ref } = (await starting) as { ref: string };
    const stamp = () => hello(me.client.state);
    expect(await me.apply({ type: "importStarted", ref, stamp: stamp() })).toEqual({
      state: "no-receipt",
    });
    await me.apply({ type: "importSettle", ref, stamp: stamp() });
    const settles = sent("import.settle");
    expect(settles).toHaveLength(1);
    expect(settles[0]!.id).toBe(String(sent("import.start")[0]!.id).replace("start", "settle"));
    expect(await me.apply({ type: "importStarted", ref, stamp: stamp() })).toEqual({
      state: "settled",
    });
    // The start arrives late, as a delayed frame would: it is refused, and nothing comes over.
    me.sockets.at(-1)!.socket.send(JSON.stringify(sent("import.start")[0]));
    await settle();
    await settle();
    expect(await me.apply({ type: "importStarted", ref, stamp: stamp() })).toEqual({
      state: "settled",
    });
    expect(me.client.state.bots).toHaveLength(0);
  });

  it("is unknown, and never sent again, when the engine falls silent after taking it", async () => {
    const { me, start, sent } = await ready({ liveness: true });
    me.hold.when = () => true;
    const starting = start();
    await held(me, startAnswer);
    for (let gone = 0; gone < SILENT_MS + 5_000; gone += 5_000) {
      me.clock.advance(5_000);
      await settle();
    }
    expect(me.client.state.connection.status).toBe("reconnecting");
    const result = await starting;
    expect(result).toMatchObject({ importId: null, unconfirmed: true });
    me.hold.when = null;
    me.hold.frames.splice(0);
    me.clock.advance(2 * RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.status === "connected");
    expect(sent("import.start")).toHaveLength(1);
    const { ref } = result as { ref: string };
    expect(
      await me.apply({ type: "importStarted", ref, stamp: hello(me.client.state) }),
    ).toMatchObject({ state: "started" });
  });

  it("is unknown when the client goes between send and answer, and read through the window's next session", async () => {
    const { on, me, recovery, start } = await ready();
    me.hold.when = startAnswer;
    const starting = start();
    await held(me, startAnswer);
    me.client.stop();
    const { ref } = (await starting) as { ref: string };
    // The window's inner session is made again on a new client: the host's hold on it stays.
    const next = await peer(on.address, { recovery });
    await until(next.client, (state) => state.connection.gatewayId !== null);
    expect(
      await next.apply({ type: "importStarted", ref, stamp: hello(next.client.state) }),
    ).toMatchObject({ state: "started" });
  });

  it("#3114: losing the host reply after installation leaves all three later starts readable", async () => {
    const { me, start, sent, recovery } = await ready({ withhold: true });
    const refs = ["a", "b", "c", "d"].map((letter) => letter.repeat(32));
    for (const [index, ref] of refs.entries()) {
      const starting = start(me, ref);
      await poll(() => sent("import.start").length === index + 1);
      await cutAndBack(me);
      await starting;
      expect(recovery.held(ref)?.startId).toBe(sent("import.start")[index]!.id);
    }
    expect(recovery.held(refs[0]!)).toBeUndefined();
    for (const ref of refs.slice(1))
      expect(await me.apply({ type: "importStarted", ref, stamp: hello(me.client.state) })).toEqual(
        {
          state: "no-receipt",
        },
      );
  });

  it("#3135: a replacement client rejects reads and settles stamped by the first client with matching counters", async () => {
    const { on, me, recovery, sent } = await ready();
    const stamp = hello(me.client.state);
    const ref = recovery.install(
      recovery.attempt(stamp.gatewayId!, stamp.target),
      `import-start:${"1".repeat(32)}`,
    )!;
    expect(await me.apply({ type: "importStarted", ref, stamp })).toEqual({ state: "no-receipt" });
    const next = await peer(on.address, { recovery });
    await until(next.client, (state) => state.connection.status === "connected");
    const current = hello(next.client.state);
    expect(current).toMatchObject({
      gatewayId: stamp.gatewayId,
      target: stamp.target,
      hello: stamp.hello,
    });
    for (const type of ["importStarted", "importSettle"] as const)
      await expect(next.apply({ type, ref, stamp })).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(sent("import.started", next)).toHaveLength(0);
    expect(sent("import.settle", next)).toHaveLength(0);
    expect(await next.apply({ type: "importStarted", ref, stamp: current })).toEqual({
      state: "no-receipt",
    });
  });

  it("is read only on the very connection the window drew, a same-millisecond one too", async () => {
    const { me, start } = await ready();
    me.hold.when = startAnswer;
    const starting = start();
    await held(me, startAnswer);
    me.hold.when = null;
    const drawn = hello(me.client.state);
    const at = me.client.state.connection.connectedAt;
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    // Back within the same millisecond of the clock: only the hello count tells them apart.
    me.clock.advance(2 * RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.status === "connected");
    const { ref } = (await starting) as { ref: string };
    expect(me.client.state.connection.connectedAt).not.toBeNull();
    expect(at).not.toBeNull();
    await expect(me.apply({ type: "importStarted", ref, stamp: drawn })).rejects.toThrow(
      CHANGED_WHILE_CHOOSING,
    );
    await expect(
      me.apply({
        type: "importStarted",
        ref,
        stamp: { ...hello(me.client.state), hello: drawn.hello },
      }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
  });

  it("goes to no other engine at the same address, and is never read or settled there", async () => {
    const { on, me, start, sent, importFrom } = await ready();
    me.cut.after = (frame) => frame.kind === "import.start";
    const starting = start();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    const replacement = await engine([], { importFrom });
    await on.close();
    me.routeTo(replacement);
    me.clock.advance(2 * RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.status === "connected");
    expect(me.sockets.at(-1)!.requested).toBe(on.address);
    expect(me.client.state.connection.gatewayId).toBe(replacement.engineId);
    const { ref } = (await starting) as { ref: string };
    expect(sent("import.start", me)).toHaveLength(1);
    expect(me.sockets.at(-1)!.sent.some((frame) => frame.kind === "import.start")).toBe(false);
    for (const type of ["importStarted", "importSettle"] as const)
      await expect(me.apply({ type, ref, stamp: hello(me.client.state) })).rejects.toThrow(
        START_ELSEWHERE,
      );
    expect(
      me.sockets
        .at(-1)!
        .sent.some((frame) => /^import\.(started|settle)$/.test(String(frame.kind))),
    ).toBe(false);
  });

  it("answers only the window that sent it: another viewer of the same engine can't read it", async () => {
    const { me, start } = await ready();
    me.hold.when = startAnswer;
    const starting = start();
    await held(me, startAnswer);
    me.hold.when = null;
    await cutAndBack(me);
    const { ref } = (await starting) as { ref: string };
    const other = createEngineSession(me.client, {}, me.clock, createStartRecovery());
    expect(
      await other.apply({ type: "importStarted", ref, stamp: hello(me.client.state) }),
    ).toEqual({ state: "gone" });
    const none = createEngineSession(me.client, {}, me.clock);
    expect(await none.apply({ type: "importStarted", ref, stamp: hello(me.client.state) })).toEqual(
      { state: "gone" },
    );
  });

  it("is read on its engine after the window went to another and came back: A, B, A", async () => {
    const { on, me, start, importFrom } = await ready();
    me.hold.when = startAnswer;
    const starting = start();
    await held(me, startAnswer);
    me.hold.when = null;
    await cutAndBack(me);
    const { ref } = (await starting) as { ref: string };
    const b = await engine([], { importFrom });
    await me.client.connect({ url: b.address });
    await until(me.client, (state) => state.connection.status === "connected");
    await expect(
      me.apply({ type: "importStarted", ref, stamp: hello(me.client.state) }),
    ).rejects.toThrow(START_ELSEWHERE);
    await me.client.connect({ url: on.address });
    await until(me.client, (state) => state.connection.status === "connected");
    expect(
      await me.apply({ type: "importStarted", ref, stamp: hello(me.client.state) }),
    ).toMatchObject({ state: "started" });
  });

  it("keeps the import's id, with no reference, when only the shell catching up was lost", async () => {
    const { me, start } = await ready();
    // The answer arrives; the shell that shows it never does before the client ends.
    me.hold.when = (frame) => frame.t === "shell";
    const starting = start();
    await held(me, (frame) => frame.t === "shell");
    for (let i = 0; i < 5; i++) await settle();
    me.client.stop();
    const result = await starting;
    // Exactly these: no reference, so nothing is kept for the window to read.
    expect(result).toEqual({ importId: expect.any(String), unconfirmed: true });
  });
});
