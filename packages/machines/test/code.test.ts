// The pairing code is in the one field of a connect's result, and nowhere else: not in another
// field, a state, an error or a command given to the transport, after a whole connect, a failed one
// and another.
import { describe, expect, it } from "vitest";
import { connect } from "../src/connect.ts";
import type { Answer, ConnectResult } from "../src/transport.ts";
import { fakeTransport, type Table } from "./fake.ts";
import { CODE, PAIR, PAIRED, RUNNING, STATUS } from "./fixtures.ts";

/** Everything of a result a person or a log could see, but its `code` field. */
const allBut = (result: ConnectResult) =>
  JSON.stringify(result, (key, value: unknown) => (key === "code" ? undefined : value));

/** A box that says the code wherever it can. */
const loud = (pair: Partial<Answer>): Table => ({
  run: {
    [STATUS]: { stdout: `${RUNNING}\n`, stderr: CODE },
    [PAIR]: { stderr: `the code is ${CODE}`, ...pair },
  },
  forward: "held",
});

describe("the pairing code", () => {
  it("is only in the code field of a whole connect, a failed one and a connect again", async () => {
    const seen: string[] = [];
    const attempts: Partial<Answer>[] = [
      { stdout: `${PAIRED}\n` },
      { stdout: `${JSON.stringify({ code: CODE, expiresAt: "later" })}\n` },
      { stdout: `${JSON.stringify({ code: CODE })}\n`, code: 1 },
      { stdout: `${PAIRED}\n`, cut: true, code: null },
      { stdout: `${PAIRED}\n` },
    ];
    let whole = 0;
    for (const pair of attempts) {
      const transport = fakeTransport(loud(pair));
      try {
        const result = await connect(transport, "box");
        if (result.state === "connected") {
          whole += 1;
          expect(result.code).toBe(CODE);
        }
        seen.push(allBut(result));
      } catch (error) {
        seen.push(String(error), JSON.stringify(error));
      }
      seen.push(...transport.calls.map((call) => JSON.stringify(call.args)));
    }
    expect(whole).toBe(2);
    for (const text of seen) expect(text).not.toContain(CODE);
  });
});
