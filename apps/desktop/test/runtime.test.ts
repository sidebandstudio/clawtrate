// A1 and A3: what a host connects to, and what it tells people to run.
import { createFileStore } from "@clawtrate/core/node";
import { mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  childFor,
  deadProcess,
  liveProcess,
  OTHER_CHECKOUT,
  seedInstance,
  stopChildren,
  type Proc,
} from "../../../tools/dev-gateway/test/fixtures.ts";
import WebSocket, { WebSocketServer } from "ws";
import {
  devT3CodeAddress,
  approvalInstructionsFor,
  asksAccountFinder,
  devRunDir,
  readDevConnection,
  SavedGatewayRefusedError,
  startHostRuntime,
} from "../src/host/runtime.ts";
import { startWebHost } from "../src/web-host/server.ts";
import {
  DEFAULT_GATEWAY_URL,
  NAMED_PORT_BLOCK,
  NAMED_PORT_RANGE,
} from "../../../tools/dev-gateway/src/instance.ts";
import { portFree } from "../../../tools/dev-gateway/src/registry.ts";

async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// A stand-in for some other, private gateway. It only counts connection attempts.
let other: WebSocketServer;
let otherUrl = "";
let attempts = 0;

beforeAll(async () => {
  other = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  other.on("connection", (socket) => {
    attempts += 1;
    socket.close();
  });
  await new Promise((resolve) => other.once("listening", resolve));
  otherUrl = `ws://127.0.0.1:${(other.address() as AddressInfo).port}`;
});

afterAll(() => {
  other.close();
  stopChildren();
});

async function dataDirRemembering(url: string): Promise<string> {
  const dataDir = tempDir("clawtrate-runtime-");
  await createFileStore(join(dataDir, "state.json")).set(
    "connection",
    JSON.stringify({ url, token: null }),
  );
  return dataDir;
}

const devGateway = { url: DEFAULT_GATEWAY_URL, token: "dev-token", instance: null };

describe("token-free development mode (A1)", () => {
  it("refuses to start when the data directory remembers another gateway", async () => {
    const dataDir = await dataDirRemembering(otherUrl);
    await expect(
      startHostRuntime({
        kind: "web",
        displayName: "Clawtrate Web",
        version: "0.2.0",
        dataDir,
        devGateway,
        autoConnectDev: true,
        devOnly: true,
        recheckDevGateway: () => devGateway,
      }),
    ).rejects.toBeInstanceOf(SavedGatewayRefusedError);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(attempts).toBe(0);
  });

  it("never serves another gateway's data to an unauthenticated bridge", async () => {
    // Even if a runtime were built around a saved private gateway, the client
    // refuses it before opening a socket.
    const dataDir = await dataDirRemembering(otherUrl);
    const runtime = await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      dataDir,
      devGateway,
      recheckDevGateway: () => devGateway,
    });
    expect(runtime.client.state.connection.status).not.toBe("idle");
    runtime.client.stop();
    const { ClawtrateClient } = await import("@clawtrate/core");
    const { createNodeHost } = await import("@clawtrate/core/node");
    const guarded = new ClawtrateClient(
      createNodeHost({
        dataDir,
        client: { displayName: "Clawtrate Web", version: "test", platform: "test" },
      }),
      { allowGatewayUrl: (url) => url === DEFAULT_GATEWAY_URL },
    );
    await guarded.start();
    const before = attempts;
    const staticDir = tempDir("clawtrate-static-");
    writeFileSync(join(staticDir, "index.html"), "<!doctype html>");
    const host = startWebHost({
      runtime: { client: guarded, info: runtime.info, policy: {} },
      staticDir,
      host: "127.0.0.1",
      port: 0,
      accessToken: null,
    });
    await new Promise((resolve) => host.server.once("listening", resolve));
    const port = (host.server.address() as AddressInfo).port;
    const hello = await new Promise<{
      state: { connection: { status: string; error: { code: string } | null }; bots: unknown[] };
    }>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/bridge`);
      socket.once("message", (data) => {
        resolve(JSON.parse(String(data)));
        socket.close();
      });
      socket.once("error", reject);
    });
    expect(hello.state.bots).toEqual([]);
    expect(hello.state.connection.status).toBe("error");
    expect(hello.state.connection.error?.code).toBe("GATEWAY_NOT_ALLOWED");
    expect(attempts).toBe(before);
    guarded.stop();
    await host.close();
  });
});

/**
 * A checkout whose dev tooling started `instance` under a temporary home: the
 * instance's marker with a live stand-in gateway, this checkout's run file and
 * connection file. Pieces can be changed to model stale or edited state.
 */
function provenCheckout(
  instance: string | null,
  options: {
    gateway?: Proc;
    checkout?: string;
    connection?: Record<string, unknown>;
    port?: number;
  } = {},
) {
  const home = tempDir("clawtrate-home-");
  const repoRoot = realpathSync(tempDir("clawtrate-checkout-"));
  const runDir = devRunDir(repoRoot, instance);
  const gateway = options.gateway ?? liveProcess();
  const port = instance === null ? 19001 : (options.port ?? 19240);
  const { runId, stateDir } = seedInstance(home, instance, {
    gateway,
    checkout: options.checkout ?? repoRoot,
    runRoot: join(repoRoot, "tools/dev-gateway/.run"),
    ...(instance === null ? {} : { marker: { gatewayPort: port, providerPort: port + 10 } }),
  });
  // The run file records the checkout that started it; edit it back to this one.
  writeFileSync(
    join(runDir, "state.json"),
    JSON.stringify({
      runId,
      instance,
      checkout: repoRoot,
      gatewayPort: port,
      providerPort: port + 10,
      startedAt: "",
    }),
  );
  const url = `ws://127.0.0.1:${port}`;
  writeFileSync(
    join(runDir, "connection.json"),
    JSON.stringify({ url, token: "t", instance, runId, ...options.connection }),
  );
  const read = () => readDevConnection(repoRoot, { instance, home });
  return { home, repoRoot, runDir, stateDir, runId, url, gateway, read };
}

describe("development eligibility needs proof, not two agreeing files (A1)", () => {
  it("accepts the selected instance when marker, run, checkout, port and live gateway agree", () => {
    for (const instance of [null, "alpha"]) {
      const { url, read } = provenCheckout(instance);
      expect(read()).toEqual({ url, token: "t", instance });
    }
    expect(devRunDir("/repo", "alpha")).toBe("/repo/tools/dev-gateway/.run/instances/alpha");
    expect(devRunDir("/repo")).toBe("/repo/tools/dev-gateway/.run");
  });

  it("refuses a run file and a connection file that agree when there is no marker", () => {
    const repoRoot = realpathSync(tempDir("clawtrate-checkout-"));
    const runDir = devRunDir(repoRoot, "alpha");
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, "state.json"), JSON.stringify({ gatewayPort: 19200 }));
    writeFileSync(
      join(runDir, "connection.json"),
      JSON.stringify({ instance: "alpha", url: "ws://127.0.0.1:19200", token: "probe" }),
    );
    const home = tempDir("clawtrate-home-");
    expect(readDevConnection(repoRoot, { instance: "alpha", home })).toBeNull();
  });

  it("refuses anything stale, incomplete, linked or mismatched", () => {
    const refused = (label: string, read: () => unknown) => expect(read(), label).toBeNull();
    refused("gateway gone", provenCheckout("alpha", { gateway: deadProcess() }).read);
    const reused = { pid: liveProcess().pid, identity: "1970-01-01T00:00:00Z" };
    refused("gateway pid reused", provenCheckout("alpha", { gateway: reused }).read);
    const unknowable = provenCheckout("alpha");
    refused("gateway alive but its lookup failed", () =>
      readDevConnection(unknowable.repoRoot, {
        instance: "alpha",
        home: unknowable.home,
        identify: () => ({ state: "unknown", reason: "ps failed" }),
      }),
    );
    refused(
      "another checkout's marker",
      provenCheckout("alpha", { checkout: OTHER_CHECKOUT }).read,
    );
    refused(
      "connection file of another run",
      provenCheckout("alpha", { connection: { runId: "f".repeat(48) } }).read,
    );
    refused(
      "connection file names another port",
      provenCheckout("alpha", { connection: { url: "ws://127.0.0.1:19260" } }).read,
    );
    refused(
      "connection file names a remote host",
      provenCheckout(null, { connection: { url: "ws://gateway.example.com:19001" } }).read,
    );

    const linkedConnection = provenCheckout("alpha");
    const real = join(linkedConnection.runDir, "real.json");
    renameSync(join(linkedConnection.runDir, "connection.json"), real);
    symlinkSync(real, join(linkedConnection.runDir, "connection.json"));
    refused("connection file is a link", linkedConnection.read);

    const linkedState = provenCheckout("alpha");
    const moved = `${linkedState.stateDir}-real`;
    renameSync(linkedState.stateDir, moved);
    symlinkSync(moved, linkedState.stateDir);
    refused("state folder is a link", linkedState.read);

    const otherInstance = provenCheckout("alpha");
    expect(
      readDevConnection(otherInstance.repoRoot, { instance: "beta", home: otherInstance.home }),
    ).toBeNull();
  });

  it("rejects an instance name that is not one before reading anything", () => {
    for (const name of ["../alpha", "Alpha", "default", "dev", ""]) {
      expect(() => readDevConnection("/nonexistent", { instance: name })).toThrow(
        /refusing instance name/,
      );
    }
  });

  it("without a token, checks the development instance's record again (recheckDevGateway) before every connection", async () => {
    for (const instance of [null, "alpha"]) {
      const proven = provenCheckout(instance);
      const devGateway = proven.read()!;
      expect(devGateway).not.toBeNull();
      const runtime = await startHostRuntime({
        kind: "web",
        displayName: "Clawtrate Web",
        version: "0.2.0",
        dataDir: tempDir("clawtrate-runtime-"),
        devGateway,
        devOnly: true,
        recheckDevGateway: proven.read,
      });
      // With how a command reaches that instance, for the commands the interface shows.
      expect(runtime.info.devGateway).toEqual({
        url: proven.url,
        cli: instance === null ? "openclaw --dev" : "openclaw --profile clawtrate-dev-alpha",
      });
      expect(runtime.policy.devGateway).toEqual({ url: proven.url, token: "t" });
      const before = attempts;
      // Any other gateway, including the default instance's for a named one.
      for (const url of [
        otherUrl,
        instance === null ? "ws://127.0.0.1:19240" : DEFAULT_GATEWAY_URL,
      ]) {
        await expect(runtime.client.connect({ url, token: null })).rejects.toThrow(/not allowed/i);
      }
      // Its own gateway once that process is gone: the next (re)connection is refused
      // before a socket is opened, so a port someone else takes over is never trusted.
      childFor(proven.gateway.pid).kill("SIGTERM");
      await new Promise((resolve) => childFor(proven.gateway.pid).once("exit", resolve));
      expect(proven.read()).toBeNull();
      await expect(runtime.client.connect({ url: proven.url, token: null })).rejects.toThrow(
        /not allowed/i,
      );
      expect(attempts).toBe(before);
      runtime.client.stop();
    }
  });

  it("an automatic retry after the proof is lost opens nothing, with the desktop and the token-free wiring", async () => {
    // The sockets the client itself opens, counted where it opens them: the listener's port is
    // in the development instances' shared range, so another process on this machine may connect
    // to it too, and the listener's own count can't tell those apart.
    const Builtin = globalThis.WebSocket;
    const opened: string[] = [];
    globalThis.WebSocket = class extends Builtin {
      constructor(url: string | URL, protocols?: ConstructorParameters<typeof Builtin>[1]) {
        super(url, protocols);
        opened.push(String(url));
      }
    };
    try {
      await retryOpensNothing(opened);
    } finally {
      globalThis.WebSocket = Builtin;
    }
  }, 30_000);

  async function retryOpensNothing(opened: string[]) {
    for (const mode of ["desktop", "token-free"] as const) {
      opened.length = 0;
      // A listener on the instance's port that is not (or no longer) its gateway.
      let port = NAMED_PORT_RANGE.last + 1 - NAMED_PORT_BLOCK;
      while (!(await portFree(port))) port -= NAMED_PORT_BLOCK;
      const listener = new WebSocketServer({ host: "127.0.0.1", port });
      await new Promise((resolve) => listener.once("listening", resolve));
      // The first socket stays open until the gateway is gone. Dropping it at once would let
      // the one-second retry land while the proof still holds, on a machine slow to end the
      // gateway, and that second connection would be allowed.
      const sockets: WebSocket[] = [];
      listener.on("connection", (socket) => sockets.push(socket));
      const proven = provenCheckout("alpha", { port });
      const devGateway = proven.read()!;
      expect(devGateway).not.toBeNull();
      // Each time the gateway is proved again before a connection, and how many times it wasn't.
      let refused = 0;
      const runtime = await startHostRuntime({
        kind: mode === "desktop" ? "desktop" : "web",
        displayName: "Clawtrate",
        version: "0.2.0",
        dataDir: tempDir("clawtrate-runtime-"),
        devGateway,
        autoConnectDev: true,
        recheckDevGateway: () => {
          const proof = proven.read();
          if (proof === null) refused += 1;
          return proof;
        },
        ...(mode === "token-free" ? { devOnly: true } : {}),
      });
      // Retries the client schedules, from here on.
      let scheduled = 0;
      runtime.client.store.subscribe((state) => {
        if (state.connection.retryAt !== null) scheduled += 1;
      });
      await until(() => opened.length === 1 && sockets.length > 0);
      // The gateway process is gone; the protocol's own retry must ask again.
      childFor(proven.gateway.pid).kill("SIGTERM");
      await new Promise((resolve) => childFor(proven.gateway.pid).once("exit", resolve));
      for (const socket of sockets) socket.terminate();
      // The retry is scheduled, asks for the proof again, is refused, and leaves none waiting.
      await until(
        () =>
          scheduled > 0 &&
          refused > 0 &&
          runtime.client.state.connection.error?.code === "GATEWAY_NOT_ALLOWED" &&
          runtime.client.state.connection.retryAt === null,
        20_000,
      );
      expect(opened, mode).toEqual([proven.url]);
      runtime.client.stop();
      await new Promise((resolve) => listener.close(resolve));
    }
  }

  it("does not start token-free without a proven development gateway", async () => {
    await expect(
      startHostRuntime({
        kind: "web",
        displayName: "Clawtrate Web",
        version: "0.2.0",
        dataDir: tempDir("clawtrate-runtime-"),
        devGateway: null,
        devOnly: true,
        recheckDevGateway: () => null,
      }),
    ).rejects.toThrow(/needs the development gateway/);
  });

  it("shows the approve command for the same instance", () => {
    const named = { url: "ws://127.0.0.1:19240", token: "t", instance: "alpha" };
    expect(approvalInstructionsFor(named)(named.url, "req-1")).toEqual({
      command: "pnpm dev-gateway approve --instance alpha",
      note: null,
    });
    expect(approvalInstructionsFor(named)(DEFAULT_GATEWAY_URL, "req-1").command).toBe(
      "openclaw devices approve req-1",
    );
  });
});

describe("the gateway's account finder", () => {
  it("is asked by the packaged app alone, unless a run sets CLAWTRATE_DEV_FINDER=1", () => {
    expect(asksAccountFinder(true, {})).toBe(true);
    // A development build or the web host, whichever gateway it is connected to.
    expect(asksAccountFinder(false, {})).toBe(false);
    expect(asksAccountFinder(false, { CLAWTRATE_DEV_FINDER: "true" })).toBe(false);
    expect(asksAccountFinder(false, { CLAWTRATE_DEV_FINDER: "1" })).toBe(true);
  });
});

describe("pairing instructions (A3)", () => {
  it("shows only the dev tooling's command for the development gateway", () => {
    expect(approvalInstructionsFor(devGateway)(DEFAULT_GATEWAY_URL, "req-1")).toEqual({
      command: "pnpm dev-gateway approve",
      note: null,
    });
  });

  it("leads with the approval that needs no terminal, the command as the gateway's fallback, for any other gateway", () => {
    for (const instructions of [
      approvalInstructionsFor(devGateway)("wss://gateway.example.com", "req-1"),
      approvalInstructionsFor(null)(DEFAULT_GATEWAY_URL, "req-1"),
    ]) {
      expect(instructions.command).toBe("openclaw devices approve req-1");
      expect(instructions.note).toMatch(
        /^On the computer running OpenClaw, open .*, go to Settings › Devices and approve this device\. If that page asks to approve the browser first, or that computer has no browser, run this there instead\. Add --profile <name> after openclaw if the gateway doesn't use the default profile\.$/,
      );
    }
  });
});

describe("where a development host first tries T3 Code", () => {
  it("only its own named instance's stand-in, on a port of a named block; never T3 Code's own port", () => {
    const repo = tempDir("clawtrate-t3-repo-");
    const write = (instance: string, text: string) => {
      const dir = devRunDir(repo, instance);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "t3-code-address"), text);
    };
    write("t3a", "http://127.0.0.1:19409/mcp\n");
    expect(devT3CodeAddress(repo, "t3a")).toBe("http://127.0.0.1:19409/mcp");
    for (const text of [
      "http://127.0.0.1:3773/mcp",
      "http://localhost:19409/mcp",
      "https://127.0.0.1:19409/mcp",
      "http://127.0.0.1:19409/other",
      "http://127.0.0.1:19001/mcp",
      "http://127.0.0.1:19409/mcp?x=1",
      "not an address",
    ]) {
      write("t3b", text);
      expect(devT3CodeAddress(repo, "t3b"), text).toBeUndefined();
    }
    expect(devT3CodeAddress(repo, "t3c")).toBeUndefined();
    expect(devT3CodeAddress(repo, null)).toBeUndefined();
  });
});

describe("the host's version", () => {
  it("is the version the app runs, as it was given, never a fixed one", async () => {
    const runtime = await startHostRuntime({
      kind: "desktop",
      displayName: "Clawtrate Desktop",
      version: "0.2.7",
      dataDir: tempDir("clawtrate-runtime-"),
      devGateway: null,
      resume: false,
    });
    try {
      expect(runtime.info.version).toBe("0.2.7");
    } finally {
      runtime.client.stop();
    }
  });
});
