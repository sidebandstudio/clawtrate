// Whether Claude Code named no paid plan for the account it is signed in with (#7464), and every
// answer in which somebody may have one after all: then nothing is said of it.
import { expect, it } from "vitest";
import { ClaudeAdapter } from "../../src/claude/adapter.ts";
import type { StartProgram } from "../../src/name.ts";

/** A look at a Claude Code whose `auth status` prints `status`. */
async function look(status: Record<string, unknown>) {
  const startProgram: StartProgram = (call) => ({
    ended: Promise.resolve({
      code: 0,
      stdout: call.args[0] === "--version" ? "2.1.331 (Claude Code)\n" : JSON.stringify(status),
    }),
    stop() {},
  });
  const adapter = new ClaudeAdapter({ claudePath: process.execPath, startProgram });
  const signal = new AbortController().signal;
  return adapter.look({ env: {}, cwd: "/tmp", signal, readModels: () => false });
}

const ACCOUNT = { loggedIn: true, authMethod: "claude.ai" };

it.each([null, "free"])(
  "#7464: a Claude account for which it says %j is one with no paid plan named",
  async (plan) => {
    expect(await look({ ...ACCOUNT, subscriptionType: plan })).toMatchObject({
      signedIn: true,
      noPlanNamed: true,
    });
  },
);

it.each([
  ["a paid plan", { ...ACCOUNT, subscriptionType: "pro" }],
  ["a plan this build doesn't know", { ...ACCOUNT, subscriptionType: "studio" }],
  ["an empty word for its plan", { ...ACCOUNT, subscriptionType: "" }],
  ["a version that says nothing of plans", ACCOUNT],
  ["an API key", { loggedIn: true, authMethod: "api_key", subscriptionType: null }],
  [
    "another company's service",
    { loggedIn: true, authMethod: "third_party", subscriptionType: null },
  ],
  ["no way of signing in named", { loggedIn: true, subscriptionType: null }],
])("#7464: with %s, nothing is said of a missing plan", async (_, status) => {
  const seen = await look(status);
  expect(seen).toMatchObject({ found: true, signedIn: true });
  expect(seen).not.toHaveProperty("noPlanNamed");
});

it("#7464: signed out, nothing is said of a missing plan", async () => {
  const seen = await look({ loggedIn: false, authMethod: "claude.ai", subscriptionType: null });
  expect(seen).toMatchObject({ found: true, signedIn: false });
  expect(seen).not.toHaveProperty("noPlanNamed");
});

it.each([
  ["api_key_helper", true],
  ["claude.ai", undefined],
  ["api_key", undefined],
  ["oauth_token", undefined],
  ["third_party", undefined],
])("#9306: signed in by %s, whether its settings' apiKeyHelper does it", async (authMethod, by) => {
  const seen = await look({ loggedIn: true, authMethod });
  expect(seen).toMatchObject({ found: true, signedIn: true });
  expect((seen as { byKeyHelper?: true }).byKeyHelper).toBe(by);
});
