// A seed call whose CLI couldn't finish its connect to the gateway in time is the gateway not
// answering, handled as the other transport failures are; a request that timed out after the
// connect is not (#1233).
import { describe, expect, it } from "vitest";
import {
  createSeedSession,
  expectedFinalText,
  isTransportFailure,
  isTurnTransportFailure,
  neverReachedGateway,
  retryOnTransport,
  runSeedTurn,
  type AgentRunOutput,
  type HistoryMessage,
  type ListedSession,
  type SeedSession,
} from "../src/cli.ts";
import { SEED_BOTS } from "../src/seed-data.ts";

const SESSION: SeedSession = {
  key: "agent:pip:weekend-trip",
  agentId: "pip",
  label: "Two days in the mountains",
};
const TASK = SEED_BOTS.find((bot) => bot.id === "otto")!.tasks.find(
  (task) => task.slug === "disk-space",
)!;
const TURN = TASK.turns[0]!;

/** A command's output for a failure `error`, as OpenClaw prints it on stdout. */
const output = (error: Record<string, unknown>) =>
  JSON.stringify({ ok: false, error }, null, 2) + "\n";
const cliError = (message: string) => output({ type: "cli_error", message });

/**
 * The connect that timed out, as `gateway call … --json` and `agent … --json` print it in OpenClaw
 * 2026.10.6, 2026.11.10 and 2026.11.11 alike: the CLI's failure on stdout, then the gateway
 * client's log line on stderr (iOS run 46217289681, on 2026.10.6).
 */
const CONNECT_TIMED_OUT = cliError(
  "GatewayClientRequestTimeoutError: gateway request timeout for connect",
);
const CONNECT_LOG =
  "gateway connect failed: GatewayProtocolRequestError: GatewayClientRequestTimeoutError: gateway request timeout for connect\n";
const CONNECT = `${CONNECT_TIMED_OUT}${CONNECT_LOG}`;
/**
 * A request that timed out after the connect, as the CLI prints it, and with the error's name in
 * front, as the connect's has.
 */
const REQUEST_TIMED_OUT = [
  cliError("gateway request timeout for sessions.create"),
  cliError("GatewayClientRequestTimeoutError: gateway request timeout for sessions.create"),
];
const REFUSED = output({
  type: "gateway_request_error",
  code: "INVALID_REQUEST",
  message: "unknown agent",
  retryable: false,
});

/** A failed `gateway call sessions.create`, as `must` throws it, around what the CLI printed. */
const createFailed = (text: string, session: SeedSession = SESSION) =>
  new Error(
    `openclaw --profile clawtrate-dev-ios-1 gateway call sessions.create --params ${JSON.stringify(session)} --json --timeout 60000 failed:\n${text}`,
  );
/** A failed `agent` command, as `must` throws it. */
const turnFailed = (text: string) =>
  new Error(
    `openclaw --profile clawtrate-dev-ios-1 agent --agent otto --session-key agent:otto:disk-space --message ${TURN.prompt} --thinking low --json failed:\n${text}`,
  );

/** Output with the words where they aren't the CLI's failure, or aren't all of it. */
const NOT_THIS: Array<[string, Error]> = [
  ["a request that timed out after the connect", createFailed(REQUEST_TIMED_OUT[0]!)],
  ["that request with the error's name", createFailed(REQUEST_TIMED_OUT[1]!)],
  [
    "the words in a seeded message, before a refusal",
    createFailed(REFUSED, {
      ...SESSION,
      label: "GatewayClientRequestTimeoutError: gateway request timeout for connect",
    }),
  ],
  [
    "the words in a nested error's detail",
    createFailed(
      output({
        type: "gateway_request_error",
        code: "UNAVAILABLE",
        message: "connect failed",
        details: {
          cause: {
            type: "cli_error",
            message: "GatewayClientRequestTimeoutError: gateway request timeout for connect",
          },
        },
        retryable: false,
      }),
    ),
  ],
  [
    "the words inside a longer message",
    createFailed(
      cliError(
        "could not complete sessions.list: GatewayClientRequestTimeoutError: gateway request timeout for connect",
      ),
    ),
  ],
  [
    "another method named connect…",
    createFailed(
      cliError("GatewayClientRequestTimeoutError: gateway request timeout for connectors.list"),
    ),
  ],
  [
    "the words under another type",
    createFailed(
      output({
        type: "gateway_request_error",
        code: "UNAVAILABLE",
        message: "GatewayClientRequestTimeoutError: gateway request timeout for connect",
        retryable: false,
      }),
    ),
  ],
  [
    "the words in a warning, before a refusal",
    createFailed(
      `${JSON.stringify({ level: "warn", error: { type: "cli_error", message: "GatewayClientRequestTimeoutError: gateway request timeout for connect" } })}\n${REFUSED}`,
    ),
  ],
  ["the connect's failure beside a refusal", createFailed(`${CONNECT_TIMED_OUT}${REFUSED}`)],
  ["the connect's failure twice", createFailed(`${CONNECT_TIMED_OUT}${CONNECT_TIMED_OUT}`)],
  [
    "output cut off before the failure's last brace",
    createFailed(CONNECT_TIMED_OUT.slice(0, CONNECT_TIMED_OUT.lastIndexOf("}")) + CONNECT_LOG),
  ],
  [
    "output cut off inside the words",
    createFailed(CONNECT_TIMED_OUT.slice(0, CONNECT_TIMED_OUT.indexOf("for connect") + 8)),
  ],
  ["the client's log line alone", createFailed(CONNECT_LOG)],
];

describe("which failures are a connect the CLI didn't finish", () => {
  it("the CLI's one failure, as each version prints it, with its log line after or before", () => {
    expect(isTransportFailure(createFailed(CONNECT))).toBe(true);
    expect(isTransportFailure(createFailed(`${CONNECT_LOG}${CONNECT_TIMED_OUT}`))).toBe(true);
    // As the approval looks pass it, the thrown error as text.
    expect(isTransportFailure(String(createFailed(CONNECT)))).toBe(true);
  });

  it.each(NOT_THIS)("not %s", (_name, error) => {
    expect(isTransportFailure(error)).toBe(false);
  });

  it("a turn whose connect timed out didn't reach the gateway; one timed out after it is no transport failure", () => {
    expect(isTurnTransportFailure(turnFailed(CONNECT))).toBe(true);
    expect(neverReachedGateway(turnFailed(CONNECT))).toBe(true);
    for (const text of REQUEST_TIMED_OUT) {
      expect(isTurnTransportFailure(turnFailed(text))).toBe(false);
    }
  });
});

describe("a seed call whose connect timed out", () => {
  const TIMEOUT = createFailed(
    output({
      type: "gateway_transport_error",
      kind: "timeout",
      message: "gateway timeout after 60000ms",
      timeoutMs: 60000,
    }),
  );

  /** A `createSeedSession` with fakes: each call takes the next of its answers, an Error is thrown. */
  async function create(
    creates: Array<Error | "ok">,
    finds: Array<Error | ListedSession | undefined>,
  ) {
    const calls: string[] = [];
    const waits: number[] = [];
    const lines: string[] = [];
    const next = <T>(answers: Array<Error | T>, what: string): T => {
      calls.push(what);
      const answer = answers.shift()!;
      if (answer instanceof Error) throw answer;
      return answer;
    };
    const error = await createSeedSession({
      session: SESSION,
      create: async () => next(creates, "create"),
      find: async () => next(finds, "find"),
      delays: [5, 10, 20],
      sleep: async (ms) => waits.push(ms),
      log: (line) => lines.push(line),
    }).then(
      () => null,
      (error: unknown) => error,
    );
    return { error, calls, waits, lines };
  }

  it("sessions.create: read back, then sent again, as after a timeout", async () => {
    const connect = await create([createFailed(CONNECT), "ok"], [undefined]);
    expect(connect).toEqual({
      error: null,
      calls: ["create", "find", "create"],
      waits: [5],
      lines: [
        "  the gateway didn't answer sessions.create for agent:pip:weekend-trip; reading its tasks in 0.005 s",
      ],
    });
    expect(await create([TIMEOUT, "ok"], [undefined])).toEqual(connect);
  });

  it("the read-back: read again at the next wait, never sent meanwhile, as after a timeout", async () => {
    const connect = await create([TIMEOUT], [createFailed(CONNECT), { ...SESSION }]);
    expect(connect.error).toBe(null);
    expect(connect.calls).toEqual(["create", "find", "find"]);
    expect(connect.waits).toEqual([5, 10]);
    expect(await create([TIMEOUT], [TIMEOUT, { ...SESSION }])).toEqual(connect);
  });

  it("a request timed out after the connect still stops the seed at once, not read back", async () => {
    for (const text of REQUEST_TIMED_OUT) {
      const failure = createFailed(text);
      expect(await create([failure], [])).toEqual({
        error: failure,
        calls: ["create"],
        waits: [],
        lines: [],
      });
    }
  });

  it("a read tried again: after the wait, as after a timeout; a request timed out after the connect at once", async () => {
    const waits: number[] = [];
    const answers: Array<Error | string> = [createFailed(CONNECT), "read"];
    const read = await retryOnTransport(
      async () => {
        const next = answers.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
      { log: () => {}, sleep: async (ms) => waits.push(ms), delays: [5, 10] },
    );
    expect(read).toBe("read");
    expect(waits).toEqual([5]);

    let tries = 0;
    const late = createFailed(REQUEST_TIMED_OUT[0]!);
    await expect(
      retryOnTransport(
        async () => {
          tries += 1;
          throw late;
        },
        { log: () => {}, sleep: async () => {} },
      ),
    ).rejects.toBe(late);
    expect(tries).toBe(1);
  });
});

describe("a seeded turn whose connect timed out", () => {
  const ok: AgentRunOutput = {
    status: "ok",
    summary: "completed",
    result: { meta: { stopReason: "stop", finalAssistantVisibleText: expectedFinalText(TURN) } },
  };
  const finished: HistoryMessage[] = [
    { role: "user", content: TURN.prompt },
    {
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: expectedFinalText(TURN) }],
    },
  ];

  /** The turn run with scripted answers: each send and each history read takes the next one. */
  async function turn(
    sends: Array<AgentRunOutput | Error>,
    reads: Array<HistoryMessage[] | Error>,
  ) {
    let sent = 0;
    let read = 0;
    const outcome = await runSeedTurn({
      turn: TURN,
      index: 0,
      what: "agent:otto:disk-space",
      delays: [1, 2, 3],
      sleep: async () => {},
      log: () => {},
      send: async () => {
        const next = sends[sent++]!;
        if (next instanceof Error) throw next;
        return next;
      },
      history: async () => {
        const next = reads[read++]!;
        if (next instanceof Error) throw next;
        return next;
      },
    }).then(
      (problem) => ({ problem }),
      (error: unknown) => ({ error }),
    );
    return { ...outcome, sent, read };
  }

  it("its send: the task read first, and sent again only as its message isn't there", async () => {
    expect(await turn([turnFailed(CONNECT), ok], [[]])).toEqual({
      problem: null,
      sent: 2,
      read: 1,
    });
    expect(await turn([turnFailed(CONNECT)], [finished])).toEqual({
      problem: null,
      sent: 1,
      read: 1,
    });
  });

  it("its history read: read again at the next wait", async () => {
    const noAnswer = turnFailed(
      output({
        type: "gateway_transport_error",
        kind: "timeout",
        message: "gateway timeout after 60000ms",
      }),
    );
    expect(await turn([noAnswer], [createFailed(CONNECT), finished])).toEqual({
      problem: null,
      sent: 1,
      read: 2,
    });
  });

  it("a send timed out after the connect still stops the seed at once", async () => {
    for (const text of REQUEST_TIMED_OUT) {
      const failure = turnFailed(text);
      expect(await turn([failure], [])).toEqual({ error: failure, sent: 1, read: 0 });
    }
  });
});
