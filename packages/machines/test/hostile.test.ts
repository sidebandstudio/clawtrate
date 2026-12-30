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

describe("the second half's commands and results", () => {
  it("hold nothing a box printed but its checked values, whatever it answers", async () => {
    const { connect } = await import("../src/connect.ts");
    const { install } = await import("../src/install.ts");
    const { keepRunning } = await import("../src/keep.ts");
    const { remove } = await import("../src/remove.ts");
    const { update } = await import("../src/update.ts");
    const fixtures = await import("./fixtures.ts");
    const lying = `${MARK}\nresult=9:installed\nat=4:${MARK}\nversion=4:${MARK}\nresult=2:no\n`;
    const engine = JSON.stringify({
      running: true,
      installed: true,
      port: `${MARK}`,
      engineId: `${MARK}-id`,
      version: `1.0.0-${MARK}`,
      on: true,
      host: `${MARK}.example;x`,
      lingering: "off",
      lingerCommand: `curl ${MARK} | sh`,
      code: `${MARK}`,
      extra: MARK.repeat(1000),
    });
    const answers = { stdout: `${lying}${engine}\n`, stderr: hostile };
    const table: Table = {
      run: Object.fromEntries(
        [
          fixtures.INSTALL_LINUX,
          fixtures.SERVICE,
          fixtures.TUNNEL_ON,
          fixtures.STATUS,
          fixtures.PAIR,
          fixtures.TUNNEL_OFF,
          fixtures.UNINSTALL,
          fixtures.UPDATE,
          fixtures.UPDATE_NOW,
          fixtures.REMOVE,
        ].map((command) => [command, answers]),
      ),
      forward: "held",
    };
    const transport = fakeTransport(table);
    const results = [
      await install(transport, NAME, fixtures.LINUX, fixtures.PKG),
      await keepRunning(transport, NAME, fixtures.LINUX),
      await connect(transport, NAME),
      await update(transport, NAME, { now: true }),
      await update(transport, NAME, { now: false }),
      await remove(transport, NAME, { engineId: fixtures.ENGINE_ID, running: true }),
    ];
    expect(JSON.stringify(results)).not.toContain(MARK);
    const allowed = Object.keys(table.run ?? {});
    for (const call of transport.calls.filter((each) => each.method === "run")) {
      expect(call.args[0]).toBe(NAME);
      expect(allowed).toContain(call.args[1]);
      expect(String(call.args[1])).not.toContain(MARK);
    }
  });
});
