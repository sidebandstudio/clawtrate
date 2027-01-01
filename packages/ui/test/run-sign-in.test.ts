import { signInTarget } from "../src/setup/SignInButton.tsx";
import assert from "node:assert/strict";
import { it } from "vitest";
import type { ClawtrateState } from "@clawtrate/core";
import { pageOf, requestAgentsPage, setAgentsPageHandler } from "../src/setup/agents-page.ts";
import {
  canCheck,
  canRetry,
  canStop,
  checkRunPlan,
  closeCheck,
  noteSignIn,
  planForRun,
  signInState,
  sameSignIn,
  type RunCheck,
} from "../src/setup/run-sign-in.ts";

function card(subscription = "codex") {
  const row = { agent: "codex", state: "ready", lookedAt: 90 } as const;
  const account = {
    id: `codex:${subscription}`,
    provider: "codex",
    subscription,
    ownSignIn: "ready" as const,
  };
  const state = {
    engineAgents: [row],
    bots: [{ id: "bot" }],
    connection: {
      engine: true,
      gatewayId: "one",
      target: 1,
      hello: 1,
      status: "connected",
      canManage: true,
    },
    accounts: {
      accounts: [account],
      bindings: [{ botId: "bot", provider: "codex", account: account.id }],
    },
  } as unknown as ClawtrateState;
  const plan = planForRun(state, "bot", "run", 100, subscription)!;
  const commands: unknown[] = [];
  let check: RunCheck | null = null;
  const press = (reply: ReturnType<Parameters<typeof checkRunPlan>[2]>) =>
    checkRunPlan(
      plan,
      () => state,
      (command) => {
        commands.push(command);
        return reply;
      },
      (update) => {
        check = update(check);
      },
    );
  return {
    plan,
    state,
    row,
    account,
    commands,
    press,
    read: () => check,
    back: () => {
      check = closeCheck(check);
    },
    status: () => signInState(plan, row, account, check),
  };
}

it("#8503: Sign in opens only the failed subscription and respects who can run this computer", () => {
  const own = card();
  const named = card("work");
  assert.deepEqual(signInTarget(own.state, "codex"), { agent: "codex" });
  assert.deepEqual(signInTarget(named.state, "work"), { account: "codex:work" });
  assert.equal(signInTarget(named.state, "removed"), null);
  assert.equal(
    signInTarget(
      { ...own.state, connection: { ...own.state.connection, cantRunComputer: true } },
      "codex",
    ),
    null,
  );
});

it("#6507: every Sign in opening checks afresh and stale Ready cannot hide the sign-in step", async () => {
  const at = card();
  const late = Promise.withResolvers<void>();
  const first = at.press(late.promise);
  assert.equal(at.status(), "looking");
  at.back();
  await at.press(Promise.resolve());
  late.reject(new Error("old check"));
  await first;
  assert.equal(at.read()?.phase, "checked");
  assert.equal(at.status(), "unchecked");
  const after = { ...at.row, lookedAt: 101 };
  assert.equal(
    signInState(at.plan, { ...after, state: "not-signed-in" }, at.account, at.read()),
    "not-signed-in",
  );
  assert.equal(signInState(at.plan, after, at.account, at.read()), "ready");
  at.back();
  assert.deepEqual(
    at.commands,
    Array(2).fill({ type: "refreshAccounts", fresh: true, keepRefusals: true }),
  );
});

it("#6507: a named plan trusts only its own check and the end of its own sign-in", async () => {
  const at = card("work");
  const reply = { subscription: "work", agent: "codex", state: "not-signed-in" };
  await at.press(Promise.resolve(reply));
  assert.deepEqual(at.commands, [
    {
      type: "refreshAccounts",
      fresh: true,
      keepRefusals: true,
      subscription: "work",
      stamp: { gatewayId: "one", target: 1 },
    },
  ]);
  assert.equal(at.status(), "not-signed-in");
  const end = { ...at.account, ownLastSignIn: "finished" as const, ownLastSignInId: "new" };
  const checked = at.read()!;
  assert.equal(signInState(at.plan, at.row, end, { ...checked, attempt: "old" }), "not-signed-in");
  assert.equal(signInState(at.plan, at.row, end, { ...checked, attempt: "new" }), "ready");
  await at.press(Promise.resolve({ ...reply, state: "ready" }));
  assert.equal(at.status(), "ready");
  assert.equal(
    signInState(at.plan, at.row, { ...at.account, ownSignIn: "unchecked" }, at.read()),
    "unchecked",
  );
});

it("#6507: failed, obsolete and mismatched checks never enable retry on a named plan", async () => {
  const at = card("work");
  const answer = { subscription: "work", agent: "codex", state: "ready" };
  await at.press(Promise.reject(new Error("not checked")));
  assert.equal(at.status(), "unchecked");
  for (const value of [
    undefined,
    { ...answer, subscription: "other" },
    { ...answer, agent: "claude" },
  ]) {
    await at.press(Promise.resolve(value));
    assert.equal(at.status(), "unchecked");
  }
  const waiting = at.press(Promise.resolve(answer));
  at.back();
  await waiting;
  assert.equal(at.read(), null);
  assert.equal(at.status(), "unchecked");
});

it("#6507: a moved bot, missing plan, different computer or lost rights cannot start a check", async () => {
  const at = card("work");
  assert.equal(planForRun(at.state, "bot", "run", 100, undefined), null);
  assert.equal(planForRun(at.state, "bot", "run", 100, "another"), null);
  assert.equal(
    canCheck(at.state, { ...at.plan, agent: "claude", profileId: "claude:work" }),
    false,
  );
  for (const change of [{ target: 2 }, { hello: 2 }, { canManage: false }, { onlyReads: true }]) {
    const current = card();
    Object.assign(current.state.connection, change);
    await current.press(Promise.resolve());
    assert.deepEqual(current.commands, []);
  }
});

it("#6507: ordinary Welcome and Providers keep their existing opening controls", () => {
  const pages: unknown[] = [];
  const forget = setAgentsPageHandler((agent, from) => pages.push(pageOf(agent, from, "one")));
  try {
    requestAgentsPage();
    requestAgentsPage("claude", "providers");
    assert.deepEqual(pages, [
      { open: null, on: "one" },
      { open: "claude", from: "providers", on: "one" },
    ]);
  } finally {
    forget();
  }
});

it("#6507: Check again cannot clear a newer sign-in or one on a new connection", () => {
  assert.equal(sameSignIn(undefined, 1, 1, 1), false);
  assert.equal(sameSignIn(1, 2, 1, 1), false);
  assert.equal(sameSignIn(1, 1, 1, 2), false);
  assert.equal(sameSignIn(1, 1, 1, 1), true);
});

it("#6507: a failed look can advance the time on cached Ready, even after Back", async () => {
  const at = card();
  const timedOut = { ...at.row, lookedAt: 115, checkFailed: "timed-out" as const };
  const before = at.press(Promise.resolve());
  at.back();
  await before;
  assert.equal(signInState(at.plan, timedOut, at.account, at.read()), "unchecked");
  await at.press(Promise.resolve());
  assert.equal(signInState(at.plan, timedOut, at.account, at.read()), "unchecked");
  at.back();
  assert.equal(signInState(at.plan, timedOut, at.account, at.read()), "unchecked");
  assert.equal(signInState(at.plan, { ...at.row, lookedAt: 116 }, at.account, at.read()), "ready");
});

it("#6507: a cancelled sign-in cannot finish a pending replacement on the same plan", async () => {
  const at = card("work");
  await at.press(Promise.resolve({ subscription: "work", agent: "codex", state: "not-signed-in" }));
  const opening = at.read()!;
  const first = noteSignIn(opening, opening, { result: "started", id: "first" });
  const pending = noteSignIn(first, opening);
  const late = { ...at.account, ownLastSignIn: "finished" as const, ownLastSignInId: "first" };
  assert.equal(signInState(at.plan, at.row, late, pending), "not-signed-in");
  const next = noteSignIn(pending, opening, { result: "started", id: "next" });
  assert.equal(signInState(at.plan, at.row, late, next), "not-signed-in");
  assert.equal(signInState(at.plan, at.row, { ...late, ownLastSignInId: "next" }, next), "ready");
});

it("#6507: Already after Back needs this opening's answer and the same account's Ready", async () => {
  const at = card("work");
  const reply = { subscription: "work", agent: "codex", state: "not-signed-in" };
  await at.press(Promise.resolve(reply));
  const first = at.read()!;
  at.back();
  await at.press(Promise.resolve(reply));
  const next = at.read()!;
  assert.equal(noteSignIn(next, first, { result: "already" }), next);
  assert.equal(at.status(), "not-signed-in");
  const already = noteSignIn(next, next, { result: "already" });
  assert.equal(signInState(at.plan, at.row, { id: at.account.id }, already), "unchecked");
  assert.equal(
    signInState(at.plan, at.row, { ...at.account, id: "codex:other" }, already),
    "unchecked",
  );
  assert.equal(signInState(at.plan, at.row, at.account, already), "ready");
  assert.equal(at.commands.length, 2);
});

it("#6507: a bot moved to another computer has no plan to check or retry, whenever it moves", async () => {
  const at = card();
  const row = { ...at.row, lookedAt: 101 };
  at.state.engineAgents = [row] as never;
  assert.equal(canRetry(at.state, at.plan, at.read()), true);
  const move = (worksOn?: string) => {
    at.state.bots = [{ id: "bot", ...(worksOn && { worksOn }) }] as never;
  };
  // While the check is out: its answer is of a computer the bot has left.
  const late = Promise.withResolvers<void>();
  const pending = at.press(late.promise);
  move("other");
  late.resolve();
  await pending;
  assert.equal(at.read()?.phase, "failed");
  // After it: the same agent, plan and binding there are not the ones that were checked.
  assert.equal(planForRun(at.state, "bot", "run", 100, "codex"), null);
  assert.equal(canCheck(at.state, at.plan), false);
  assert.equal(canRetry(at.state, at.plan, null), false);
  // What was started here can still be stopped, also from the next connection to this computer.
  assert.equal(canStop(at.state, at.plan), true);
  Object.assign(at.state.connection, { status: "disconnected", hello: 2 });
  assert.equal(canStop(at.state, at.plan), true);
  at.state.connection.gatewayId = "two";
  assert.equal(canStop(at.state, at.plan), false);
  Object.assign(at.state.connection, { status: "connected", hello: 1, gatewayId: "one" });
  move();
  assert.equal(canRetry(at.state, at.plan, null), true);
  at.state.bots = [];
  assert.equal(canRetry(at.state, at.plan, null), false);
});

it("#6507: a named plan's own look after the failure restores retry with no check from here", () => {
  const at = card("work");
  const seen = (change: object, row: object = at.row) =>
    signInState(at.plan, row as never, { ...at.account, ...change }, null);
  assert.equal(seen({ ownLookedAt: 101 }), "ready");
  assert.equal(seen({ ownLookedAt: 101, ownSignIn: "not-signed-in" }), "not-signed-in");
  // From before the failure, at it, or with no time: it says nothing of it.
  for (const ownLookedAt of [99, 100, undefined]) assert.equal(seen({ ownLookedAt }), "unchecked");
  // Nor does a sign-in that ended with no time, the agent's own later look, or another plan's.
  assert.equal(seen({ ownLastSignIn: "finished", ownLastSignInId: "one" }), "unchecked");
  assert.equal(seen({}, { ...at.row, lookedAt: 101 }), "unchecked");
  assert.equal(seen({ ownLookedAt: 101, id: "codex:other" }), "unchecked");
});

it("#6731: only a look newer than the one a check opened on makes its named plan ready", async () => {
  const at = card("work");
  // Found ready after the run failed, then signed out by the check, whose own look is told late.
  Object.assign(at.account, { ownLookedAt: 101 });
  await at.press(Promise.resolve({ subscription: "work", agent: "codex", state: "not-signed-in" }));
  const seen = (change: object) =>
    signInState(at.plan, at.row, { ...at.account, ...change }, at.read());
  for (const closed of [false, true]) {
    if (closed) at.back();
    assert.equal(seen({}), "not-signed-in");
    assert.equal(seen({ ownLookedAt: 102, ownSignIn: "not-signed-in" }), "not-signed-in");
    assert.equal(seen({ ownLookedAt: 102, ownSignIn: "unknown" }), "not-signed-in");
    assert.equal(seen({ ownLookedAt: 103, id: "codex:other" }), "unchecked");
    assert.equal(seen({ ownLookedAt: 103 }), "ready");
  }
});
