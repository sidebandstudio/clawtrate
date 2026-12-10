import { describe, expect, it } from "vitest";
import { connect } from "../src/connect.ts";
import { install } from "../src/install.ts";
import { keepRunning } from "../src/keep.ts";
import { look, LOOK_COMMAND, WINDOWS_PROBE } from "../src/look.ts";
import { reach, TRUE_COMMAND } from "../src/reach.ts";
import { shownCommands } from "../src/shown.ts";
import { FORWARD_HOST, type StepId } from "../src/transport.ts";
import { fakeTransport, lines } from "./fake.ts";
import {
  INSTALL_LINUX,
  LINUX,
  PAIR,
  PAIRED,
  PKG,
  RUNNING,
  SERVICE,
  STATUS,
  TUNNEL_ON,
} from "./fixtures.ts";

const SAFE = "ssh -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o VerifyHostKeyDNS=no";
const SSH = `${SAFE} studio`;
const FORWARD_LINE = `${SAFE} -N -L <socket>:${FORWARD_HOST}:<port> studio`;

/** What each step ran, through a made-up transport. */
async function ran(step: StepId): Promise<unknown[]> {
  const transport = fakeTransport({
    resolve: { stdout: "user sam\nhostname box\nport 22\n" },
    known: { code: 0 },
    run: {
      [TRUE_COMMAND]: { code: 0 },
      [LOOK_COMMAND]: { code: 1 },
      [WINDOWS_PROBE]: { code: 1 },
      [INSTALL_LINUX]: { stdout: lines({ result: "installed" }) },
      [SERVICE]: { stdout: '{"installed":true,"running":true,"unit":"/x"}\n' },
      [TUNNEL_ON]: { stdout: '{"on":false}\n' },
      [STATUS]: { stdout: `${RUNNING}\n` },
      [PAIR]: { stdout: `${PAIRED}\n` },
    },
    forward: "held",
  });
  if (step === "connected") {
    await reach(transport, "studio");
    await look(transport, "studio");
  } else if (step === "installing") await install(transport, "studio", LINUX, PKG);
  else if (step === "keep-running") await keepRunning(transport, "studio", LINUX);
  else await connect(transport, "studio");
  return transport.calls.filter((call) => call.method === "run").map((call) => call.args[1]);
}

describe("shownCommands", () => {
  it("shows, for each step, the very commands the package runs", async () => {
    for (const step of ["connected", "installing", "keep-running", "connect"] as const) {
      const commands = await ran(step);
      expect(commands.length, step).toBeGreaterThan(0);
      const expected = commands.map((command) => `${SSH} ${String(command)}`);
      // The forward runs no command: it is shown between `status` and the pairing, as typed.
      if (step === "connect") expected.splice(1, 0, FORWARD_LINE);
      expect(shownCommands(step, "studio", { looked: LINUX, pkg: PKG }), step).toEqual(expected);
    }
  });

  it("shows the install's arguments, and nothing without a look and a package that pass", () => {
    const [line] = shownCommands("installing", "studio", { looked: LINUX, pkg: PKG });
    expect(line).toContain("'https://downloads.example/v1.4.0/engine-linux-x64.tar.gz' '1000'");
    expect(shownCommands("installing", "studio")).toEqual([]);
    expect(shownCommands("installing", "studio", { looked: LINUX, pkg: null })).toEqual([]);
  });

  it("shows nothing for a name that is not one", () => {
    for (const step of ["connected", "installing", "keep-running", "connect"] as const) {
      expect(shownCommands(step, "studio; reboot", { looked: LINUX, pkg: PKG })).toEqual([]);
    }
  });
});
