// #1008: a sign-in or a key save is confirmed by the read that shows its new account. The target
// bot's own read, sent after the gateway answered the save, shows an account that wasn't there
// before the press: the sign-in is confirmed, whatever the other bot's read does. That read only
// says where the account landed: refused to the end of its tries (an auth change that met a
// refreshing read leaves OpenClaw 2026.11.11 and 2026.11.12 refusing the other bots for a while),
// where is left unsaid (`landed: "unknown"`), never guessed. "Signed in, not confirmed" stays for
// a target read that can't be had, or that shows no new account.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClawtrateClient } from "../src/client.ts";
import { ACCOUNT_LANDED_WAIT_MS, ACCOUNT_STATUS_WAIT_MS } from "../src/accounts.ts";
import { READ_AGAIN_TRIES } from "../src/read-again.ts";
import { accountsClient, CHOICES } from "./accounts-fake.ts";
import { deferred, GatewayError, sleep, until } from "./fake-gateway.ts";

const KEY = "clawtrate-dev-key.acme.made-up-0043";
/** The refusal of a refreshed read whose catalogue was replaced under it (2026.11.10 and later). */
const superseded = (bot: string) =>
  new GatewayError({
    code: "UNAVAILABLE",
    message: `prepared model runtime publication was superseded for /made-up/agents/${bot}/agent`,
  });

type Fake = Awaited<ReturnType<typeof accountsClient>>["fake"];
/** Every way an account is saved and confirmed: the new one is `acme:travel`, saved for main. */
const WAYS: Record<string, (client: ClawtrateClient, fake: Fake) => Promise<unknown>> = {
  "a key save": (client) => client.saveApiKey("acme", KEY, null),
  "a key typed as the sign-in's first answer": async (client) => {
    await client.startSignIn(CHOICES.key, null);
    await until(() => client.state.accounts.signIn?.stage === "entering");
    await client.answerSignIn(KEY);
  },
  "a browser sign-in": async (client) => {
    await client.startSignIn(CHOICES.browser, null);
    await until(() => client.state.accounts.signIn?.stage === "entering");
    await client.answerSignIn("made-up-code-7");
  },
  "a device-code sign-in": async (client, fake) => {
    await client.startSignIn(CHOICES.device, null);
    await until(() => client.state.accounts.signIn?.stage === "waiting");
    fake.answerDevice();
  },
};

/** Whether a status read of `bot` after the save is refused; `n` reads of it came before. */
type Refuse = (bot: string, n: number) => boolean;

/**
 * A client whose status reads, once the gateway has answered the save, are refused as superseded
 * where `refuse` says. `after` counts the reads of each bot sent after the save.
 */
async function saving(refuse: Refuse, options: { readAgainMs?: number } = {}) {
  const { client, fake, accounts } = await accountsClient(options);
  const status = fake.gateway.handlers["models.authStatus"]!;
  const next = fake.gateway.handlers["wizard.next"]!;
  const seen = {
    saved: false,
    savedAt: 0,
    after: [] as string[],
    at: [] as Array<[string, number]>,
  };
  const reads = (bot: string) => seen.after.filter((each) => each === bot).length;
  fake.gateway.handlers["wizard.next"] = async (params) => {
    const answer = await next(params);
    if ((answer as { done?: unknown } | null)?.done === true && !seen.saved) {
      seen.saved = true;
      seen.savedAt = Date.now();
    }
    return answer;
  };
  fake.gateway.handlers["models.authStatus"] = async (params) => {
    const { agentId } = params as { agentId: string };
    if (!seen.saved) return status(params);
    const n = reads(agentId);
    seen.after.push(agentId);
    seen.at.push([agentId, Date.now() - seen.savedAt]);
    await sleep(5);
    if (refuse(agentId, n)) throw superseded(agentId);
    return status(params);
  };
  return { client, fake, accounts, seen, reads };
}

const settled = (client: ClawtrateClient) =>
  until(() => client.state.accounts.signIn?.result != null, 10_000);

describe("#1008: the target's read that shows the new account confirms it", () => {
  for (const [way, run] of Object.entries(WAYS))
    it(`the other bot refused as superseded to the end of its tries: confirmed, where unsaid (${way})`, async () => {
      const { client, fake, accounts, reads } = await saving((bot) => bot === "otto");
      await run(client, fake);
      await settled(client);
      const signIn = accounts().signIn!;
      expect(signIn.stage).toBe("connected");
      expect(signIn.result).toMatchObject({
        added: ["acme:travel"],
        landed: "unknown",
        keptBy: null,
        readFailed: false,
      });
      // The other bot's read was asked as often as before; then the lock checks were made, otto's
      // (refused, so its lock is said unchecked when it was locked) and pip's.
      expect(reads("otto")).toBeGreaterThanOrEqual(1 + READ_AGAIN_TRIES + 1);
      expect(reads("pip")).toBeGreaterThanOrEqual(1);
      for (const lock of signIn.result!.locks.filter((each) => each.botId === "otto"))
        expect(lock.outcome).toBe("unchecked");
      client.stop();
    });

  it("the other bot's read answering on a later try: confirmed, with where it landed", async () => {
    const { client, fake, accounts, reads } = await saving((bot, n) => bot === "otto" && n < 2);
    await WAYS["a key save"]!(client, fake);
    await settled(client);
    expect(accounts().signIn).toMatchObject({
      stage: "connected",
      result: { added: ["acme:travel"], landed: "shared", keptBy: null, readFailed: false },
    });
    expect(reads("otto")).toBeGreaterThanOrEqual(3);
    client.stop();
  });

  it("the target's own read refused to the end: Signed in, not confirmed", async () => {
    const { client, fake, accounts, reads } = await saving(() => true);
    await WAYS["a key save"]!(client, fake);
    await settled(client);
    expect(accounts().signIn).toMatchObject({ stage: "unverified", result: { readFailed: true } });
    // Asked to the end of its tries (the load after it reads main once more).
    expect(reads("main")).toBeGreaterThanOrEqual(1 + READ_AGAIN_TRIES);
    client.stop();
  });

  it("a key saved over an account already listed, the other bot refused: not confirmed, as before", async () => {
    // Nothing new in the target's read: `acme:work` was listed before the press.
    const { client, fake, accounts } = await saving((bot) => bot === "otto");
    fake.nextEnding = { outcome: "approve", account: "work" };
    await WAYS["a browser sign-in"]!(client, fake);
    await settled(client);
    expect(accounts().signIn).toMatchObject({
      stage: "unverified",
      result: { added: [], readFailed: true },
    });
    client.stop();
  });
});

describe("#1008: only the confirmation's own read, after the save, confirms it", () => {
  it("a load's read out from before the press, answered with the account after the save, doesn't confirm it", async () => {
    const { client, fake, accounts } = await accountsClient();
    const status = fake.gateway.handlers["models.authStatus"]!;
    const next = fake.gateway.handlers["wizard.next"]!;
    let saved = false;
    let held: Promise<void> | null = deferred<void>().promise;
    const release = deferred<void>();
    held = release.promise;
    fake.gateway.handlers["wizard.next"] = async (params) => {
      const answer = await next(params);
      if ((answer as { done?: unknown } | null)?.done === true) saved = true;
      return answer;
    };
    let early = 0;
    fake.gateway.handlers["models.authStatus"] = async (params) => {
      const { agentId } = params as { agentId: string };
      if (!saved) {
        // The load's read of main, sent before the press, answers only after the save.
        if (agentId === "main" && held) {
          const wait = held;
          held = null;
          early += 1;
          await wait;
        }
        return status(params);
      }
      // Every read sent after the save is refused: none of them shows the account.
      throw superseded(agentId);
    };
    const load = client.refreshAccounts();
    await until(() => early === 1);
    const press = WAYS["a browser sign-in"]!(client, fake);
    await until(() => saved);
    release.resolve();
    await load;
    await press;
    await settled(client);
    expect(accounts().signIn).toMatchObject({ stage: "unverified", result: { readFailed: true } });
    client.stop();
  });
});

describe("#1008: a confirmed sign-in stays confirmed", () => {
  it("a later load, answered or refused, leaves it confirmed and its where unsaid; a sign-in opened again is its own", async () => {
    let refusing = true;
    const { client, fake, accounts } = await saving((bot) => refusing && bot === "otto");
    await WAYS["a key save"]!(client, fake);
    await settled(client);
    const confirmed = accounts().signIn!;
    expect(confirmed).toMatchObject({ stage: "connected", result: { landed: "unknown" } });
    // A load with the other bot refused still: nothing turns it back.
    await client.refreshAccounts();
    expect(accounts().signIn).toEqual(confirmed);
    // A load with the other bot answering: the sign-in's result stays as it was.
    refusing = false;
    await client.refreshAccounts();
    expect(accounts().signIn).toEqual(confirmed);
    // Opened again for another account: the late reads answer nothing of the new one.
    expect(await client.dismissSignIn()).toEqual({ dismissed: true });
    fake.nextEnding = { outcome: "approve", account: "later" };
    await client.startSignIn(CHOICES.device, null);
    await until(() => accounts().signIn?.stage === "waiting");
    await client.refreshAccounts();
    expect(accounts().signIn).toMatchObject({ stage: "waiting", result: null });
    client.stop();
  });
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * A key save with the client's own waits (1, 2, 4, 8 s), on a fake clock: the time from the save's
 * answer to the sign-in's result, and the reads of each bot in between.
 */
async function timed(refuse: Refuse) {
  const harness = await saving(refuse, { readAgainMs: 1_000 });
  const { client, accounts, seen } = harness;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  void client.saveApiKey("acme", KEY, null);
  let settledAt = 0;
  for (let step = 0; step < 400 && !settledAt; step += 1) {
    await vi.advanceTimersByTimeAsync(50);
    if (accounts().signIn?.result != null) settledAt = Date.now();
  }
  vi.useRealTimers();
  /** When each read of `bot` was sent, in ms after the save's answer. */
  const sentAt = (bot: string) => seen.at.filter(([each]) => each === bot).map(([, ms]) => ms);
  return { ...harness, waited: settledAt - seen.savedAt, sentAt };
}

describe("#1008: where it landed waits at most ACCOUNT_LANDED_WAIT_MS once the target has shown it", () => {
  it("the target confirms at once and the other bot stays refused: confirmed without the line within about 3 s, not 16", async () => {
    const { client, accounts, waited, sentAt } = await timed((bot) => bot === "otto");
    expect(accounts().signIn).toMatchObject({
      stage: "connected",
      result: { added: ["acme:travel"], landed: "unknown", readFailed: false },
    });
    // Its first try and the retry after 1 s; the next would come 2 s later, past the bound. (Its
    // lock check and the load after the result read it again.)
    expect(sentAt("otto").filter((ms) => ms < ACCOUNT_LANDED_WAIT_MS)).toHaveLength(2);
    expect(waited).toBeLessThanOrEqual(ACCOUNT_LANDED_WAIT_MS + 1_000);
    client.stop();
  });

  it("the other bot answers on its retry at 1 s: confirmed with the line", async () => {
    const { client, accounts, waited } = await timed((bot, n) => bot === "otto" && n === 0);
    expect(accounts().signIn).toMatchObject({
      stage: "connected",
      result: { added: ["acme:travel"], landed: "shared", readFailed: false },
    });
    expect(waited).toBeLessThanOrEqual(ACCOUNT_LANDED_WAIT_MS);
    client.stop();
  });

  it("the 3 s run from the target's answer, not from the press: a late target still leaves the other bot its retry", async () => {
    // Main answers on its third try, about 3 s after the save; otto is refused once, then answers.
    const { client, accounts, waited, sentAt } = await timed(
      (bot, n) => (bot === "main" && n < 2) || (bot === "otto" && n === 0),
    );
    expect(sentAt("main")[2]).toBeGreaterThanOrEqual(3_000);
    expect(accounts().signIn).toMatchObject({
      stage: "connected",
      result: { added: ["acme:travel"], landed: "shared", readFailed: false },
    });
    expect(waited).toBeGreaterThan(ACCOUNT_LANDED_WAIT_MS);
    client.stop();
  });

  it("the target's own read refused at first still gets its full retries within ACCOUNT_STATUS_WAIT_MS", async () => {
    // Refused three times: answered on the retry after 1 + 2 + 4 s, past the other bot's 3 s.
    const { client, accounts, waited } = await timed((bot, n) => bot === "main" && n < 3);
    expect(accounts().signIn).toMatchObject({
      stage: "connected",
      result: { added: ["acme:travel"], landed: "shared", readFailed: false },
    });
    expect(waited).toBeGreaterThan(7_000);
    expect(waited).toBeLessThanOrEqual(ACCOUNT_STATUS_WAIT_MS);
    client.stop();
  });
});
