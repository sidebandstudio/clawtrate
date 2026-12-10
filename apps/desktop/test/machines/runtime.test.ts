// A machine reached over SSH, over a made-up transport in front of a real engine in this process,
// next to this Mac's engine as the app runs it.
import type { ClawtrateState, MachineRun } from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import type { EngineSocket } from "@clawtrate/engine-client";
import { tempDir } from "../../../../test/temp-dir.ts";
import { sealedMachineStore, withMachines, type MachineStore } from "../../src/host/machines.ts";
import { withOtherComputer, sealedComputerStore } from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import { answerMachineCommand } from "../../src/main/machine-commands.ts";
import {
  agents,
  boxTransport,
  engineBox,
  PKG,
  seedBox,
  stampOf,
  until,
  type Say,
} from "./engine-box.ts";

/** A stand-in for the system's secure storage: what it seals isn't the text. */
const fakeBox = (): SecretBox => ({
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
  decrypt: async (data) =>
    Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8"),
});

const botNames = (state: ClawtrateState) => state.bots.map((bot) => bot.name).sort();

/** This Mac's engine, as the app runs it, with one bot. */
async function thisMac() {
  const runtime = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    engine: { home: join(tempDir("mac-"), "home"), agents: agents(), env: {} },
  });
  onTestFinished(() => runtime.stop());
  const session = runtime.session({});
  await session.apply({
    type: "createBot",
    name: "Mia",
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Keeps this Mac tidy.",
    stamp: stampOf(runtime.client.state),
  });
  await until(runtime.client.store, (state) => state.bots.length === 1);
  session.dispose();
  return runtime;
}

/** The app's runtime: this Mac's, the other computer's over it, and the machine's over both. */
async function app(
  local: Awaited<ReturnType<typeof thisMac>>,
  transport: ReturnType<typeof boxTransport>["transport"],
  store: MachineStore,
) {
  const computers = await withOtherComputer({
    local,
    store: sealedComputerStore(join(tempDir("other-"), "other"), fakeBox()),
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
    deviceName: "Studio Mac",
  });
  const runtime = await withMachines({
    computers,
    transport,
    store,
    pkg: PKG,
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
  });
  onTestFinished(() => runtime.close());
  return runtime;
}

const runOf = (state: ClawtrateState) => state.connection.machine?.run ?? null;
const ended = (runtime: Awaited<ReturnType<typeof app>>) =>
  until(runtime.client.store, (state) => {
    const run = runOf(state);
    return run !== null && run.status !== "running" && run;
  });
const onMachine = (runtime: Awaited<ReturnType<typeof app>>) =>
  until(
    runtime.client.store,
    (state) =>
      state.connection.status === "connected" &&
      state.connection.machine?.kept?.current === true &&
      state,
  );

/** A machine added through every step, with a bot of its own. */
async function added(say: Say = {}) {
  const local = await thisMac();
  const box = await engineBox();
  await seedBox(box.owner);
  const fake = boxTransport(box, say);
  const path = join(tempDir("kept-"), "machine");
  const runtime = await app(local, fake.transport, sealedMachineStore(path, fakeBox()));
  return { local, box, fake, path, runtime };
}

describe("a machine reached over SSH", () => {
  it("is added step by step, pairs once, and then the app lists only that engine's bots", async () => {
    const { box, fake, runtime } = await added();
    expect(botNames(runtime.client.state)).toEqual(["Mia"]);
    const steps: string[] = [];
    runtime.client.store.subscribe(() => {
      const step = runOf(runtime.client.state)?.step;
      if (step !== undefined && steps.at(-1) !== step) steps.push(step);
    });

    runtime.add("box");
    const run = await ended(runtime);
    expect(run.status).toBe("done");
    expect(steps).toEqual(["connected", "installing", "keep-running", "connect"]);
    expect(fake.calls).toEqual([
      "true",
      "look",
      "install",
      "service",
      "tunnel-on",
      "status",
      "forward",
      "pair",
    ]);
    // Each call's result as the package gave it.
    expect(run.results.reach).toEqual({
      state: "reached",
      user: "sam",
      hostName: "box.example",
      port: 22,
    });
    expect(run.results.install).toEqual({ state: "installed", version: "1.4.0" });
    expect(run.results.keepRunning).toEqual({
      state: "running",
      lingering: null,
      lingerCommand: null,
      phone: null,
    });
    expect((await box.devices()).map((device) => device.name)).toEqual(["Studio Mac"]);

    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
    const { connection } = await onMachine(runtime);
    expect(connection.engine).toBe(true);
    expect(connection.computer).toBe("box");
    expect(connection.otherComputer).toMatchObject({ name: "box", current: true });
    expect(connection.machine?.kept).toEqual({ name: "box", current: true });
    // What runs there, from the package, for the step asked.
    expect(runtime.shown("connected")[0]).toMatch(/ssh .* box true$/);
    expect(runtime.shown("installing")[0]).toContain("engine-linux-x64.tar.gz");
  });

  it("never puts the pairing code in the store, the log or any state a window sees", async () => {
    const said: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const)
      vi.spyOn(console, method).mockImplementation((...args) => void said.push(args.join(" ")));
    const local = await thisMac();
    const box = await engineBox();
    const fake = boxTransport(box);
    const path = join(tempDir("kept-"), "machine");
    const runtime = await app(local, fake.transport, sealedMachineStore(path, fakeBox()));
    const states: string[] = [];
    runtime.client.store.subscribe(() => states.push(JSON.stringify(runtime.client.state)));

    runtime.add("box");
    expect((await ended(runtime)).status).toBe("done");
    // Connect again makes a code of its own, which this device, already let in, never uses.
    runtime.connectAgain();
    expect(runOf(runtime.client.state)).toMatchObject({ step: "connect", status: "running" });
    expect((await ended(runtime)).status).toBe("done");
    expect(fake.codes).toHaveLength(2);
    const sealed = readFileSync(path);
    const opened = await fakeBox().decrypt(sealed);
    expect(Object.keys(JSON.parse(opened) as object).sort()).toEqual(["current", "device", "name"]);
    for (const code of fake.codes) {
      for (const text of [...states, JSON.stringify(runtime.client.state), opened, ...said])
        expect(text).not.toContain(code);
      expect(sealed.toString("latin1")).not.toContain(code);
    }
  });

  it.each<[string, Say, keyof MachineRun["results"], string, object]>([
    [
      "an unknown host, with the line to run once",
      { proof: { code: 255, stderr: "Host key verification failed.\n" }, known: false },
      "reach",
      "connected",
      { state: "host-unknown", runOnce: "ssh box" },
    ],
    [
      "a refused sign-in",
      { proof: { code: 255, stderr: "Permission denied (publickey).\n" } },
      "reach",
      "connected",
      { state: "sign-in-failed" },
    ],
    [
      "a machine it can't reach",
      {
        proof: {
          code: 255,
          stderr: "ssh: connect to host box.example port 22: Connection refused\n",
        },
      },
      "reach",
      "connected",
      { state: "unreachable" },
    ],
    ["a root user", { user: "root" }, "reach", "connected", { state: "root" }],
    ["no download", { install: "no-download" }, "install", "installing", { state: "no-download" }],
  ])("stops at %s, with the package's own words", async (_case, say, call, step, result) => {
    const { runtime } = await added(say);
    runtime.add("box");
    const run = await ended(runtime);
    expect(run).toMatchObject({ name: "box", step, status: "stopped" });
    expect(run.results[call]).toEqual(result);
    // The bridge shows nothing but the package's words: no `ssh` text came through.
    expect(JSON.stringify(runtime.client.state.connection.machine)).not.toMatch(
      /Permission|refused|verification/,
    );
  });

  it("goes through on a Linux machine that stops at sign-out, with the one line to run there", async () => {
    const { runtime } = await added({
      service: { installed: true, running: true, lingering: "off" },
    });
    runtime.add("box");
    const run = await ended(runtime);
    expect(run.status).toBe("done");
    expect(run.results.keepRunning).toEqual({
      state: "running",
      lingering: "off",
      lingerCommand: "sudo loginctl enable-linger sam",
      phone: null,
    });
  });

  it("says it can't reach a machine whose forward dropped, and Connect again connects it again", async () => {
    const { box, fake, runtime } = await added();
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    runtime.add("box");
    await ended(runtime);
    await onMachine(runtime);

    await fake.drop();
    // The forward is closed, and the app keeps its frame: the machine, not reached.
    await until(runtime.client.store, (state) => state.connection.status === "reconnecting");
    expect(fake.calls.at(-1)).toBe("close");
    expect(runtime.client.state.connection.otherComputer).toMatchObject({
      name: "box",
      current: true,
    });

    // Try now on the card connects again over SSH, with this device's session.
    await session.apply({ type: "retry" });
    await onMachine(runtime);
    expect(fake.calls.slice(-3)).toEqual(["status", "forward", "pair"]);
    expect(await box.devices()).toHaveLength(1);
    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
  });

  it("removes: revokes this Mac there first, then removes Clawtrate, then forgets the machine", async () => {
    const { fake, path, runtime } = await added();
    runtime.add("box");
    await ended(runtime);
    await onMachine(runtime);

    expect(await runtime.remove()).toEqual({ state: "removed" });
    expect(fake.devicesAtRemoval).toEqual([[]]);
    expect(fake.calls.slice(-5)).toEqual(["close", "tunnel-off", "uninstall", "status", "remove"]);
    expect(await sealedMachineStore(path, fakeBox()).load()).toBeNull();
    expect(runtime.client.state.connection.machine?.kept ?? null).toBeNull();
    await until(runtime.client.store, (state) => botNames(state).join() === "Mia");
  });

  it("closes the forward on a switch to this Mac, and on quit", async () => {
    const { fake, runtime } = await added();
    runtime.add("box");
    await ended(runtime);
    await onMachine(runtime);

    await answerMachineCommand({ type: "machineUse", computer: "this" }, runtime, () => true);
    expect(fake.calls.at(-1)).toBe("close");
    expect(botNames(runtime.client.state)).toEqual(["Mia"]);
    expect(runtime.client.state.connection.machine?.kept).toEqual({ name: "box", current: false });

    await answerMachineCommand({ type: "machineUse", computer: "machine" }, runtime, () => true);
    await onMachine(runtime);
    expect(fake.calls.filter((call) => call === "forward")).toHaveLength(2);
    await runtime.close();
    expect(fake.calls.at(-1)).toBe("close");
  });

  it("keeps the session through a restart, sealed, and connects again by itself", async () => {
    const { local, box, fake, path, runtime } = await added();
    runtime.add("box");
    await ended(runtime);
    await onMachine(runtime);
    await runtime.close();

    const again = await app(local, fake.transport, sealedMachineStore(path, fakeBox()));
    const { connection } = await onMachine(again);
    expect(connection.computer).toBe("box");
    await until(again.client.store, (state) => botNames(state).join() === "Ada");
    expect(await box.devices()).toHaveLength(1);
  });
});
