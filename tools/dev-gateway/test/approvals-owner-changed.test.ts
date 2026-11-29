// The exec policy check's `approvals get`, which OpenClaw answers with "Gateway state owner or
// requester changed; rerun against the current owner." while the gateway that owns the state
// settles after a restart, is asked again as a read the gateway didn't answer is. Any other
// refusal still fails at once (#1230).
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  execPolicyProblems,
  openInstance,
  retryOnTransport,
  SEED_RETRY_DELAYS_MS,
} from "../src/cli.ts";
import type { OpenclawRunner, RunResult } from "../src/env.ts";

const STATE = "/state/.openclaw-clawtrate-dev-e2e-0c4f9a21-setup";
/** What the gateway sends when its owner check fails, at the request's start or after its read. */
const GATEWAY_WORDS =
  "Error: Gateway state owner or requester changed; rerun against the current owner.";
/** The CLI's ending when the check failed after the gateway's read (e2e job 141200984940). */
const AFTER_READ =
  "The outcome may be partial; inspect openclaw approvals get --json and the target before retrying. No local fallback was attempted.";
/** Its ending when the check failed at the request's start, as the gateway accepted nothing. */
const AT_START =
  "No local mutation was attempted. Update the Gateway or fix authentication and retry. To run offline, stop the Gateway through its service owner, wait for ownership to release, then rerun this exact command.";

/**
 * The CLI's sentence around the gateway's words. OpenClaw 2026.10.6, 2026.11.10 and 2026.11.11
 * build it from the same template; the state folder and the port are the instance's.
 */
const sentence = (
  end: string,
  { state = STATE, port = "19500", method = "exec.approvals.get", words = GATEWAY_WORDS } = {},
) =>
  `Gateway owning ${state} on local port ${port} could not complete ${method} for default exec approvals: ${words}. ${end}`;

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const failure = (error: Record<string, unknown>) => json({ ok: false, error });
/** What `approvals get --json` prints: its one failure on stdout, the same words on stderr. */
const printed = (message: string): RunResult => ({
  status: 1,
  stdout: failure({ type: "cli_error", message }),
  stderr: `${message}\n`,
});
/** A failed command, as `must` throws it. */
const failed = ({ stdout, stderr }: { stdout: string; stderr: string }) =>
  new Error(
    `openclaw --profile clawtrate-dev-e2e-0c4f9a21-setup approvals get --json failed:\n${stdout}${stderr}`,
  );

const OWNER_CHANGED = sentence(AFTER_READ);
const REFUSAL = failure({
  type: "cli_error",
  message: "Exec approvals changed; reload and retry.",
});

/** The answer as each version prints it, at either check, for a named and the default instance. */
const ANSWERS: Array<[string, string]> = [
  ["after the gateway's read", OWNER_CHANGED],
  ["at the request's start", sentence(AT_START)],
  [
    "for the default instance, after the read",
    sentence(AFTER_READ, { state: "/state/.openclaw-dev", port: "19001" }),
  ],
  [
    "for the default instance, at the start",
    sentence(AT_START, { state: "/state/.openclaw-dev", port: "19001" }),
  ],
];

/** Output with the words where they aren't this answer, or aren't all of it. */
const NOT_THIS: Array<[string, { stdout: string; stderr: string }]> = [
  [
    "the same words for approvals set, a write",
    printed(sentence(AFTER_READ, { method: "exec.approvals.set" })),
  ],
  [
    "the gateway's words as gateway call prints them",
    {
      stdout: failure({
        type: "gateway_request_error",
        code: "UNAVAILABLE",
        message: GATEWAY_WORDS,
        details: { reason: "STATE_OWNER_CHANGED", mutationAccepted: false },
        retryable: false,
      }),
      stderr: "",
    },
  ],
  [
    "the whole sentence under another type",
    {
      stdout: failure({
        type: "gateway_request_error",
        code: "UNAVAILABLE",
        message: OWNER_CHANGED,
      }),
      stderr: "",
    },
  ],
  [
    "another refusal in the same sentence",
    printed(sentence(AT_START, { words: "Error: OpenClaw state ownership is no longer current" })),
  ],
  [
    "inside another error's detail",
    {
      stdout: failure({
        type: "cli_error",
        message: "Exec approvals changed; reload and retry.",
        details: { cause: { type: "cli_error", message: OWNER_CHANGED } },
      }),
      stderr: "",
    },
  ],
  ["inside a longer message, after other words", printed(`approvals get: ${OWNER_CHANGED}`)],
  [
    "inside a longer message, before other words",
    printed(`${OWNER_CHANGED}\nGateway target: ws://127.0.0.1:19500`),
  ],
  [
    "a state folder that isn't one absolute path",
    printed(sentence(AFTER_READ, { state: "state/.openclaw-dev" })),
  ],
  ["a port that isn't a number", printed(sentence(AFTER_READ, { port: "undefined" }))],
  [
    "the gateway's sentence cut short, as the issue quotes it",
    printed(`${OWNER_CHANGED.split("current owner")[0]}…`),
  ],
  [
    "in a warning, before a refusal",
    {
      stdout: `${JSON.stringify({ level: "warn", error: { type: "cli_error", message: OWNER_CHANGED } })}\n${REFUSAL}`,
      stderr: "",
    },
  ],
  [
    "beside a refusal",
    { stdout: `${printed(OWNER_CHANGED).stdout}${REFUSAL}`, stderr: `${OWNER_CHANGED}\n` },
  ],
  [
    "twice",
    {
      stdout: `${printed(OWNER_CHANGED).stdout}${printed(OWNER_CHANGED).stdout}`,
      stderr: `${OWNER_CHANGED}\n`,
    },
  ],
  [
    "output cut off before the last brace",
    {
      stdout: printed(OWNER_CHANGED).stdout.slice(
        0,
        printed(OWNER_CHANGED).stdout.lastIndexOf("}"),
      ),
      stderr: `${OWNER_CHANGED}\n`,
    },
  ],
  [
    "output cut off inside the words",
    {
      stdout: printed(OWNER_CHANGED).stdout.slice(
        0,
        printed(OWNER_CHANGED).stdout.indexOf("rerun against the") + 17,
      ),
      stderr: "",
    },
  ],
  ["the stderr line alone", { stdout: "", stderr: `${OWNER_CHANGED}\n` }],
];

/** `retryOnTransport` over scripted answers: an Error is thrown, anything else returned. */
async function retried(answers: Array<Error | string>, delays: readonly number[] = [5, 10, 20]) {
  let tries = 0;
  const waits: number[] = [];
  const lines: string[] = [];
  const outcome = await retryOnTransport(
    async () => {
      const next = answers[tries++]!;
      if (next instanceof Error) throw next;
      return next;
    },
    {
      what: "approvals get",
      delays,
      sleep: async (ms) => waits.push(ms),
      log: (line) => lines.push(line),
    },
  ).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  return { ...outcome, tries, waits, lines };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("which failures of approvals get are the gateway's state owner changing", () => {
  it.each(ANSWERS)("asked again: %s", async (_name, message) => {
    expect(await retried([failed(printed(message)), "read"])).toEqual({
      value: "read",
      tries: 2,
      waits: [5],
      lines: ["  the gateway's state owner changed under approvals get; asking again in 0.005 s"],
    });
  });

  it.each(NOT_THIS)("not %s: thrown at once", async (_name, output) => {
    const error = failed(output);
    expect(await retried([error, "read"])).toEqual({ error, tries: 1, waits: [], lines: [] });
  });

  it("shares the transport retry's waits: one bound for both, each try logged with its reason", async () => {
    const unreachable = failed({
      stdout: failure({
        type: "cli_error",
        message: `Gateway owning ${STATE} on local port 19500 could not complete exec.approvals.get for default exec approvals: Gateway not reachable at ws://127.0.0.1:19500 (ETIMEDOUT).`,
      }),
      stderr: "",
    });
    const owner = failed(printed(OWNER_CHANGED));
    // Past the three waits the answer is thrown, though the next try would pass.
    expect(await retried([unreachable, owner, owner, owner, "read"])).toEqual({
      error: owner,
      tries: 4,
      waits: [5, 10, 20],
      lines: [
        "  the gateway didn't answer approvals get; trying again in 0.005 s",
        "  the gateway's state owner changed under approvals get; asking again in 0.01 s",
        "  the gateway's state owner changed under approvals get; asking again in 0.02 s",
      ],
    });
  });
});

describe("the exec policy check after a start or a restart", () => {
  const PASS: RunResult = {
    status: 0,
    stdout: JSON.stringify({ effectivePolicy: { scopes: [] } }),
    stderr: "",
  };

  /** A stand-in command that gives each answer in turn, and a pass once they run out. */
  function standIn(answers: RunResult[]) {
    const calls: string[][] = [];
    const runner = {
      refusal: () => null,
      gatewayPort: () => 19_999,
      run: async (args: string[]) => {
        calls.push(args);
        return answers.shift() ?? PASS;
      },
    } as unknown as OpenclawRunner;
    return { calls, inst: openInstance("exec-check", { runner }) };
  }

  it("the answer once, then a pass: read again after the first wait", async () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    const { calls, inst } = standIn([printed(OWNER_CHANGED)]);
    const read = execPolicyProblems(inst).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(SEED_RETRY_DELAYS_MS[0]!);
    // The second read's answer is the one checked: no scopes at all is reported as a problem.
    expect(await read).toEqual(["the gateway reported no exec policy scopes"]);
    expect(calls).toEqual([
      ["approvals", "get", "--json"],
      ["approvals", "get", "--json"],
    ]);
    expect(lines).toEqual([
      "  the gateway's state owner changed under approvals get; asking again in 5 s",
    ]);
  });

  it("the answer always: after the same waits, the check fails with the last answer", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    // The last answer is told apart by its ending; past the waits, the stand-in passes.
    const answers = SEED_RETRY_DELAYS_MS.map(() => printed(sentence(AT_START)));
    const last = printed(sentence(AFTER_READ));
    answers.push(last);
    const { calls, inst } = standIn(answers);
    const read = execPolicyProblems(inst).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(SEED_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0));
    const error = await read;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      `openclaw --profile clawtrate-dev-exec-check approvals get --json failed:\n${last.stdout}${last.stderr}`,
    );
    expect(calls).toHaveLength(SEED_RETRY_DELAYS_MS.length + 1);
  });

  it("another refusal fails the check at once", async () => {
    const { calls, inst } = standIn([{ status: 1, stdout: REFUSAL, stderr: "" }]);
    await expect(execPolicyProblems(inst)).rejects.toThrow("Exec approvals changed");
    expect(calls).toHaveLength(1);
  });
});
