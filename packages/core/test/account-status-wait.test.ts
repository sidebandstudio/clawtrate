// #1008: the reads that confirm a sign-in or a key save. Once the gateway has answered the
// sign-in (after its save), the target bot is read, then one other bot, one after the other; a
// read the gateway answers as not ready yet, or refuses with no reason because its account
// catalogue was replaced under the read (OpenClaw 2026.11.10 and later), is asked again within
// one bound for the whole confirmation. Nothing is sent once the confirmation no longer belongs
// to its sign-in, connection and gateway. Every other status read reads as before.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClawtrateClient } from "../src/client.ts";
import { ACCOUNT_LANDED_WAIT_MS, ACCOUNT_STATUS_WAIT_MS } from "../src/accounts.ts";
import { READ_AGAIN_TRIES, readAgain } from "../src/read-again.ts";
import { AccountsEngine, type AccountsContext } from "../src/accounts-engine.ts";
import type { AccountsState } from "../src/accounts.ts";
import { accountsClient, CHOICES } from "./accounts-fake.ts";
import { deferred, GatewayError, sleep, until } from "./fake-gateway.ts";

const KEY = "clawtrate-dev-key.acme.made-up-0042";
/** OpenClaw's answer while its account catalogue has no snapshot: a successful reply. */
const NOT_READY = {
  ts: 1,
  providers: [],
  unavailable: {
    code: "PREPARED_MODEL_AUTH_UNAVAILABLE",
    message:
      "Model authentication status is unavailable. Refresh Models after setup finishes; restart the Gateway if it persists.",
  },
};
/** 2026.11.10's refusal of a refreshed read whose catalogue was replaced under it. */
const SUPERSEDED = {
  code: "UNAVAILABLE",
  message: "prepared model runtime publication was superseded for /made-up/agents/main/agent",
};

/** The same refusal with the gateway's own wait: marked retryable, after 8 s. */
const HINTED = { ...SUPERSEDED, retryable: true, retryAfterMs: 8_000 };

type Answer = "ready" | typeof NOT_READY | GatewayError | Promise<void>;
/** How a confirmation's status read of `agentId` is answered: `n` reads of it came before. */
type Script = (agentId: string, n: number) => Answer;

/** The three ways a sign-in is saved: a key saved, a key typed as its first answer, a sign-in. */
const WAYS: Record<string, (client: ClawtrateClient, fake: Fake) => Promise<unknown>> = {
  "a key save": (client) => client.saveApiKey("acme", KEY, null),
  "a key typed as the sign-in's first answer": async (client) => {
    await client.startSignIn(CHOICES.key, null);
    await until(() => client.state.accounts.signIn?.stage === "entering");
    await client.answerSignIn(KEY);
  },
  "a sign-in": async (client, fake) => {
    await client.startSignIn(CHOICES.device, null);
    await until(() => client.state.accounts.signIn?.stage === "waiting");
    fake.answerDevice();
  },
};
type Fake = Awaited<ReturnType<typeof accountsClient>>["fake"];

/**
 * A client whose sign-in, once the gateway has answered its last step, has its status reads
 * answered by `script` until it has its result. `log` lists what the gateway saw in order: the
 * save's answer (`saved`), then each status read's bot; a read sent while the sign-in was still
 * under way, before that answer, is logged too (`early:<bot>`). `most` is how many were out at once.
 */
async function confirming(
  script: Script,
  options: { way?: string; readAgainMs?: number; later?: true } = {},
) {
  const { client, fake, accounts } = await accountsClient(options);
  const status = fake.gateway.handlers["models.authStatus"]!;
  const next = fake.gateway.handlers["wizard.next"]!;
  const seen = { saved: false, log: [] as string[], out: 0, most: 0 };
  const reads = (bot: string) => seen.log.filter((each) => each === bot).length;
  fake.gateway.handlers["wizard.next"] = async (params) => {
    const answer = await next(params);
    if ((answer as { done?: unknown } | null)?.done === true) {
      seen.saved = true;
      seen.log.push("saved");
    }
    return answer;
  };
  fake.gateway.handlers["models.authStatus"] = async (params) => {
    const { agentId } = params as { agentId: string };
    if (!seen.saved) {
      if (accounts().signIn?.result === null) seen.log.push(`early:${agentId}`);
      return status(params);
    }
    if (accounts().signIn?.result != null) return status(params);
    const n = reads(agentId);
    seen.log.push(agentId);
    seen.out += 1;
    seen.most = Math.max(seen.most, seen.out);
    try {
      await sleep(15);
      const answer = script(agentId, n);
      if (answer instanceof Promise) {
        await answer;
        return status(params);
      }
      if (answer instanceof GatewayError) throw answer;
      return answer === "ready" ? status(params) : answer;
    } finally {
      seen.out -= 1;
    }
  };
  const start = () => WAYS[options.way ?? "a key save"]!(client, fake);
  const done = options.later ? Promise.resolve() : start();
  return { client, fake, accounts, seen, reads, done, start };
}

const onMain =
  (answer: (n: number) => Answer): Script =>
  (agentId, n) =>
    agentId === "main" ? answer(n) : "ready";

afterEach(() => {
  vi.useRealTimers();
});

describe("#1008: the reads that confirm a sign-in ask again while the status isn't ready", () => {
  it("not ready, then ready inside the bound: the account is connected", async () => {
    const { client, accounts, reads, done } = await confirming(
      onMain((n) => (n === 0 ? NOT_READY : "ready")),
    );
    await done;
    expect(accounts().signIn).toMatchObject({ stage: "connected", result: { readFailed: false } });
    expect(reads("main")).toBe(2);
    client.stop();
  });

  it("replaced under the read (UNAVAILABLE with no reason), then ready: connected", async () => {
    const { client, accounts, reads, done } = await confirming(
      onMain((n) => (n === 0 ? new GatewayError(SUPERSEDED) : "ready")),
    );
    await done;
    expect(accounts().signIn).toMatchObject({ stage: "connected", result: { readFailed: false } });
    expect(reads("main")).toBe(2);
    client.stop();
  });

  it("a real refusal settles at once: Signed in, not confirmed, after one read", async () => {
    const { client, accounts, reads, done } = await confirming(
      onMain(() => new GatewayError({ code: "INVALID_REQUEST", message: "unknown agent" })),
    );
    await done;
    expect(accounts().signIn).toMatchObject({ stage: "unverified", result: { readFailed: true } });
    expect(reads("main")).toBe(1);
    client.stop();
  });

  it("not ready past the bound's tries: Signed in, not confirmed", async () => {
    const { client, accounts, reads, done } = await confirming(onMain(() => NOT_READY));
    await done;
    expect(accounts().signIn).toMatchObject({ stage: "unverified", result: { readFailed: true } });
    expect(reads("main")).toBe(1 + READ_AGAIN_TRIES);
    client.stop();
  });

  it("a gateway's hint is waited for, and one that would pass the bound is cut to it", async () => {
    const { client, accounts, seen, reads, start } = await confirming(
      onMain(() => new GatewayError(HINTED)),
      // The client's own first wait, 1 s, is below the gateway's 8 s.
      { readAgainMs: 1_000, later: true },
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    void start();
    let first = 0;
    for (let step = 0; step < 400 && accounts().signIn?.result == null; step += 1) {
      await vi.advanceTimersByTimeAsync(100);
      if (!first && reads("main") === 1) first = Date.now();
    }
    expect(accounts().signIn).toMatchObject({ stage: "unverified", result: { readFailed: true } });
    // At 0, 8 and 16 s, each after the gateway's 8 s; the next would come at 24 s, past the bound.
    expect(reads("main")).toBe(3);
    expect(Date.now() - first).toBeLessThanOrEqual(ACCOUNT_STATUS_WAIT_MS + 500);
    expect(seen.log.filter((each) => each !== "saved" && each !== "main")).toEqual([]);
    vi.useRealTimers();
    client.stop();
  });

  it("at the default waits, the fourth time it is asked again is sent and can confirm", async () => {
    const { client, accounts, reads, start } = await confirming(
      onMain((n) => (n < 4 ? NOT_READY : "ready")),
      // The client's own waits, 1, 2, 4 and 8 s, not a test's shortened ones.
      { readAgainMs: 1_000, later: true },
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    void start();
    for (let step = 0; step < 400 && accounts().signIn?.result == null; step += 1)
      await vi.advanceTimersByTimeAsync(100);
    expect(accounts().signIn).toMatchObject({ stage: "connected", result: { readFailed: false } });
    expect(reads("main")).toBe(5);
    vi.useRealTimers();
    client.stop();
  });

  for (const way of Object.keys(WAYS))
    it(`the two reads go one after the other, the target first, after the save answered: ${way}`, async () => {
      const { client, accounts, seen } = await confirming(() => "ready", { way });
      await until(() => accounts().signIn?.result != null);
      expect(seen.log.slice(0, 3)).toEqual(["saved", "main", "otto"]);
      expect(seen.most).toBe(1);
      client.stop();
    });
});

describe("#1008: a confirmation sends nothing once it isn't its sign-in's", () => {
  it("closed and replaced while its first read is out: no second read and no lock check", async () => {
    const held = deferred<void>();
    const { client, reads, seen } = await confirming(
      onMain((n) => (n === 0 ? held.promise : "ready")),
    );
    await until(() => reads("main") === 1);
    expect(await client.dismissSignIn()).toEqual({ dismissed: true });
    void client.startSignIn(CHOICES.device, null);
    await until(() => client.state.accounts.signIn?.stage === "waiting");
    held.resolve();
    await sleep(200);
    expect(seen.log).toEqual(["saved", "main"]);
    client.stop();
  });

  it("closed and replaced while its second read is out: no lock check", async () => {
    const held = deferred<void>();
    const { client, seen, reads } = await confirming((agentId, n) =>
      agentId === "otto" && n === 0 ? held.promise : "ready",
    );
    await until(() => reads("otto") === 1);
    expect(await client.dismissSignIn()).toEqual({ dismissed: true });
    void client.startSignIn(CHOICES.device, null);
    await until(() => client.state.accounts.signIn?.stage === "waiting");
    held.resolve();
    await sleep(200);
    expect(seen.log).toEqual(["saved", "main", "otto"]);
    client.stop();
  });

  it("closed and replaced while a lock check is out: no further lock check", async () => {
    const held = deferred<void>();
    // The third read is the first lock check's (otto's order), the fourth would be pip's.
    const { client, seen, reads } = await confirming((agentId, n) =>
      agentId === "otto" && n === 1 ? held.promise : "ready",
    );
    await until(() => reads("otto") === 2);
    expect(await client.dismissSignIn()).toEqual({ dismissed: true });
    void client.startSignIn(CHOICES.device, null);
    await until(() => client.state.accounts.signIn?.stage === "waiting");
    held.resolve();
    await sleep(200);
    expect(seen.log).toEqual(["saved", "main", "otto", "otto"]);
    client.stop();
  });

  it("the connection lost while it waits: it ends at once, and nothing more is read", async () => {
    const answered = deferred<void>();
    const { client, fake, reads, done } = await confirming(
      onMain(() => {
        answered.resolve();
        return NOT_READY;
      }),
      // Its waits come to 15 s here: it must end with the connection, not run out.
      { readAgainMs: 1_000 },
    );
    await answered.promise;
    await sleep(50);
    fake.gateway.refuseConnections = true;
    const lost = Date.now();
    fake.gateway.dropAll();
    await done;
    expect(Date.now() - lost).toBeLessThan(900);
    await sleep(100);
    expect(reads("main")).toBe(1);
    client.stop();
  });

  it("closed while it waits: let go at once, nothing more is read, no wizard cancel is sent", async () => {
    const answered = deferred<void>();
    const { client, fake, accounts, reads } = await confirming(
      onMain(() => {
        answered.resolve();
        return NOT_READY;
      }),
      { readAgainMs: 1_000 },
    );
    await answered.promise;
    await sleep(50);
    const cancels = fake.gateway.calls("wizard.cancel").length;
    expect(await client.dismissSignIn()).toEqual({ dismissed: true });
    expect(accounts().signIn).toBeNull();
    await sleep(1_200);
    expect(reads("main")).toBe(1);
    expect(fake.gateway.calls("wizard.cancel")).toHaveLength(cancels);
    client.stop();
  });

  it("Cancel during Finishing the sign-in: stops the confirmation, Signed in, not confirmed", async () => {
    const answered = deferred<void>();
    const { client, fake, accounts, reads } = await confirming(
      onMain(() => {
        answered.resolve();
        return NOT_READY;
      }),
      { readAgainMs: 1_000 },
    );
    await answered.promise;
    await sleep(50);
    expect(accounts().signIn?.stage).toBe("checking");
    const cancels = fake.gateway.calls("wizard.cancel").length;
    const pressed = Date.now();
    await client.cancelSignIn();
    await until(() => accounts().signIn?.result != null);
    expect(Date.now() - pressed).toBeLessThan(900);
    expect(accounts().signIn).toMatchObject({ stage: "unverified", result: { readFailed: true } });
    expect(reads("main")).toBe(1);
    expect(fake.gateway.calls("wizard.cancel")).toHaveLength(cancels);
    client.stop();
  });
});

describe("#1008: every other status read reads as before", () => {
  it("an accounts load, Check now and the machines page are not asked again", async () => {
    const { client, fake, accounts } = await accountsClient();
    const status = fake.gateway.handlers["models.authStatus"]!;
    let answer: "superseded" | "not-ready" | "ready" = "superseded";
    let reads = 0;
    fake.gateway.handlers["models.authStatus"] = (params) => {
      reads += 1;
      if (answer === "superseded") throw new GatewayError(SUPERSEDED);
      if (answer === "not-ready") return NOT_READY;
      return status(params);
    };
    // The load: its first chunk of four reads, refused, ends it; nothing is asked again.
    await client.refreshAccounts();
    await sleep(100);
    expect(reads).toBe(3);
    expect(accounts().status).not.toBe("ready");
    // Check now: one read, said not ready.
    answer = "not-ready";
    reads = 0;
    await client.checkLock("otto");
    await sleep(100);
    expect(reads).toBe(1);
    // The machines page: one read, unavailable.
    reads = 0;
    const { accounts: inventory } = await client.readPlacement("otto", "inventory");
    await sleep(100);
    expect(reads).toBe(1);
    expect(inventory).toMatchObject({ status: "failed" });
    client.stop();
  });
});

/**
 * An engine on a hand-made context, holding the state a real client reached: its accounts read
 * and a key sign-in that ended "Signed in, not confirmed". Check again then confirms it again,
 * with each status read answered by `answer`; `change` moves the connection, the gateway or the
 * sign-in on, as nothing but the engine's own checks can see.
 */
async function engineConfirming(
  answer: (agentId: string, n: number) => "ready" | "not-ready" | "silent" | Promise<void>,
) {
  const real = await confirming(
    onMain(() => new GatewayError({ code: "INVALID_REQUEST", message: "unknown agent" })),
  );
  await real.done;
  const status = real.fake.gateway.handlers["models.authStatus"]!;
  const config = real.fake.gateway.handlers["config.get"]!;
  let state = JSON.parse(JSON.stringify(real.client.state.accounts)) as AccountsState;
  // A new engine numbers its reads afresh: nothing it reads carries the first engine's numbers.
  state = {
    ...state,
    bindings: state.bindings.map((b) => ({
      ...b,
      evidence: { ...b.evidence, readSeq: null, attemptSeq: null, startedSeq: null },
    })),
  };
  const bots = real.client.state.accounts.bindings.map((b) => ({
    id: b.botId,
    name: b.botId,
    isDefault: b.botId === "main",
    avatarUrl: null,
  }));
  real.client.stop();
  expect(state.signIn?.stage).toBe("unverified");
  let stamp = { gatewayId: "gateway-a" as string | null, target: 1, connectedAt: 1 };
  const sent: string[] = [];
  const deadlines: Array<number | undefined> = [];
  const ctx = {
    request: async (method: string, params: unknown, options?: { timeoutMs?: number }) => {
      if (method === "models.authStatus") {
        const { agentId } = params as { agentId: string };
        const n = sent.filter((each) => each === agentId).length;
        sent.push(agentId);
        deadlines.push(options?.timeoutMs);
        const how = answer(agentId, n);
        if (how === "not-ready") return NOT_READY;
        // Never answered: the client's own deadline fails it, as the real client's does.
        if (how === "silent")
          return new Promise((_, reject) =>
            setTimeout(
              () => reject(new Error("gateway request timeout for models.authStatus")),
              options?.timeoutMs ?? 60_000,
            ),
          );
        if (how instanceof Promise) await how;
        return status(params);
      }
      if (method === "config.get") return config(params);
      return {};
    },
    readAgain: <T>(read: () => Promise<T>, current: () => boolean, options = {}) =>
      readAgain(read, current, { ...options, firstMs: 20 }),
    get: () => state,
    update: (change: (a: AccountsState) => AccountsState) => {
      state = change(state);
    },
    bots: () => bots,
    connected: () => true,
    admin: () => true,
    offers: () => true,
    readStamp: () => stamp,
    gatewayNow: () => stamp.gatewayId,
    target: () => stamp.target,
    now: () => Date.now(),
    randomId: () => "id-1",
    log: () => {},
    supersededAgain: <T>(read: () => Promise<T>) => read(),
  } as unknown as AccountsContext;
  const engine = new AccountsEngine(ctx);
  const changes = {
    connection: () => (stamp = { ...stamp, connectedAt: 2 }),
    gateway: () => (stamp = { ...stamp, gatewayId: "gateway-b" }),
    "sign-in": () => {
      state = { ...state, signIn: { ...state.signIn!, id: "another-sign-in" } };
    },
  };
  return { engine, sent, deadlines, changes, state: () => state };
}

describe("#1008: each read of a confirmation goes out only while it is still its own", () => {
  for (const what of ["connection", "gateway", "sign-in"] as const) {
    it(`the ${what} changed while the first read waits to be asked again: nothing more is sent`, async () => {
      const waiting = deferred<void>();
      const { engine, sent, changes } = await engineConfirming((agentId) => {
        if (agentId !== "main") return "ready";
        waiting.resolve();
        return "not-ready";
      });
      const confirmed = engine.recheckSignIn();
      await waiting.promise;
      changes[what]();
      await confirmed;
      await sleep(100);
      expect(sent).toEqual(["main"]);
    });

    it(`the ${what} changed while the first read is out: the second read isn't sent`, async () => {
      const held = deferred<void>();
      const out = deferred<void>();
      const { engine, sent, changes } = await engineConfirming((agentId) => {
        if (agentId !== "main") return "ready";
        out.resolve();
        return held.promise;
      });
      const confirmed = engine.recheckSignIn();
      await out.promise;
      changes[what]();
      held.resolve();
      await confirmed;
      expect(sent).toEqual(["main"]);
    });

    it(`the ${what} changed while a lock check is out: no further lock check`, async () => {
      const held = deferred<void>();
      const out = deferred<void>();
      // otto's second read is the first lock check's; pip's would be the next.
      const { engine, sent, changes } = await engineConfirming((agentId, n) => {
        if (agentId !== "otto" || n !== 1) return "ready";
        out.resolve();
        return held.promise;
      });
      const confirmed = engine.recheckSignIn();
      await out.promise;
      changes[what]();
      held.resolve();
      await confirmed;
      expect(sent).toEqual(["main", "otto", "otto"]);
    });
  }
});

describe("#1008: a confirmation stopped ends at once and leaves nothing behind", () => {
  it("closed while its read is out and the gateway stays silent: it ends at once", async () => {
    const silent = new Promise<void>(() => {});
    const { client, accounts, reads, done } = await confirming(onMain(() => silent));
    await until(() => reads("main") === 1);
    const closed = Date.now();
    expect(await client.dismissSignIn()).toEqual({ dismissed: true });
    await done;
    expect(Date.now() - closed).toBeLessThan(500);
    expect(accounts().signIn).toBeNull();
    expect(reads("otto")).toBe(0);
    client.stop();
  });

  it("closed while it waits to ask again: no timer is left", async () => {
    const waiting = deferred<void>();
    const { engine, sent } = await engineConfirming((agentId) => {
      if (agentId !== "main") return "ready";
      waiting.resolve();
      return "not-ready";
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const confirmed = engine.recheckSignIn();
    await waiting.promise;
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    expect(await engine.dismissSignIn()).toEqual({ dismissed: true });
    await vi.advanceTimersByTimeAsync(0);
    await confirmed;
    expect(vi.getTimerCount()).toBe(0);
    expect(sent).toEqual(["main"]);
    vi.useRealTimers();
  });
});

describe("#1008: the read that says where it landed is let go when its time ends", () => {
  it("still out after ACCOUNT_LANDED_WAIT_MS: confirmed without the line, no timer left, and its late answer changes nothing", async () => {
    // The other bot's first read is answered only long after; this request ignores its deadline,
    // so only the engine's own bound can end the wait.
    const late = deferred<void>();
    let held: string | null = null;
    const { engine, sent, state } = await engineConfirming((agentId) => {
      if (agentId === "main" || (held !== null && held !== agentId)) return "ready";
      if (held === null) {
        held = agentId;
        return late.promise;
      }
      return "ready";
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const confirmed = engine.recheckSignIn();
    await vi.advanceTimersByTimeAsync(ACCOUNT_LANDED_WAIT_MS + 100);
    await confirmed;
    expect(state().signIn).toMatchObject({
      stage: "connected",
      result: { landed: "unknown", keptBy: null, readFailed: false },
    });
    expect(vi.getTimerCount()).toBe(0);
    const after = JSON.stringify(state().signIn);
    const reads = sent.length;
    late.resolve();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(JSON.stringify(state().signIn)).toBe(after);
    expect(sent.length).toBe(reads);
    vi.useRealTimers();
  });
});

describe("#1253: a confirmation's read the gateway never answers ends with the bound", () => {
  it("each read has the time left, not 60 s, and one never answered settles at the bound", async () => {
    // Only the confirmation's read: the load after it reads as usual.
    const { engine, sent, deadlines, state } = await engineConfirming((agentId, n) =>
      agentId === "main" && n === 0 ? "silent" : "ready",
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const began = Date.now();
    const confirmed = engine.recheckSignIn();
    for (let step = 0; step < 200 && state().signIn?.result == null; step += 1)
      await vi.advanceTimersByTimeAsync(100);
    await confirmed;
    expect(state().signIn).toMatchObject({ stage: "unverified", result: { readFailed: true } });
    expect(Date.now() - began).toBeLessThanOrEqual(ACCOUNT_STATUS_WAIT_MS + 200);
    expect(sent[0]).toBe("main");
    expect(deadlines[0]).toBeLessThanOrEqual(ACCOUNT_STATUS_WAIT_MS);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});

describe("#1008: each attempt of a confirmation is its own read", () => {
  it("a retry is stamped when it is sent, so a press begun before it sees it (Unlock's guard)", async () => {
    const waiting = deferred<void>();
    let otto = (): { startedSeq: number | null } => ({ startedSeq: null });
    let retried: number | null = null;
    const { engine, state } = await engineConfirming((agentId, n) => {
      // otto's reads: the confirmation's first, the press's, then the confirmation's retry.
      if (agentId !== "otto" || n === 1 || n > 2) return "ready";
      if (n === 0) {
        waiting.resolve();
        return "not-ready";
      }
      // The retry, read just after it was sent: its stamp, before anything else reads otto.
      return Promise.resolve().then(() => {
        retried = otto().startedSeq;
      });
    });
    otto = () => state().bindings.find((b) => b.botId === "otto")!.evidence;
    const confirmed = engine.recheckSignIn();
    await waiting.promise;
    const first = otto().startedSeq!;
    // A read of otto begun while the confirmation waits to ask again, as Unlock's own read is.
    await engine.checkLock("otto");
    const pressed = otto().startedSeq!;
    expect(pressed).toBeGreaterThan(first);
    await confirmed;
    // The retry went out after it under a later number: the guard's "a read sent after mine".
    expect(retried).toBeGreaterThan(pressed);
  });
});

describe("#1008: what ends a confirmation ends it while its request is silent", () => {
  it("Cancel during a silent lock check: it ends at once", async () => {
    const silent = new Promise<void>(() => {});
    // otto's second read is the first lock check's; the gateway never answers it.
    const { client, accounts, reads } = await confirming((agentId, n) =>
      agentId === "otto" && n === 1 ? silent : "ready",
    );
    await until(() => reads("otto") === 2);
    const pressed = Date.now();
    await client.cancelSignIn();
    await until(() => accounts().signIn?.result != null);
    expect(Date.now() - pressed).toBeLessThan(500);
    expect(accounts().signIn?.stage).toBe("unverified");
    client.stop();
  });

  for (const how of ["onClose", "reset"] as const)
    it(`the engine's own ${how} during a silent read: it ends at once`, async () => {
      const out = deferred<void>();
      const silent = new Promise<void>(() => {});
      const { engine, sent } = await engineConfirming((agentId) => {
        if (agentId !== "main") return "ready";
        out.resolve();
        return silent;
      });
      const confirmed = engine.recheckSignIn();
      await out.promise;
      engine[how]();
      const ended = await Promise.race([confirmed.then(() => true), sleep(300).then(() => false)]);
      expect(ended).toBe(true);
      expect(sent).toEqual(["main"]);
    });
});

describe("#1234: a failed confirmation read is said at its newest attempt's number", () => {
  it("refused on every try: the failure carries the last attempt's number, the one Unlock's guard compares", async () => {
    const { client, accounts, start } = await confirming(
      onMain(() => new GatewayError(SUPERSEDED)),
      { later: true },
    );
    // Main's evidence after every update, in order.
    const seen: Array<{ started: number | null; attempt: number | null; status: string }> = [];
    const stop = client.store.subscribe((state) => {
      const e = state.accounts.bindings.find((each) => each.botId === "main")?.evidence;
      if (e) seen.push({ started: e.startedSeq, attempt: e.attemptSeq, status: e.status });
    });
    void start();
    await until(() => accounts().signIn?.result != null);
    stop();
    const failed = seen.findIndex((each) => each.status === "failed");
    expect(failed).toBeGreaterThan(0);
    const attempts = [...new Set(seen.slice(0, failed + 1).map((each) => each.started))].filter(
      (each): each is number => each !== null,
    );
    // The five attempts each took a number; the failure is said at the newest of them.
    expect(attempts.length).toBeGreaterThanOrEqual(1 + READ_AGAIN_TRIES);
    expect(seen[failed]!.attempt).toBe(Math.max(...attempts));
    expect(seen[failed]!.attempt).not.toBe(attempts.at(-1 - READ_AGAIN_TRIES));
    client.stop();
  });
});
