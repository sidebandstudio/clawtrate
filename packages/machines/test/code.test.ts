// The pairing code is in the one field of a connect's result, and nowhere else: not in another
// field, a state, an error or a shown command, after a whole connect, a failed one and another.
import { describe, expect, it } from "vitest";
import { connect } from "../src/connect.ts";
import { shownCommands } from "../src/shown.ts";
import type { Answer, ConnectResult } from "../src/transport.ts";
import { fakeTransport, type Table } from "./fake.ts";
import { CODE, LINUX, PAIR, PAIRED, PKG, RUNNING, STATUS } from "./fixtures.ts";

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
      try {
        const result = await connect(fakeTransport(loud(pair)), "box");
        if (result.state === "connected") {
          whole += 1;
          expect(result.code).toBe(CODE);
        }
        seen.push(allBut(result));
      } catch (error) {
        seen.push(String(error), JSON.stringify(error));
      }
    }
    expect(whole).toBe(2);
    for (const step of ["connected", "installing", "keep-running", "connect", "phone"] as const) {
      seen.push(...shownCommands(step, "box", { looked: LINUX, pkg: PKG }));
    }
    for (const text of seen) expect(text).not.toContain(CODE);
  });
});
