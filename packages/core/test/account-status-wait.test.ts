// #1008: a read of a bot's account status that the gateway answers as not ready yet (OpenClaw
// 2026.11.10 and 2026.11.11 rebuild their account catalogue after an account changes) is read
// again within a bound, not taken as a failed read. Reads asked again go out one at a time and
// never while a save is out; a newer read of the bot answers for an older one still waiting.

import { describe, expect, it } from "vitest";
import { READ_AGAIN_TRIES } from "../src/read-again.ts";
import { accountsClient } from "./accounts-fake.ts";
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

type Script = (agentId: string, n: number) => "ready" | typeof NOT_READY | GatewayError;

/**
 * A client whose key sign-in, once the gateway has saved the key, has its status reads answered
 * by `script` (the bot and how many reads of it came before) until the sign-in has its result.
 * `reads` lists those reads' bots in order; `most` is how many were out at once.
 */
async function keySignIn(script: Script, options: { readAgainMs?: number } = {}) {
  const { client, fake, accounts } = await accountsClient(options);
  const status = fake.gateway.handlers["models.authStatus"]!;
  const next = fake.gateway.handlers["wizard.next"]!;
  const seen = { saved: false, reads: [] as string[], out: 0, most: 0 };
  fake.gateway.handlers["wizard.next"] = async (params) => {
    const answer = await next(params);
    if ((params as { answer?: { value?: unknown } }).answer?.value === KEY) seen.saved = true;
    return answer;
  };
  fake.gateway.handlers["models.authStatus"] = async (params) => {
    const { agentId } = params as { agentId: string };
    if (!seen.saved || accounts().signIn?.result != null) return status(params);
    const n = seen.reads.filter((each) => each === agentId).length;
    seen.reads.push(agentId);
    seen.out += 1;
    seen.most = Math.max(seen.most, seen.out);
    try {
      await sleep(15);
      const answer = script(agentId, n);
      if (answer instanceof GatewayError) throw answer;
      return answer === "ready" ? status(params) : answer;
    } finally {
      seen.out -= 1;
    }
  };
  const saved = client.saveApiKey("acme", KEY, null);
  return { client, fake, accounts, seen, saved };
}

const onMain =
  (answer: (n: number) => "ready" | typeof NOT_READY | GatewayError): Script =>
  (agentId, n) =>
    agentId === "main" ? answer(n) : "ready";

describe("#1008: after a sign-in, a status that isn't ready yet is read again", () => {
  it("not ready, then ready inside the bound: the account is connected", async () => {
    const { client, accounts, seen, saved } = await keySignIn(
      onMain((n) => (n === 0 ? NOT_READY : "ready")),
    );
    await saved;
    await until(() => accounts().signIn?.result != null);
    expect(accounts().signIn).toMatchObject({ stage: "connected", result: { readFailed: false } });
    expect(seen.reads.filter((each) => each === "main")).toHaveLength(2);
    client.stop();
  });

  it("replaced under the read (UNAVAILABLE with no reason), then ready: connected", async () => {
    const { client, accounts, seen, saved } = await keySignIn(
      onMain((n) => (n === 0 ? new GatewayError(SUPERSEDED) : "ready")),
    );
    await saved;
    await until(() => accounts().signIn?.result != null);
    expect(accounts().signIn).toMatchObject({ stage: "connected", result: { readFailed: false } });
    expect(seen.reads.filter((each) => each === "main")).toHaveLength(2);
    client.stop();
  });

  it("refused: Signed in, not confirmed at once, after one read", async () => {
    const { client, accounts, seen, saved } = await keySignIn(
      onMain(() => new GatewayError({ code: "INVALID_REQUEST", message: "unknown agent" })),
    );
    await saved;
    await until(() => accounts().signIn?.result != null);
    expect(accounts().signIn).toMatchObject({ stage: "unverified", result: { readFailed: true } });
    expect(seen.reads.filter((each) => each === "main")).toHaveLength(1);
    client.stop();
  });

  it("not ready past the bound: Signed in, not confirmed, after the bound's reads", async () => {
    const { client, accounts, seen, saved } = await keySignIn(onMain(() => NOT_READY));
    await saved;
    await until(() => accounts().signIn?.result != null);
    expect(accounts().signIn).toMatchObject({ stage: "unverified", result: { readFailed: true } });
    expect(seen.reads.filter((each) => each === "main")).toHaveLength(1 + READ_AGAIN_TRIES);
    client.stop();
  });

  it("the two reads go one after the other, the target bot first, and only after the save answered", async () => {
    const { client, fake, accounts, seen, saved } = await keySignIn(() => "ready");
    await saved;
    await until(() => accounts().signIn?.result != null);
    expect(seen.reads.slice(0, 2)).toEqual(["main", "otto"]);
    expect(seen.most).toBe(1);
    // Every read counted came after the gateway answered the step that carried the key.
    expect(fake.typed.filter((value) => value === KEY)).toHaveLength(1);
    client.stop();
  });

  it("a connection lost during the wait ends the wait at once: nothing is read again", async () => {
    const answered = deferred<void>();
    const { client, fake, seen, saved } = await keySignIn(
      onMain(() => {
        answered.resolve();
        return NOT_READY;
      }),
      // The bound's waits come to 15 s here: the wait must end with the connection, not run out.
      { readAgainMs: 1_000 },
    );
    await answered.promise;
    await sleep(50);
    fake.gateway.refuseConnections = true;
    const lost = Date.now();
    fake.gateway.dropAll();
    await saved;
    expect(Date.now() - lost).toBeLessThan(900);
    await sleep(100);
    expect(seen.reads.filter((each) => each === "main")).toHaveLength(1);
    client.stop();
  });

  it("Check now pressed during the wait: one read of the bot, not two waits", async () => {
    const waiting = deferred<void>();
    const { client, accounts, seen, saved } = await keySignIn(
      onMain((n) => {
        if (n > 0) return "ready";
        waiting.resolve();
        return NOT_READY;
      }),
      { readAgainMs: 400 },
    );
    await waiting.promise;
    await sleep(50);
    // Pressed while the first answer waits to be asked again: its read answers for both.
    await client.checkLock("main");
    await saved;
    expect(accounts().signIn).toMatchObject({ stage: "connected" });
    expect(seen.reads.filter((each) => each === "main")).toHaveLength(2);
    client.stop();
  });
});

describe("#1008: reads asked again go one at a time", () => {
  it("two bots not ready at once: their reads again go out one at a time, in the order asked", async () => {
    const { client, fake, accounts } = await accountsClient();
    const status = fake.gateway.handlers["models.authStatus"]!;
    const asked = new Set<string>();
    const again: string[] = [];
    let out = 0;
    let most = 0;
    fake.gateway.handlers["models.authStatus"] = async (params) => {
      const { agentId } = params as { agentId: string };
      if (!asked.has(agentId)) {
        asked.add(agentId);
        return NOT_READY;
      }
      again.push(agentId);
      out += 1;
      most = Math.max(most, out);
      await sleep(20);
      out -= 1;
      return status(params);
    };
    await client.refreshAccounts();
    expect(accounts().status).toBe("ready");
    expect(again).toEqual(["main", "otto", "pip"]);
    expect(most).toBe(1);
    client.stop();
  });

  it("no read is asked again while a save of the app's is out", async () => {
    const { client, fake, accounts } = await accountsClient();
    const status = fake.gateway.handlers["models.authStatus"]!;
    const next = fake.gateway.handlers["wizard.next"]!;
    const saving = deferred<void>();
    const sent = deferred<void>();
    fake.gateway.handlers["wizard.next"] = async (params) => {
      if ((params as { answer?: { value?: unknown } }).answer?.value === KEY) {
        sent.resolve();
        await saving.promise;
      }
      return next(params);
    };
    const pip: number[] = [];
    let first = true;
    fake.gateway.handlers["models.authStatus"] = (params) => {
      const { agentId } = params as { agentId: string };
      if (agentId !== "pip") return status(params);
      pip.push(Date.now());
      if (first) {
        first = false;
        return NOT_READY;
      }
      return status(params);
    };
    const signedIn = client.saveApiKey("acme", KEY, null);
    await sent.promise;
    const loaded = client.refreshAccounts();
    await until(() => pip.length === 1);
    await sleep(200);
    expect(pip).toHaveLength(1);
    saving.resolve();
    await loaded;
    expect(pip.length).toBeGreaterThan(1);
    expect(accounts().status).toBe("ready");
    await signedIn;
    client.stop();
  });
});

describe("#1008: a read refused while a save is out", () => {
  it("a load's read sent before the save and refused during it is asked again only after the save answered", async () => {
    const { client, fake, accounts } = await accountsClient();
    const status = fake.gateway.handlers["models.authStatus"]!;
    const next = fake.gateway.handlers["wizard.next"]!;
    const saving = deferred<void>();
    const sent = deferred<void>();
    fake.gateway.handlers["wizard.next"] = async (params) => {
      if ((params as { answer?: { value?: unknown } }).answer?.value === KEY) {
        sent.resolve();
        await saving.promise;
      }
      return next(params);
    };
    // Pip's read of the load is held until the key is sent, then refused as superseded.
    const pip: string[] = [];
    let held = true;
    fake.gateway.handlers["models.authStatus"] = async (params) => {
      const { agentId } = params as { agentId: string };
      if (agentId !== "pip") return status(params);
      pip.push(held ? "first" : "again");
      if (held) {
        held = false;
        await sent.promise;
        throw new GatewayError(SUPERSEDED);
      }
      return status(params);
    };
    const loaded = client.refreshAccounts();
    await until(() => pip.length === 1);
    const signedIn = client.saveApiKey("acme", KEY, null);
    await sent.promise;
    await sleep(200);
    expect(pip).toEqual(["first"]);
    saving.resolve();
    await loaded;
    await signedIn;
    // Asked again once the save answered (the reads after the sign-in read Pip again too).
    expect(pip.slice(0, 2)).toEqual(["first", "again"]);
    expect(accounts().status).toBe("ready");
    client.stop();
  });
});

describe("#1008: the machines page's read of a bot's accounts", () => {
  it("not ready, then ready: the accounts are shown, not unavailable", async () => {
    const { client, fake } = await accountsClient();
    const status = fake.gateway.handlers["models.authStatus"]!;
    let reads = 0;
    fake.gateway.handlers["models.authStatus"] = (params) => {
      reads += 1;
      return reads === 1 ? NOT_READY : status(params);
    };
    const { accounts } = await client.readPlacement("otto", "inventory");
    expect(Array.isArray(accounts)).toBe(true);
    expect(reads).toBe(2);
    client.stop();
  });
});
