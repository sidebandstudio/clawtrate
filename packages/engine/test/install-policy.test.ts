// Who runs an agent's install line decides what the engine offers and does: a kind whose line the
// person runs is never offered an install here, and an install asked for it starts nothing.
import { realpathSync } from "node:fs";
import type { AgentAdapter, ProgramLaunch } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type * as Installers from "../src/agents/installers.ts";
import { createAgentWork } from "../src/agents/setup.ts";
import { subscriptionDeciders } from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

// Codex as if its line were the person's, as OpenCode's is.
vi.mock("../src/agents/installers.ts", async (actual) => ({
  ...(await actual<typeof Installers>()),
  installedBy: () => "person",
}));

describe("a kind whose install line the person runs", () => {
  it("is offered no install, and an install asked for it starts and fetches nothing", async () => {
    const cwd = tempDir("engine-home-");
    const record = testRecord(recordPath(), {
      deciders: subscriptionDeciders({ engineHome: cwd }),
    });
    const launches: ProgramLaunch[] = [];
    const fetched: URL[] = [];
    const codex: AgentAdapter = {
      kind: "codex",
      capabilities: () => ({
        canSteer: false,
        canResumeAfterRestart: true,
        permissionModes: [],
        hasSpeedOption: false,
      }),
      openSession: () => Promise.reject(new Error("no session here")),
      look: async () => ({ found: false }),
    };
    const work = createAgentWork({
      record,
      agents: new Map([["codex", codex]]),
      env: { PATH: tempDir("agents-path-") },
      cwd,
      clock: manualClock(),
      setUp: {
        start: (launch) => {
          launches.push(launch);
          return { exited: new Promise(() => {}), end: async () => {} };
        },
        platform: "darwin",
        home: realpathSync(tempDir("person-")),
        fetch: (url) => (fetched.push(url), Promise.reject(new Error("nothing is fetched"))),
        canRun: () => true,
      },
    });
    onTestFinished(() => work.close());
    await work.lookAll();
    expect(work.list()).toMatchObject([{ agent: "codex", state: "not-found", canInstall: false }]);
    const asked = await work.callers["agent.install"]!(
      { agent: "codex" },
      new AbortController().signal,
    );
    expect(asked).toEqual({ value: { result: "failed", reason: "not-supported" } });
    expect(launches).toEqual([]);
    expect(fetched).toEqual([]);
  });
});
