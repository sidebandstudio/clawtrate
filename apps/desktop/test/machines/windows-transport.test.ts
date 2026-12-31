// The transport as it is on Windows, over stand-ins for its programs, run here on macOS and Linux:
// only the system's own folder rules are the test's. Nothing here runs a real `ssh` or reads a real
// `~/.ssh`, and every dial ends at an engine or a server in this process.
import { createEngineClient } from "@clawtrate/engine-client";
import {
  SSH_CHECK_OPTIONS,
  SSH_KEYS_OPTIONS,
  SSH_QUIET_OPTIONS,
  SSH_RUN_OPTIONS,
  SSH_SAFE_OPTIONS,
  SSH_STREAM_OPTIONS,
  type CallOptions,
} from "@clawtrate/machines";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect, createServer } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { tempDir } from "../../../../test/temp-dir.ts";
import { throughStream } from "../../src/host/machine-socket.ts";
import { streamForward } from "../../src/main/machines/stream-forward.ts";
import { endProgram, machineTransport } from "../../src/main/machines/transport.ts";
import { engineBox, until } from "./engine-box.ts";
import { type Behaviour, type Fakes, fakes, installFake } from "./fake-programs.ts";

const call = { timeoutMs: 10_000 };
const PAGE = "https://login.tailscale.com/a/0example1";
/** Tailscale's banner as Windows' `ssh` prints one: with a carriage return more at each line's end. */
const BANNER = `# Tailscale SSH requires an additional check.\r\r\n# To authenticate, visit: ${PAGE}\r\r\n`;

function setUp(
  said: { ssh?: Behaviour; taskkill?: Behaviour } = {},
  more: { env?: NodeJS.ProcessEnv; checkWaitMs?: number; fake?: Fakes } = {},
) {
  const { fake = fakes(undefined, true), env, checkWaitMs } = more;
  const transport = machineTransport({
    env: { ...fake.env(said), ...env },
    home: fake.home,
    platform: "win32",
    ...(checkWaitMs !== undefined && { checkWaitMs }),
  });
  return { fake, transport };
}
type Transport = ReturnType<typeof setUp>["transport"];
const programs = (fake: Fakes) => fake.calls().map(({ program }) => program);
/** The arguments of each `taskkill` stand-in, which each end one program. */
const kills = (fake: Fakes) =>
  fake.calls().flatMap(({ program, args }) => (program === "taskkill" ? [args] : []));
const KILL = ["/PID", expect.stringMatching(/^\d+$/), "/T", "/F"];

/** A server that answers each connection with `reply` and ends it. */
async function server(reply: string) {
  const made = createServer((socket) => {
    socket.on("error", () => {}).on("data", () => socket.end(reply));
  }).listen(0, "127.0.0.1");
  await once(made, "listening");
  onTestFinished(() => void made.close());
  return (made.address() as AddressInfo).port;
}
const MISSING = "HTTP/1.1 404 Not Found\r\n\r\n";

/** A port nothing answers at: a connection holds it, so the system gives it to no server meanwhile. */
async function nobody() {
  const holder = connect(await server(""), "127.0.0.1");
  onTestFinished(() => void holder.destroy());
  await once(holder, "connect");
  return holder.localPort!;
}

async function forwarded(transport: Transport, port: number, options: CallOptions = call) {
  const held = await transport.forward("box", port, options);
  if (held.state !== "forwarded" || held.socketPath !== null)
    throw new Error(`No streams: ${JSON.stringify(held)}`);
  onTestFinished(() => held.close());
  return { ...held, dial: held.dial as () => Duplex };
}
const closed = (stream: Duplex) =>
  new Promise<void>((resolve) => (stream.closed ? resolve() : stream.once("close", resolve)));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("the forward on Windows", () => {
  it("#2195: asks the engine once whether it is there, then dials it by an `ssh -W` of its own each time, and nothing listens", async () => {
    const box = await engineBox();
    const { port } = box.engine;
    const { fake, transport } = setUp();
    const held = await forwarded(transport, port);
    const args = [
      ...[...SSH_SAFE_OPTIONS, ...SSH_QUIET_OPTIONS, ...SSH_STREAM_OPTIONS],
      ...["-W", `127.0.0.1:${port}`, "--", "box"],
    ];
    expect(fake.calls()).toEqual([{ program: "ssh", args, input: "" }]);
    expect(await box.devices()).toEqual([]);

    // Two at once, each its own connection to the engine.
    const url = `ws://127.0.0.1:${port}/ws`;
    const opened = vi.fn();
    const client = (code: string, name: string) => {
      const made = createEngineClient({
        pair: { code, name },
        onPaired() {},
        open: (address) => throughStream(held.dial, address, 10_000, opened),
      });
      onTestFinished(() => made.stop());
      void made.connect({ url });
      return until(made.store, (state) => state.connection.status === "connected" && made);
    };
    const [first, second] = await Promise.all([
      client(await codeOf(box), "Study PC"),
      client(await codeOf(box), "Tablet"),
    ]);
    expect(opened).toHaveBeenCalledTimes(2);
    expect(await box.devices()).toHaveLength(2);
    expect(first).not.toBe(second);
    expect(fake.calls().map((each) => each.args)).toEqual([args, args, args]);

    // Closing ends them both there, and no dial after it opens.
    const away = until(first.store, (state) => state.connection.status !== "connected");
    await held.close();
    await away;
    const late = held.dial();
    await closed(late);
    expect(programs(fake).filter((program) => program === "ssh")).toHaveLength(3);
  });

  it("#2195: is no forward when `ssh` fails, or anything but an engine answers", async () => {
    for (const [what, port, ssh] of [
      ["nobody there", await nobody(), {}],
      ["nothing said", await server(""), {}],
      ["another program", await server("SSH-2.0-OpenSSH_9.6\r\n"), {}],
      ["another web server", await server("HTTP/1.1 200 OK\r\n\r\n"), {}],
      ["an answer cut off", await server("HTTP/1.1 404 Not Found\r\nConnec"), {}],
      ["an ssh that failed after it", await server(MISSING), { code: 255 }],
    ] as const) {
      const { transport } = setUp({ ssh });
      const held = await transport.forward("box", port, call);
      expect(held.state, what).toBe("forward-failed");
    }
    const { fake, transport } = setUp();
    for (const [name, port] of [
      ["-oProxyCommand=x", 4790],
      ["box", 0],
    ] as const)
      expect((await transport.forward(name, port, call)).state).toBe("forward-failed");
    expect(fake.calls()).toEqual([]);
  });

  it("#2195: waits for Tailscale's check before the first answer and in each dial, past the call's own time", async () => {
    const heard: string[] = [];
    let page = Promise.withResolvers<void>();
    const onCheck = (link: string) => {
      heard.push(link);
      page.resolve();
    };
    const { fake, transport } = setUp({ ssh: { hold: BANNER } });
    const port = await server(MISSING);
    const holding = forwarded(transport, port, { timeoutMs: 1_500, onCheck });
    await page.promise;
    await new Promise((resolve) => setTimeout(resolve, 1_600));
    fake.release();
    const held = await holding;
    expect(heard).toEqual([PAGE]);
    expect(fake.calls()[0]!.args.slice(0, SSH_CHECK_OPTIONS.length)).toEqual([
      ...SSH_CHECK_OPTIONS,
    ]);

    fake.hold();
    page = Promise.withResolvers();
    const stream = held.dial();
    await page.promise;
    await new Promise((resolve) => setTimeout(resolve, 1_600));
    expect(stream.destroyed).toBe(false);
    fake.release();
    stream.write("x");
    const [answer] = (await once(stream, "data")) as [Buffer];
    expect(String(answer)).toBe(MISSING);
    expect(heard).toEqual([PAGE, PAGE]);
  });

  it("#2195: a dial nothing answers ends after the call's time, or the check's once one asks, with its whole `ssh`", async () => {
    const port = await server(MISSING);
    for (const [hold, checkWaitMs, least] of [
      ["Something else is said.\r\r\n", 60_000, 700],
      [BANNER, 1_500, 1_400],
    ] as const) {
      const { fake, transport } = setUp({ ssh: { hold } }, { checkWaitMs });
      fake.release();
      const held = await forwarded(transport, port, { timeoutMs: 800, onCheck() {} });
      fake.hold();
      const start = Date.now();
      await closed(held.dial());
      expect(Date.now() - start).toBeGreaterThan(least);
      await vi.waitFor(() => expect(fake.ended()).toEqual(["ssh"]));
      expect(kills(fake)).toEqual([KILL]);
    }
  });

  it("#2195: an `ssh` that still signs in when the app lets go of its stream is ended, and close waits for each", async () => {
    const { fake, transport } = setUp({ ssh: { hold: "Signing in.\r\r\n" } });
    fake.release();
    const held = await forwarded(transport, await server(MISSING));
    fake.hold();
    const left = held.dial();
    await vi.waitFor(() => expect(fake.calls()).toHaveLength(2));
    left.destroy();
    await vi.waitFor(() => expect(fake.ended()).toEqual(["ssh"]), 5_000);
    const [one, two] = [held.dial(), held.dial()];
    await vi.waitFor(() => expect(programs(fake).filter((each) => each === "ssh")).toHaveLength(4));
    await held.close();
    expect(fake.ended()).toEqual(["ssh", "ssh", "ssh"]);
    await Promise.all([closed(one), closed(two)]);
    expect(await held.ended).toMatchObject({ code: null });
  });
});

it("#2195: what an `ssh` wrote before its own clean end is read whole, however late the reader is", async () => {
  const bytes = 100_000;
  const child = spawn(process.execPath, ["-e", `process.stdout.write("x".repeat(${bytes}))`]);
  onTestFinished(() => void child.kill());
  const held = streamForward({
    ssh: () => child,
    end: () => {},
    timeoutMs: 10_000,
    checkWaitMs: 10_000,
  });
  const stream = held.dial!() as Duplex;
  await once(child, "exit");
  expect(child.exitCode).toBe(0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  let read = 0;
  for await (const chunk of stream) {
    read += (chunk as Buffer).length;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  expect(read).toBe(bytes);
});

describe("programs on Windows", () => {
  it("#2195: are found in the PATH's own folders, else where Windows keeps its OpenSSH, never beside the app", async () => {
    const { fake, transport } = setUp({}, { env: { Path: ".;;relative" } });
    // In no folder: nothing is started.
    expect(await transport.run("box", "true", call)).toMatchObject({ code: null, stdout: "" });
    expect(fake.calls()).toEqual([]);
    // A folder in quotes, after ones that name no place of their own.
    const quoted = setUp({}, { fake, env: { Path: `.;;relative;"${fake.dir}"` } });
    expect(await quoted.transport.run("box", "true", call)).toMatchObject({ code: 0 });
    // Windows' own.
    const own = join(fake.dir, "..", "System32", "OpenSSH");
    mkdirSync(own);
    installFake(join(own, "ssh.exe"));
    expect(await transport.run("box", "true", call)).toMatchObject({ code: 0 });
    expect(programs(fake)).toEqual(["ssh", "ssh"]);
  });

  it("#5657: `ssh` in no place says so, on Windows alone", async () => {
    const fake = fakes(["ssh-keygen"], true);
    const none = { code: null, stdout: "", stderr: "", timedOut: false, cut: false };
    const { transport } = setUp({}, { fake });
    expect(await transport.resolve("box", call)).toEqual({ ...none, missing: true });
    expect(await transport.run("box", "true", call)).toEqual({ ...none, missing: true });
    for (const platform of ["darwin", "linux"] as const) {
      const other = machineTransport({
        env: { ...fake.env(), PATH: fake.dir },
        home: fake.home,
        platform,
      });
      expect(await other.resolve("box", call), platform).toEqual(none);
    }
  });

  it("#5657: asks `ssh` what became of each key, with every other option as ever, on Windows and a Mac", async () => {
    const { fake, transport } = setUp({ ssh: { stderr: "debug1: x\r\n", code: 255 } });
    const said = await transport.triedKeys!("box", "true", call);
    expect(said).toMatchObject({ code: 255, stderr: "debug1: x\r\n" });
    const args = [
      ...[...SSH_KEYS_OPTIONS, ...SSH_SAFE_OPTIONS, ...SSH_QUIET_OPTIONS, ...SSH_RUN_OPTIONS],
      ...["--", "box", "true"],
    ];
    expect(fake.calls()).toEqual([{ program: "ssh", args, input: "" }]);
    const keys = (platform: NodeJS.Platform) =>
      machineTransport({ env: {}, home: fake.home, platform }).triedKeys;
    expect(keys("darwin")).toBeDefined();
    expect(keys("linux")).toBeUndefined();
  });

  it("#2195: end whole at a time limit or an abort, by Windows' own taskkill, and by their handle where it fails", async () => {
    for (const [taskkill, stop] of [
      [{}, "time"],
      [{}, "abort"],
      [{ code: 1 }, "time"],
    ] as const) {
      const { fake, transport } = setUp({ ssh: { hang: true }, taskkill });
      const abort = new AbortController();
      const running = transport.run("box", "sleep 100", {
        timeoutMs: stop === "time" ? 1_000 : 10_000,
        signal: abort.signal,
      });
      if (stop === "time") expect(await running).toMatchObject({ code: null, timedOut: true });
      else {
        await vi.waitFor(() => expect(fake.calls()).toHaveLength(1));
        abort.abort(new Error("stopped"));
        await expect(running).rejects.toThrow("stopped");
      }
      expect(kills(fake)).toEqual([KILL]);
      expect(fake.ended()).toEqual(["ssh"]);
    }
  });

  it("#2195: none is ended once it exited: its number may be another program's by then", async () => {
    const { fake } = setUp();
    const child = spawn(process.execPath, ["-e", ""]);
    await once(child, "exit");
    endProgram(child, { env: fake.env(), home: fake.home, windows: true });
    // Another one, still running, shows that the first asked for nothing.
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    onTestFinished(() => void other.kill());
    endProgram(other, { env: fake.env(), home: fake.home, windows: true });
    await once(other, "exit");
    expect(kills(fake)).toEqual([["/PID", String(other.pid), "/T", "/F"]]);
  });
});

describe("a new computer's key on Windows", () => {
  const LINE = "box.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMadeUpKeyOfTheBoxOne";

  it("#2195: is read to a file in the account's own temporary folder, whatever its name, which goes after", async () => {
    const { fake, transport } = setUp({
      ssh: { key: `${LINE}\r\n`, code: 255, stderr: "Host key verification failed.\r\r\n" },
    });
    const temp = join(fake.home, "Local Settings", "Temp");
    mkdirSync(temp, { recursive: true });
    vi.stubEnv("TMPDIR", temp);
    const shown = await transport.newKey("you@box", "box.example", call);
    expect(shown?.line.trimEnd()).toBe(LINE);
    expect(shown?.print).toContain("SHA256:");
    expect(fake.taken()).toEqual([
      { file: expect.stringContaining(temp), mode: 0o700, free: true },
    ]);
    expect(readdirSync(temp)).toEqual([]);
  });

  it("#2195: isn't read where the temporary folder is shared with other accounts", async () => {
    const { fake, transport } = setUp({ ssh: { key: `${LINE}\n`, code: 255 } });
    vi.stubEnv("TMPDIR", tempDir("shared-"));
    expect(await transport.newKey("box", "box.example", call)).toBeNull();
    expect(fake.calls()).toEqual([]);
  });

  it("#2195: is kept in the home's own file, and looked for in the one for every account", async () => {
    const programData = tempDir("data-");
    const { fake, transport } = setUp({}, { env: { PROGRAMDATA: programData } });
    expect(await transport.keepKey("~/.ssh/known_hosts", LINE)).toBe(true);
    const own = await transport.known("box.example", 22, ["~/.ssh/known_hosts"], call);
    expect(own).toMatchObject({ code: 0, stdout: expect.stringContaining(LINE) });
    mkdirSync(join(programData, "ssh"));
    writeFileSync(join(programData, "ssh", "ssh_known_hosts"), LINE.replace("box.", "lab."));
    const all = "__PROGRAMDATA__/ssh/ssh_known_hosts";
    expect(await transport.known("lab.example", 22, [all], call)).toMatchObject({ code: 0 });
    expect(fake.calls().at(-1)!.args.at(-1)).toBe(join(programData, "ssh", "ssh_known_hosts"));
  });
});

/** Another code that `box`'s engine makes. */
async function codeOf(box: Awaited<ReturnType<typeof engineBox>>) {
  return ((await box.owner.call("device.code.create", { host: null })) as { code: string }).code;
}
