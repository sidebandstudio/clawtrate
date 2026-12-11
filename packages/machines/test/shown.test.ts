import { describe, expect, it } from "vitest";
import { connect, phoneCode } from "../src/connect.ts";
import * as machines from "../src/index.ts";
import { install } from "../src/install.ts";
import { keepRunning } from "../src/keep.ts";
import { look, LOOK_COMMAND, WINDOWS_PROBE } from "../src/look.ts";
import { reach, TRUE_COMMAND } from "../src/reach.ts";
import { remove } from "../src/remove.ts";
import { SCRIPTS } from "../src/scripts.ts";
import { shownCommands } from "../src/shown.ts";
import { FORWARD_HOST, type StepId } from "../src/transport.ts";
import { fakeTransport, lines } from "./fake.ts";
import {
  CODE,
  EXPIRES,
  INSTALL_LINUX,
  LINUX,
  PAIR,
  PAIRED,
  PHONE_HOST,
  PHONE_PAIR,
  PKG,
  REMOVE,
  RUNNING,
  SERVICE,
  STATUS,
  TUNNEL_OFF,
  TUNNEL_ON,
  UNINSTALL,
} from "./fixtures.ts";

const STEPS = ["connected", "installing", "keep-running", "connect", "phone", "remove"] as const;
const SAFE =
  "ssh -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o VerifyHostKeyDNS=no -o NoHostAuthenticationForLocalhost=no";
const SSH = `${SAFE} studio`;
const FORWARD_LINE = `${SAFE} -N -o ExitOnForwardFailure=yes -L <socket>:${FORWARD_HOST}:<port> studio`;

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
      // `remove` goes on only when the engine is not running; `connect` only when it is.
      [STATUS]: { stdout: step === "remove" ? '{"running":false}\n' : `${RUNNING}\n` },
      [PAIR]: { stdout: `${PAIRED}\n` },
      [PHONE_PAIR]: {
        stdout: `${JSON.stringify({ code: CODE, host: PHONE_HOST, expiresAt: EXPIRES })}\n`,
      },
      [TUNNEL_OFF]: { code: 0 },
      [UNINSTALL]: { stdout: '{"installed":false}\n' },
      [REMOVE]: { stdout: lines({ result: "removed" }) },
    },
    forward: "held",
  });
  if (step === "connected") {
    await reach(transport, "studio");
    await look(transport, "studio");
  } else if (step === "installing") await install(transport, "studio", LINUX, PKG);
  else if (step === "keep-running") await keepRunning(transport, "studio", LINUX);
  else if (step === "remove") await remove(transport, "studio");
  else if (step === "phone") await phoneCode(transport, "studio");
  else await connect(transport, "studio");
  return transport.calls.filter((call) => call.method === "run").map((call) => call.args[1]);
}

describe("shownCommands", () => {
  it("shows, for each step, the very commands the package runs", async () => {
    for (const step of STEPS) {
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
    for (const step of STEPS) {
      expect(shownCommands(step, "studio; reboot", { looked: LINUX, pkg: PKG })).toEqual([]);
    }
  });

  it("shows every script, command and option list the package can run, under some step", () => {
    const shown = STEPS.flatMap((step) =>
      shownCommands(step, "studio", { looked: LINUX, pkg: PKG }),
    );
    const isShown = (text: string) => shown.some((line) => line.includes(text));
    // Found by name, so a command or option list added later is held to this too.
    const exported = Object.entries(machines);
    const commands = exported.filter(
      ([name, value]) => /_(?:SCRIPT|COMMAND|PROBE)$/.test(name) && typeof value === "string",
    );
    expect(commands.map(([name]) => name)).toContain("REMOVE_SCRIPT");
    for (const [name, text] of commands) expect(isShown(text as string), name).toBe(true);
    for (const script of SCRIPTS) expect(isShown(script), script.slice(0, 40)).toBe(true);
    expect(shown).toContain(`${SSH} ${TRUE_COMMAND}`);
    // The two lists that only keep ssh silent are the ones left out, as the contract says.
    const unshown = ["SSH_QUIET_OPTIONS", "SSH_RUN_OPTIONS"];
    const options = exported.filter(([name]) => /^SSH_[A-Z_]+_OPTIONS$/.test(name));
    expect(options.map(([name]) => name).sort()).toEqual([
      "SSH_FORWARD_OPTIONS",
      "SSH_QUIET_OPTIONS",
      "SSH_RUN_OPTIONS",
      "SSH_SAFE_OPTIONS",
    ]);
    for (const [name, list] of options) {
      if (unshown.includes(name)) continue;
      expect(isShown((list as readonly string[]).join(" ")), name).toBe(true);
    }
  });
});
