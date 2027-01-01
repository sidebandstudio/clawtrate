import assert from "node:assert/strict";
import { parseBridgeCommand } from "@clawtrate/core";
import { it } from "vitest";
import { ACCOUNT_COMMANDS } from "../src/commands/accounts.ts";

const stamp = { gatewayId: "engine", target: 1 };
const exact = { type: "refreshAccounts", fresh: true, subscription: "s25", stamp } as const;
const ready = { subscription: "s25", agent: "codex", state: "ready" };
const lookup = ["agents.look", { subscription: "s25", fresh: true }];

function setup(answer: unknown) {
  const connection = { ...stamp, hello: 1, status: "connected", scopes: ["read"] };
  const program = { agent: "codex", updating: false };
  const subscriptions = ["codex", ...Array.from({ length: 25 }, (_, i) => `s${i + 1}`)].map(
    (id) => ({ id, isDefault: id === "codex", agent: "codex", homeChanged: false }),
  );
  const accounts = subscriptions.map(({ id }) => ({
    id: `codex:${id}`,
    provider: "codex",
    kind: "subscription",
    subscription: id,
  }));
  const calls: unknown[] = [];
  const client = {
    state: { connection, accounts: { accounts }, engineAgents: [program] },
    subscriptions: () => subscriptions,
    async call(kind: string, payload: unknown) {
      calls.push([kind, payload]);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const refresh = ACCOUNT_COMMANDS.refreshAccounts;
  const viewer = { client } as unknown as Parameters<typeof refresh>[1];
  const run = (command: Parameters<typeof refresh>[0] = exact) => refresh(command, viewer);
  return { run, calls, connection, program, subscriptions, accounts };
}

it("#6507: an exact refresh needs a fresh look, the plan id and where it was read", () => {
  assert.deepEqual(parseBridgeCommand(exact), exact);
  const bulk = { type: "refreshAccounts", named: true, fresh: true };
  assert.deepEqual(parseBridgeCommand(bulk), bulk);
  for (const change of [
    { subscription: undefined },
    { subscription: "" },
    { subscription: " " },
    { subscription: 25 },
    { subscription: "s25\n" },
    { fresh: undefined },
    { fresh: false },
    { named: true },
    { profileId: "codex:s25" },
    { stamp: undefined },
    { stamp: { gatewayId: null, target: 1 } },
    { stamp: { gatewayId: " ", target: 1 } },
    { stamp: { gatewayId: "engine" } },
    { stamp: { ...stamp, target: -1 } },
  ]) {
    assert.throws(() => parseBridgeCommand({ ...exact, ...change }));
  }
  assert.throws(() => parseBridgeCommand({ type: "refreshAccounts", stamp }));
  assert.throws(() => parseBridgeCommand({ type: "refreshAccounts", subscription: "s25" }));
});

it("#9105: a fresh Sign in check keeps refusals through the bridge for either kind of plan", async () => {
  for (const target of [{}, { subscription: "s25", stamp }]) {
    const { run, calls } = setup(ready);
    const command = { type: "refreshAccounts", fresh: true, keepRefusals: true, ...target };
    const parsed = parseBridgeCommand(command);
    assert.deepEqual(parsed, command);
    assert.equal(parsed.type, "refreshAccounts");
    await run(parsed);
    assert.deepEqual(calls, [
      [
        "agents.look",
        { fresh: true, keepRefusals: true, ...("stamp" in target && { subscription: "s25" }) },
      ],
    ]);
  }
});

it("#6507: only the 25th named plan is checked and only its own answer comes back", async () => {
  const { run, calls } = setup({ ...ready, models: ["other"], lastSignIn: "finished" });
  assert.deepEqual(await run(), ready);
  assert.deepEqual(calls, [lookup]);
  for (const state of ["not-signed-in", "not-found", "unknown"]) {
    const other = { ...ready, state };
    assert.deepEqual(await setup(other).run(), other);
  }
});

it("#6507: a refusal or incomplete answer never falls back to another look or cached Ready", async () => {
  for (const answer of [
    new Error("refused"),
    null,
    undefined,
    {},
    { ...ready, subscription: "s24" },
    { ...ready, agent: "claude" },
    { ...ready, state: "unchecked" },
    { ...ready, state: "looking" },
    { ...ready, state: "pending" },
    { ...ready, signingIn: true },
    { ...ready, updating: true },
    { ...ready, checkFailed: "timed-out" },
  ]) {
    const { run, calls } = setup(answer);
    await assert.rejects(run());
    assert.deepEqual(calls, [lookup]);
  }
});

it("#6507: only a listed named plan on the connected device can be checked", async () => {
  for (const subscription of ["codex", "absent", "codex:s25"]) {
    const { run, calls } = setup(ready);
    await assert.rejects(run({ ...exact, subscription }));
    assert.deepEqual(calls, []);
  }
});

it("#6507: switching devices, losing access or updating the program invalidates the look", async () => {
  const changes: ((s: ReturnType<typeof setup>) => void)[] = [
    ({ connection }) => {
      connection.gatewayId = "other";
    },
    ({ connection }) => {
      connection.target++;
    },
    ({ connection }) => {
      connection.status = "disconnected";
    },
    ({ connection }) => {
      connection.scopes = [];
    },
    ({ program }) => {
      program.updating = true;
    },
    ({ subscriptions }) => {
      subscriptions.pop();
    },
    ({ accounts }) => {
      accounts[25]!.id = "codex:s24";
    },
    ({ accounts }) => {
      accounts.pop();
    },
    ({ subscriptions }) => {
      subscriptions[25]!.agent = "claude";
    },
    ({ subscriptions }) => {
      subscriptions[25]!.isDefault = true;
    },
    ({ subscriptions }) => {
      subscriptions[25]!.homeChanged = true;
    },
  ];
  for (const change of changes) {
    const before = setup(ready);
    change(before);
    await assert.rejects(before.run());
    assert.deepEqual(before.calls, []);
    const during = setup(ready);
    const pending = during.run();
    change(during);
    await assert.rejects(pending);
    assert.deepEqual(during.calls, [lookup]);
  }
  const { run, connection } = setup(ready);
  const pending = run();
  connection.hello++;
  await assert.rejects(pending);
});

it("#6507: ordinary and bulk refreshes return nothing and Check again reaches each named plan checked", async () => {
  const { run, calls } = setup(ready);
  assert.equal(await run({ type: "refreshAccounts" }), undefined);
  assert.equal(await run({ type: "refreshAccounts", fresh: true, named: true }), undefined);
  assert.deepEqual(calls.slice(0, 2), [
    ["agents.look", {}],
    ["agents.look", { fresh: true }],
  ]);
  assert.equal(calls.length, 26);
  assert.deepEqual(calls.at(-1), ["agents.look", { subscription: "s24", fresh: true }]);
});
