// No command the package asks for ever holds the name, or anything a box printed.
import { describe, expect, it } from "vitest";
import { look, LOOK_COMMAND, WINDOWS_PROBE } from "../src/look.ts";
import { reach, TRUE_COMMAND } from "../src/reach.ts";
import { fakeTransport, lines, type Table } from "./fake.ts";

const NAME = "sam@named-box-7";
const MARK = "MARK";
const hostile = `${MARK}'; reboot; $(${MARK}) \`${MARK}\` "${MARK}"\n${MARK}=1:x\nhome=9:/${MARK}/x;\n`;

const tables: Table[] = [
  {
    resolve: {
      stdout: `user sam\nhostname ${MARK}-host\nport 2222\nhostkeyalias ${MARK}\n${hostile}`,
    },
    known: { code: 0, stdout: hostile, stderr: hostile },
    run: {
      [TRUE_COMMAND]: { code: 0, stdout: hostile, stderr: hostile },
      [LOOK_COMMAND]: {
        code: 1,
        stdout: hostile,
        stderr: hostile,
      },
      [WINDOWS_PROBE]: { code: 0, stdout: hostile, stderr: hostile },
    },
  },
  {
    resolve: { stdout: "user sam\nhostname box\nport 22\n" },
    known: { code: 0 },
    run: {
      [TRUE_COMMAND]: { code: 255, stderr: `${hostile}Permission denied` },
      [LOOK_COMMAND]: {
        stdout:
          lines({
            system: "Linux",
            machine: "x86_64",
            bits: "64",
            uid: "7",
            user: "sam",
            home: `/${MARK}`,
            glibc: "glibc 2.39",
            engine: "yes",
            "engine-version": `{"version":"1.0.0-${MARK}"}`,
          }) + hostile,
      },
    },
  },
];

describe("commands", () => {
  it("are only the package's fixed texts, whatever the box answers", async () => {
    const results: unknown[] = [];
    for (const table of tables) {
      const transport = fakeTransport(table);
      await reach(transport, NAME);
      await look(transport, NAME);
      const runs = transport.calls.filter((call) => call.method === "run");
      expect(runs.length).toBeGreaterThan(0);
      for (const { args } of runs) {
        expect(args[0]).toBe(NAME);
        expect([TRUE_COMMAND, LOOK_COMMAND, WINDOWS_PROBE]).toContain(args[1]);
        expect(args[1]).not.toContain(MARK);
        expect(args[1]).not.toContain("named-box");
      }
      results.push(runs.map(({ args }) => args[1]));
    }
    // The first box had no sh, so the second probe ran; the second refused the sign-in.
    expect(results).toEqual([
      [TRUE_COMMAND, LOOK_COMMAND, WINDOWS_PROBE],
      [TRUE_COMMAND, LOOK_COMMAND],
    ]);
  });
});
