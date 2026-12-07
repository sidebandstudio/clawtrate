// A seeded turn the gateway answers with "worker task timed out | timeout" stops the seed, as
// before, never sent again, with a message that says what happened and what to do (#1119).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isTurnWorkerTimeout,
  openInstance,
  seedConversations,
  TURN_WORKER_TIMED_OUT,
} from "../src/cli.ts";
import type { OpenclawRunner, RunResult } from "../src/env.ts";
import { SEED_BOTS } from "../src/seed-data.ts";

// The gateway's own bot and its main conversation, the turn that met the failure.
const BOT = SEED_BOTS.find((bot) => bot.id === "main")!;
const TURN = BOT.tasks[0]!.turns[0]!;
const KEY = "agent:main:main";

/** The command's output for a failure `error`, as OpenClaw prints it. */
const output = (error: Record<string, unknown>) =>
  JSON.stringify({ ok: false, error }, null, 2) + "\n";
const cliError = (message: string) => output({ type: "cli_error", message });
const CLI_FOOTER =
  "[openclaw] The CLI command failed.\n[openclaw] For help, run `openclaw --profile clawtrate-dev-ios-1 doctor`.\n";

/** The failure in the iOS workflow's run 46166625298, as the command printed it. */
const TIMED_OUT = cliError(TURN_WORKER_TIMED_OUT) + CLI_FOOTER;
/** OpenClaw's other worker timeout, for a task left waiting on a host callback. */
const OTHER_CLI_ERROR =
  cliError("worker task timed out waiting for host callback sqlite | timeout") + CLI_FOOTER;
/** The same words under another type. */
const OTHER_TYPE = output({
  type: "gateway_request_error",
  code: "UNAVAILABLE",
  message: TURN_WORKER_TIMED_OUT,
});
/** JSON before the failure that carries the words but isn't a failure. */
const WARNING = JSON.stringify({
  level: "warn",
  error: { type: "cli_error", message: TURN_WORKER_TIMED_OUT },
});
const BESIDE_WARNING = `${WARNING}\n${OTHER_CLI_ERROR}`;
/** The failure beside a failure of another type: two failure objects, so ambiguous. */
const BESIDE_REFUSAL = `${TIMED_OUT}${output({
  type: "gateway_request_error",
  code: "INVALID_REQUEST",
  message: "unknown agent",
})}`;
const TWICE = `${TIMED_OUT}${TIMED_OUT}`;

/** A failed `agent` command, as `must` throws it, around its output. */
const failed = (text: string) =>
  new Error(
    `openclaw --profile clawtrate-dev-ios-1 agent --agent main --session-key ${KEY} --message ${TURN.prompt} --thinking low --json failed:\n${text}`,
  );

const NOT_THIS: Array<[string, string]> = [
  ["another cli_error message", OTHER_CLI_ERROR],
  ["the words under another type", OTHER_TYPE],
  ["two failure objects", BESIDE_REFUSAL],
  ["the same failure twice", TWICE],
  ["the words in a warning beside another failure", BESIDE_WARNING],
];

describe("which turn failures are the gateway's worker timeout", () => {
  it("the command's one failure, of any type, a cli_error with exactly those words", () => {
    expect(isTurnWorkerTimeout(failed(TIMED_OUT))).toBe(true);
    expect(isTurnWorkerTimeout(failed(`${WARNING}\n${TIMED_OUT}`))).toBe(true);
    for (const [, text] of NOT_THIS) expect(isTurnWorkerTimeout(failed(text))).toBe(false);
  });
});

describe("a seeded turn the gateway answers with its worker timeout", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A seed of the main bot whose `agent` command prints `text` and fails, every time. */
  async function seed(text: string) {
    const root = mkdtempSync(join(tmpdir(), "clawtrate-seed-worker-"));
    dirs.push(root);
    const commands: string[] = [];
    const runner = {
      refusal: () => null,
      gatewayPort: () => 19_999,
      run: async (args: string[]): Promise<RunResult> => {
        commands.push(args[0] === "gateway" ? args[2]! : args[0]!);
        return { status: 1, stdout: text, stderr: "" };
      },
    };
    const inst = openInstance("seed-worker", {
      home: join(root, "home"),
      runRoot: join(root, "run"),
      runner: runner as unknown as OpenclawRunner,
      listening: async () => true,
    });
    const waits: number[] = [];
    const error = await seedConversations(inst, BOT, new Set(), {
      sleep: async (ms: number) => void waits.push(ms),
      log: () => {},
      now: () => 0,
    }).then(
      () => null,
      (error: unknown) => error as Error,
    );
    return { error, commands, waits };
  }

  it("stops at once with what happened and what to do, then the gateway's answer", async () => {
    const { error, commands, waits } = await seed(TIMED_OUT);
    expect(error?.message).toBe(
      "the gateway's worker timed out on turn 1 of agent:main:main: OpenClaw's own 60 s limit for a worker task, which a slow machine can reach. The turn's message may or may not have been staged, so the seed doesn't send it again. Reset this instance (`pnpm dev-gateway reset --instance seed-worker`) and seed it again; in CI, rerun the job (#1119).\n" +
        `openclaw --profile clawtrate-dev-seed-worker agent --agent main --session-key ${KEY} --message ${TURN.prompt} --thinking low --json failed:\n${TIMED_OUT}`,
    );
    // Sent once, no history read, no wait.
    expect(commands).toEqual(["agent"]);
    expect(waits).toEqual([]);
  });

  it.each(NOT_THIS)("stops as before, without that message, on %s", async (_name, text) => {
    const { error, commands, waits } = await seed(text);
    expect(error?.message).toMatch(/^openclaw --profile clawtrate-dev-seed-worker agent /);
    expect(error?.message).not.toContain("worker timed out on");
    expect(error?.message).toContain(text);
    expect(commands).toEqual(["agent"]);
    expect(waits).toEqual([]);
  });
});
