// Removing a box while Tailscale may still hold the engine's address (#5139). The box is a home of
// the test's own: a real engine runs there with a stand-in for Tailscale's command line, the
// package's scripts run in it with `sh`, and its program is a scratch folder whose
// `clawtrate-engine` runs the engine as one built file, as on a real box. Only `service uninstall`
// is played: it would reach this computer's own service manager, so here it ends the engine as the
// service's stop does. Nothing here runs `ssh` or reaches this computer's own Tailscale.
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  startEngine,
  TUNNEL_COMMAND_MS,
  TUNNEL_PORTS,
  TUNNEL_RECORD as ENGINE_TUNNEL_RECORD,
  type TunnelRun,
  type TunnelStarter,
} from "@clawtrate/engine";
import { askControlWithin } from "@clawtrate/engine/control";
import { buildEngine } from "../../engine/scripts/build.ts";
import { removeCommand } from "../../engine/src/tunnel/tailscale.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { remove, tailscaleOffCommandFor, tailscaleOffCommands } from "../src/remove.ts";
import { TUNNEL_RECORD, TUNNEL_RECORD_LIMIT } from "../src/scripts.ts";
import type { Answer, Transport } from "../src/transport.ts";
import { answer, fakeTransport } from "./fake.ts";
import { ENGINE_ID, REMOVE, STATUS, TUNNEL_OFF, UNINSTALL } from "./fixtures.ts";

const NAME = "box.tailnet.example";
const SECRET = "owner-secret-5139-made-up-box-3e7a";
const OFF_443 = "tailscale serve --https=443 --set-path=/ off";

let builtEngine = "";
// Built from this checkout on every run. One test starts the program up to seven times, and started
// from its source it loads all of the engine's files each time, which takes about three times as long.
beforeAll(async () => {
  builtEngine = await buildEngine(tempDir("rm5139-built-"), undefined);
}, 120_000);

/** Tailscale's command line, as the engine's starter runs it: what it serves, in this process. */
function tailscaleStandIn() {
  const tcp: Record<string, unknown> = {};
  const web: Record<string, { Handlers: Record<string, { Proxy: string }> }> = {};
  const state = {
    backend: "Running",
    /** An add that never answers, as one Tailscale is slow to finish. */
    holdAdd: false,
    calls: [] as string[][],
  };
  const printed = (stdout: string, code = 0): TunnelRun => ({ found: true, code, stdout });
  const serve = (port: number, target: string) => {
    tcp[String(port)] = { HTTPS: true };
    web[`${NAME}:${port}`] = { Handlers: { "/": { Proxy: target } } };
  };
  const starter: TunnelStarter = {
    platform: "linux",
    run(args) {
      state.calls.push([...args]);
      const key = args.join(" ");
      if (key === "version") return Promise.resolve(printed("1.80.3\n"));
      if (key === "status --json") {
        const self = { DNSName: `${NAME}.`, CapMap: { https: null } };
        return Promise.resolve(
          printed(JSON.stringify({ BackendState: state.backend, Self: self })),
        );
      }
      if (key === "serve status --json")
        return Promise.resolve(printed(JSON.stringify({ TCP: tcp, Web: web })));
      const port = Number(args.find((arg) => arg.startsWith("--https="))?.slice(8));
      if (args[1] === "--bg") {
        if (state.holdAdd) return new Promise<TunnelRun>(() => {});
        serve(port, args.at(-1)!);
        return Promise.resolve(printed(""));
      }
      if (args.at(-1) === "off") {
        delete tcp[String(port)];
        delete web[`${NAME}:${port}`];
        return Promise.resolve(printed(""));
      }
      return Promise.resolve(printed("", 1));
    },
  };
  /** The commands that change what is served. */
  const changes = () => state.calls.filter((args) => args[0] === "serve" && args[1] !== "status");
  /** What serves at `port`, as `tailscale serve status` would show it. */
  const at = (port: number) => web[`${NAME}:${port}`]?.Handlers["/"]?.Proxy;
  return { state, starter, serve, changes, at };
}

/** A clock the test moves: the engine's commands and waits end only when it says. */
function manualClock() {
  let time = Date.now();
  const timers = new Set<{ at: number; fn: () => void }>();
  return {
    now: () => time,
    after(ms: number, fn: () => void) {
      const timer = { at: time + ms, fn };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    advance(ms: number) {
      time += ms;
      for (const timer of [...timers]) {
        if (timer.at > time) continue;
        timers.delete(timer);
        timer.fn();
      }
    },
  };
}

/** What `sh` gives back for `command` in `home`, as the transport's answer. */
function runIn(home: string, command: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", ["-c", command], {
      env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk: Buffer) => (stderr += String(chunk)));
    child.on("error", reject);
    child.on("close", (code) =>
      resolve(answer({ code: code ?? null, stdout, stderr, timedOut: false, cut: false })),
    );
  });
}

type Played = Partial<Answer> | ((real: () => Promise<Answer>) => Promise<Answer> | Answer);

/**
 * A box in a home of the test's own: its engine, its program, and a transport that runs each
 * command there, but for those `played` answers. `service uninstall` ends the engine.
 */
async function box(options: { engine?: boolean } = {}) {
  // Short, for the control socket's path.
  const home = mkdtempSync(join(tmpdir().length > 40 ? "/tmp" : tmpdir(), "rm5139-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const engineHome = join(home, ".clawtrate-engine");
  const tailscale = tailscaleStandIn();
  const clock = manualClock();
  const start = () =>
    startEngine({
      home: engineHome,
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      clock,
      control: { platform: process.platform },
      tunnel: tailscale.starter,
    });
  let engine: Awaited<ReturnType<typeof start>> | null = await start();
  const engineId = engine.engineId;
  onTestFinished(async () => {
    await engine?.close();
  });
  const bin = join(engineHome, "program", "current", "bin");
  mkdirSync(bin, { recursive: true });
  const lib = join(engineHome, "program", "current", "lib");
  mkdirSync(lib);
  symlinkSync(process.execPath, join(lib, "node"));
  const program = join(bin, "clawtrate-engine");
  writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${builtEngine}' "$@"\n`);
  chmodSync(program, 0o755);
  const played = new Map<string, Played>();
  const ran: string[] = [];
  const stopEngine = async () => {
    await engine?.close();
    engine = null;
  };
  if (options.engine === false) await stopEngine();
  played.set(UNINSTALL, async () => {
    await stopEngine();
    return answer({ stdout: `${JSON.stringify({ installed: false })}\n` });
  });
  const transport: Transport = {
    ...fakeTransport({}),
    async run(_name, command) {
      const step = command.replace(engineId, ENGINE_ID);
      ran.push(step);
      const real = () => runIn(home, command);
      const play = played.get(step);
      if (play === undefined) return real();
      return typeof play === "function" ? play(real) : answer(play);
    },
  };
  const control = (request: "tunnel-on" | "tunnel-off") =>
    askControlWithin(engineHome, { request }, process.platform, 120_000);
  return {
    home,
    engineHome,
    engineId,
    tailscale,
    clock,
    played,
    ran,
    transport,
    remove: () => remove(transport, "box", { engineId, running: true }),
    control,
    stopEngine,
    port: () => engine!.port,
    programThere: () => existsSync(join(engineHome, "program")),
  };
}

type Box = Awaited<ReturnType<typeof box>>;

/** The engine adds its entry, and Tailscale is too slow: the add is cut and may still finish. */
async function lateAdd(on: Box) {
  on.tailscale.state.holdAdd = true;
  const asked = on.control("tunnel-on");
  await vi.waitFor(() => expect(on.tailscale.changes()).toHaveLength(1));
  on.clock.advance(TUNNEL_COMMAND_MS);
  expect(await asked).toMatchObject({ result: "failed" });
  // Nothing serves the engine yet.
  expect(on.tailscale.at(443)).toBeUndefined();
  return `http://127.0.0.1:${on.port()}`;
}

describe("the record left by service uninstall", () => {
  // Save the database and its last committed transaction separately, as after a crash.
  // The main file alone always gives the wrong answer.
  function leaveWal(on: Box, same: boolean) {
    const file = join(on.engineHome, "record.sqlite");
    const db = new DatabaseSync(file);
    const set = db.prepare("UPDATE meta SET value = ? WHERE key = 'engine_id'");
    set.run(same ? ENGINE_ID : on.engineId);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const main = readFileSync(file);
    set.run(same ? on.engineId : ENGINE_ID);
    const wal = readFileSync(file + "-wal");
    db.close();
    expect(wal.length).toBeGreaterThan(0);
    writeFileSync(file, main);
    writeFileSync(file + "-wal", wal);
  }

  it.each(["same", "other", "missing", "clean"] as const)(
    "#7862: the last check after service uninstall uses the committed id (%s)",
    async (record) => {
      const on = await box();
      on.played.set(UNINSTALL, async () => {
        await on.stopEngine();
        if (record === "missing") rmSync(join(on.engineHome, "record.sqlite"));
        if (record === "same" || record === "other") leaveWal(on, record === "same");
        return answer({ stdout: '{"installed":false}\n' });
      });
      const removed = record === "same" || record === "clean";
      expect(await on.remove()).toMatchObject(
        removed ? { state: "removed" } : { state: "remove-failed", at: "program" },
      );
      expect(on.programThere()).toBe(!removed);
      expect(on.ran).toEqual([TUNNEL_OFF, UNINSTALL, STATUS, REMOVE]);
    },
  );
});

describe("removing a box whose engine added an address on Tailscale", () => {
  it("#5139: an add Tailscale finishes after tunnel off is said, with the command that removes it", async () => {
    const on = await box();
    const target = await lateAdd(on);
    on.played.set(UNINSTALL, async () => {
      await on.stopEngine();
      // Tailscale finishes the add once nothing is left to see it.
      on.tailscale.serve(443, target);
      return answer({ stdout: `${JSON.stringify({ installed: false })}\n` });
    });
    const result = await on.remove();
    expect(result).toMatchObject({ state: "removed", tailscaleOffCommands: [OFF_443] });
    expect(on.programThere()).toBe(false);
    // The address is there, leading to a port where nothing runs.
    expect(on.tailscale.at(443)).toBe(target);
    expect(on.ran).toEqual([TUNNEL_OFF, UNINSTALL, STATUS, REMOVE]);
  });

  it("#5139: an entry tunnel off can't remove while Tailscale isn't running is said", async () => {
    const on = await box();
    const target = await addedNow(on);
    on.tailscale.state.backend = "Stopped";
    const result = await on.remove();
    expect(result).toMatchObject({ state: "removed", tailscaleOffCommands: [OFF_443] });
    expect(on.programThere()).toBe(false);
    expect(on.tailscale.at(443)).toBe(target);
    expect(on.tailscale.changes()).toHaveLength(1);
  });

  it.each([
    ["times out", { code: null, timedOut: true }],
    ["is cut", { code: null, cut: true }],
  ] as const)("#7862: removal stops if the first checked SSH call %s", async (_how, played) => {
    const on = await box();
    on.played.set(TUNNEL_OFF, played);
    expect(await on.remove()).toEqual({ state: "remove-failed", at: "no-answer" });
    expect(on.ran).toEqual([TUNNEL_OFF]);
    expect(on.programThere()).toBe(true);
  });

  it.each([
    ["can't be read", { code: 0, stdout: "\u0000\u0007 garbled" }],
    ["fails", { code: 1, stderr: "failed" }],
  ] as const)("#5139: an entry is said when tunnel off %s", async (_how, played) => {
    const on = await box();
    await addedNow(on);
    on.played.set(TUNNEL_OFF, played);
    const result = await on.remove();
    expect(result).toMatchObject({ state: "removed", tailscaleOffCommands: [OFF_443] });
    expect(on.programThere()).toBe(false);
    expect(on.ran).toEqual([TUNNEL_OFF, UNINSTALL, STATUS, REMOVE]);
  });

  it("#5139: an entry is said when no engine runs there to take it off", async () => {
    const on = await box();
    const target = await addedNow(on);
    await on.stopEngine();
    const result = await on.remove();
    expect(result).toMatchObject({ state: "removed", tailscaleOffCommands: [OFF_443] });
    expect(on.programThere()).toBe(false);
    expect(on.tailscale.at(443)).toBe(target);
  });

  it("#5139: a removal cut off after the engine stopped says the late add when it is run again", async () => {
    const on = await box();
    const target = await lateAdd(on);
    on.played.set(REMOVE, { code: null, cut: true });
    expect(await on.remove()).toEqual({ state: "remove-failed", at: "no-answer" });
    on.tailscale.serve(443, target);
    on.played.delete(REMOVE);
    const again = await on.remove();
    expect(again).toMatchObject({ state: "removed", tailscaleOffCommands: [OFF_443] });
    expect(on.programThere()).toBe(false);
    // Without the program there is no way to confirm the installation on another call.
    expect(await on.remove()).toEqual({ state: "installation-unverified" });
  });

  it("#5139: an entry tunnel off removed is not said, and nothing else is changed", async () => {
    const on = await box();
    await addedNow(on);
    const result = await on.remove();
    expect(result).toMatchObject({ state: "removed" });
    expect(result).not.toHaveProperty("tailscaleOffCommands");
    expect(on.tailscale.at(443)).toBeUndefined();
    expect(on.programThere()).toBe(false);
  });

  it("#5139: an entry that isn't Clawtrate's is left as it is and not said", async () => {
    const on = await box();
    const theirs = `http://127.0.0.1:${on.port()}`;
    // Another program serves the engine's port at 443; the engine added nothing.
    on.tailscale.serve(443, theirs);
    on.tailscale.serve(8443, "http://127.0.0.1:8080");
    const result = await on.remove();
    expect(result).toMatchObject({ state: "removed" });
    expect(result).not.toHaveProperty("tailscaleOffCommands");
    expect(on.tailscale.changes()).toEqual([]);
    expect(on.tailscale.at(443)).toBe(theirs);
    expect(on.tailscale.at(8443)).toBe("http://127.0.0.1:8080");
  });

  it("#5139: a record from an engine that marks a Turn off it still waits on is said", async () => {
    const on = await box({ engine: false });
    // As an engine that keeps a Turn off pending leaves it: an add not seen yet, marked off.
    record(on, [
      {
        httpsPort: 8443,
        target: "http://127.0.0.1:4790",
        confirmed: false,
        writtenAt: 1,
        off: true,
      },
      { httpsPort: 443, target: "http://127.0.0.1:4791", confirmed: true, writtenAt: 1 },
    ]);
    const result = await on.remove();
    expect(result).toMatchObject({
      state: "removed",
      tailscaleOffCommands: ["tailscale serve --https=8443 --set-path=/ off", OFF_443],
    });
    expect(on.programThere()).toBe(false);
  });

  it("#5139: an engine from before the tunnel, with no tunnel off and no record, is removed", async () => {
    const on = await box({ engine: false });
    on.played.set(TUNNEL_OFF, { code: 2, stderr: "Unknown command: tunnel" });
    const result = await on.remove();
    expect(result).toMatchObject({ state: "removed" });
    expect(result).not.toHaveProperty("tailscaleOffCommands");
    expect(on.programThere()).toBe(false);
  });
});

/** The engine's entry, added and seen at once. */
async function addedNow(on: Box) {
  expect(await on.control("tunnel-on")).toMatchObject({ result: "on" });
  const target = `http://127.0.0.1:${on.port()}`;
  expect(on.tailscale.at(443)).toBe(target);
  return target;
}

/** The engine's record of Tailscale, written as an engine left it. */
function record(on: Box, added: readonly Record<string, unknown>[]) {
  mkdirSync(on.engineHome, { recursive: true });
  writeFileSync(join(on.engineHome, ENGINE_TUNNEL_RECORD), `${JSON.stringify({ added })}\n`);
}

describe("the commands read from the engine's record", () => {
  const entry = { httpsPort: 443, target: "http://127.0.0.1:4790", confirmed: true, writtenAt: 1 };
  const of = (added: unknown) => tailscaleOffCommands(JSON.stringify({ added }));

  it("#5139: names each port the record holds once, and only entries the engine would read", () => {
    expect(
      of([entry, { ...entry, target: "http://127.0.0.1:4791" }, { ...entry, httpsPort: 10_000 }]),
    ).toEqual([OFF_443, "tailscale serve --https=10000 --set-path=/ off"]);
    for (const bad of [
      { ...entry, httpsPort: 0 },
      { ...entry, httpsPort: 65_536 },
      { ...entry, httpsPort: 443.5 },
      { ...entry, httpsPort: "443; rm -rf ~" },
      { ...entry, target: 4790 },
      { ...entry, target: "x".repeat(201) },
      { ...entry, confirmed: "yes" },
      { ...entry, writtenAt: undefined },
      null,
    ])
      expect(of([bad]), JSON.stringify(bad)).toEqual([]);
  });

  it("#5139: a record that is missing, too long or can't be understood holds nothing, as for the engine", () => {
    expect(tailscaleOffCommands(undefined)).toEqual([]);
    expect(tailscaleOffCommands("")).toEqual([]);
    expect(tailscaleOffCommands("{")).toEqual([]);
    expect(tailscaleOffCommands("null")).toEqual([]);
    expect(tailscaleOffCommands(JSON.stringify({ added: entry }))).toEqual([]);
    const long = JSON.stringify({ added: [entry], pad: "x".repeat(TUNNEL_RECORD_LIMIT) });
    expect(tailscaleOffCommands(long)).toEqual([]);
  });

  it("#5139: the record's name and each command are the engine's own", () => {
    expect(TUNNEL_RECORD).toBe(ENGINE_TUNNEL_RECORD);
    for (const port of TUNNEL_PORTS) expect(tailscaleOffCommandFor(port)).toBe(removeCommand(port));
  });
});
