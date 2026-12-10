// install, keepRunning, connect, update and remove against a made-up transport: each state by its
// own cause, the order of calls, and that nothing follows a failure.
import { describe, expect, it } from "vitest";
import { connect } from "../src/connect.ts";
import { install } from "../src/install.ts";
import { keepRunning } from "../src/keep.ts";
import { remove } from "../src/remove.ts";
import type { Answer, Looked } from "../src/transport.ts";
import { update } from "../src/update.ts";
import { fakeTransport, lines, LOCAL_SOCKET, type Table } from "./fake.ts";
import {
  CODE,
  ENGINE_ID,
  EXPIRES,
  INSTALL_LINUX,
  LINUX,
  MAC,
  PAIR,
  PAIRED,
  PHONE_HOST,
  PKG,
  REMOVE,
  RUNNING,
  SERVICE,
  SHA,
  STATUS,
  TUNNEL_OFF,
  TUNNEL_ON,
  UNINSTALL,
} from "./fixtures.ts";

const json = (value: unknown, more: Partial<Answer> = {}): Partial<Answer> => ({
  stdout: `${JSON.stringify(value)}\n`,
  ...more,
});
const runs = (transport: ReturnType<typeof fakeTransport>) =>
  transport.calls.map((call) => (call.method === "run" ? call.args[1] : call.method));

describe("install", () => {
  it("runs the one script with the package's checked values and the look's home", async () => {
    const transport = fakeTransport({
      run: { [INSTALL_LINUX]: { stdout: lines({ result: "installed" }) } },
    });
    expect(await install(transport, "box", LINUX, PKG)).toEqual({
      state: "installed",
      version: "1.4.0",
    });
    expect(runs(transport)).toEqual([INSTALL_LINUX]);
    expect(transport.calls[0]?.args[0]).toBe("box");
  });

  it("refuses a package that fails a check, before anything runs", async () => {
    const file = PKG.files["linux-x64"]!;
    for (const pkg of [
      null,
      undefined,
      {},
      { ...PKG, version: "1.4" },
      { ...PKG, version: "1.4.0; reboot" },
      { ...PKG, files: [] },
      { ...PKG, files: { "linux-x64": { ...file, url: "http://downloads.example/a.tar.gz" } } },
      { ...PKG, files: { "linux-x64": { ...file, url: "https://downloads.example/a'b.tar.gz" } } },
      {
        ...PKG,
        files: { "linux-x64": { ...file, url: "https://downloads.example/a.tar.gz?x=$(y)" } },
      },
      {
        ...PKG,
        files: {
          "linux-x64": {
            ...file,
            url: `https://${["user", "downloads.example"].join("@")}/a.tar.gz`,
          },
        },
      },
      { ...PKG, files: { "linux-x64": { ...file, size: 1.5 } } },
      { ...PKG, files: { "linux-x64": { ...file, size: 0 } } },
      { ...PKG, files: { "linux-x64": { ...file, size: 512 * 1024 * 1024 } } },
      { ...PKG, files: { "linux-x64": { ...file, size: "1000" } } },
      { ...PKG, files: { "linux-x64": { ...file, sha256: SHA.toUpperCase() } } },
      { ...PKG, files: { "linux-x64": { ...file, sha256: SHA.slice(1) } } },
      { ...PKG, files: { "windows-x64": file } },
    ]) {
      const transport = fakeTransport({});
      expect(await install(transport, "box", LINUX, pkg), JSON.stringify(pkg)).toEqual({
        state: "no-package",
      });
      expect(transport.calls).toEqual([]);
    }
  });

  it("says unsupported-system when the package has no file for the box, and runs nothing", async () => {
    const transport = fakeTransport({});
    expect(await install(transport, "box", { ...LINUX, arch: "arm64" }, PKG)).toEqual({
      state: "unsupported-system",
    });
    expect(transport.calls).toEqual([]);
  });

  it("believes a box with the same version only for nothing to download", async () => {
    const transport = fakeTransport({});
    const there = {
      ...LINUX,
      state: "installed" as const,
      engine: { version: "1.4.0", running: true },
    };
    expect(await install(transport, "box", there, PKG)).toEqual({
      state: "installed",
      version: "1.4.0",
    });
    expect(transport.calls).toEqual([]);
  });

  it("refuses a look that is not one of a usable box", async () => {
    for (const looked of [
      { ...LINUX, home: "/srv/sam'; reboot" },
      { ...LINUX, user: "a b" },
      { ...LINUX, state: "windows" },
      { ...LINUX, system: "freebsd" },
    ] as Looked[]) {
      const transport = fakeTransport({});
      expect(await install(transport, "box", looked, PKG)).toEqual({
        state: "install-failed",
        at: "look",
      });
      expect(transport.calls).toEqual([]);
    }
  });

  it("reads each of the script's results, and nothing it did not say", async () => {
    const cases: [Partial<Answer>, unknown][] = [
      [{ stdout: lines({ result: "no-download" }) }, { state: "no-download" }],
      [{ stdout: lines({ result: "checksum-mismatch" }) }, { state: "checksum-mismatch" }],
      [
        { stdout: lines({ result: "install-failed", at: "version" }) },
        { state: "install-failed", at: "version" },
      ],
      [
        { stdout: lines({ result: "install-failed", at: "somewhere" }) },
        { state: "install-failed", at: "no-answer" },
      ],
      [{ stdout: "result=3:installed\n" }, { state: "install-failed", at: "no-answer" }],
      [
        { stdout: `${lines({ result: "installed" })}${lines({ result: "installed" })}` },
        { state: "install-failed", at: "no-answer" },
      ],
      [
        { stdout: lines({ result: "installed" }), cut: true, code: null },
        { state: "install-failed", at: "no-answer" },
      ],
      [
        { timedOut: true, code: null },
        { state: "install-failed", at: "no-answer" },
      ],
      [
        { code: 255, stdout: lines({ result: "installed" }) },
        { state: "install-failed", at: "no-answer" },
      ],
    ];
    for (const [run, state] of cases) {
      expect(
        await install(fakeTransport({ run: { [INSTALL_LINUX]: run } }), "box", LINUX, PKG),
        JSON.stringify(run),
      ).toEqual(state);
    }
  });
});

describe("keepRunning", () => {
  const keepTable = (
    service: Partial<Answer>,
    tunnel: Partial<Answer> = json({ on: false }),
  ): Table => ({
    run: { [SERVICE]: service, [TUNNEL_ON]: tunnel },
  });

  it("installs the service through the login shell, then turns the tunnel on for the phone", async () => {
    const transport = fakeTransport(
      keepTable(
        {
          stdout: `Welcome to the box\n${JSON.stringify({ installed: true, running: true, unit: "/x", lingering: "on" })}\n`,
        },
        json({ on: true, host: PHONE_HOST, port: 443, extra: "ignored" }),
      ),
    );
    expect(await keepRunning(transport, "box", LINUX)).toEqual({
      state: "running",
      lingering: null,
      lingerCommand: null,
      phone: { host: PHONE_HOST, port: 443 },
    });
    expect(runs(transport)).toEqual([SERVICE, TUNNEL_ON]);
  });

  it("gives the linger line, built from the look's user, when lingering is off on Linux", async () => {
    const said = json({
      installed: true,
      running: true,
      unit: "/x",
      lingering: "off",
      lingerCommand: "rm -rf ~",
    });
    expect(await keepRunning(fakeTransport(keepTable(said)), "box", LINUX)).toEqual({
      state: "running",
      lingering: "off",
      lingerCommand: "sudo loginctl enable-linger sam",
      phone: null,
    });
    expect(await keepRunning(fakeTransport(keepTable(said)), "box", MAC)).toMatchObject({
      lingering: null,
      lingerCommand: null,
    });
  });

  it("says a refusal's fixed state, and turns no tunnel on after one", async () => {
    const cases: [Partial<Answer>, unknown][] = [
      [json({ refused: "no-session" }, { code: 1 }), { state: "no-session" }],
      [json({ refused: "root" }, { code: 1 }), { state: "root" }],
      [
        json({ refused: "unit-not-ours" }, { code: 1 }),
        { state: "keep-running-failed", at: "service" },
      ],
      [
        json({ installed: true, running: false, unit: "/x" }),
        { state: "keep-running-failed", at: "not-running" },
      ],
      [{ stdout: "not json\n" }, { state: "keep-running-failed", at: "no-answer" }],
      [
        { code: 255, stderr: "Permission denied" },
        { state: "keep-running-failed", at: "no-answer" },
      ],
      [
        { timedOut: true, code: null },
        { state: "keep-running-failed", at: "no-answer" },
      ],
    ];
    for (const [service, state] of cases) {
      const transport = fakeTransport(keepTable(service));
      expect(await keepRunning(transport, "box", LINUX), JSON.stringify(service)).toEqual(state);
      expect(runs(transport)).toEqual([SERVICE]);
    }
  });

  it("gives no phone for a tunnel refused, a host not a Tailscale name, or a port not the tunnel's", async () => {
    const good = json({ installed: true, running: true, unit: "/x" });
    for (const tunnel of [
      json({ refused: "tunnel" }, { code: 1 }),
      json({ on: true, host: "box;reboot", port: 443 }),
      json({ on: true, host: PHONE_HOST, port: 70000 }),
      json({ on: true, host: PHONE_HOST, port: "443" }),
      json({ on: true, host: PHONE_HOST, port: 22 }),
      json({ on: true, host: ["192", "0", "2", "1"].join("."), port: 443 }),
      json({ on: true, host: "localhost", port: 443 }),
      json({ on: true, host: "router.home.example", port: 443 }),
      json({ on: true, host: `${PHONE_HOST}.example`, port: 443 }),
      json({ on: true, host: `box.${["evilts", "net"].join(".")}`, port: 443 }),
      { stdout: `{"on":true,"host":"${"x".repeat(5000)}","port":443}\n` },
    ]) {
      expect(await keepRunning(fakeTransport(keepTable(good, tunnel)), "box", LINUX)).toMatchObject(
        { state: "running", phone: null },
      );
    }
  });
});

describe("connect", () => {
  const connectTable = (
    status: Partial<Answer>,
    pair: Partial<Answer> = { stdout: `${PAIRED}\n` },
    forward: Table["forward"] = "held",
  ): Table => ({
    run: { [STATUS]: status, [PAIR]: pair },
    forward,
  });

  it("checks the engine runs, holds a forward to its port, then makes a code", async () => {
    const transport = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
    const result = await connect(transport, "box");
    expect(result).toMatchObject({
      state: "connected",
      socketPath: LOCAL_SOCKET,
      enginePort: 4790,
      code: CODE,
      expiresAt: EXPIRES,
      engineId: ENGINE_ID,
      version: "1.4.0",
    });
    expect(runs(transport)).toEqual([STATUS, "forward", PAIR]);
    expect(transport.calls[1]?.args.slice(0, 2)).toEqual(["box", 4790]);
  });

  it("says not-running when the engine does not answer, and does nothing more", async () => {
    for (const status of [
      json({ running: false, home: "/srv/sam/.clawtrate-engine" }, { code: 1 }),
      json({ refused: "no-engine" }, { code: 1 }),
      { code: 127, stderr: "sh: not found" },
    ]) {
      const transport = fakeTransport(connectTable(status));
      expect(await connect(transport, "box")).toEqual({ state: "not-running" });
      expect(runs(transport)).toEqual([STATUS]);
    }
  });

  it("fails at status on a port or id that fails its pattern", async () => {
    for (const change of [
      { port: 0 },
      { port: "4790" },
      { engineId: "../../x" },
      { engineId: ENGINE_ID.toUpperCase() },
    ]) {
      const status = { stdout: `${JSON.stringify({ ...JSON.parse(RUNNING), ...change })}\n` };
      const transport = fakeTransport(connectTable(status));
      expect(await connect(transport, "box")).toEqual({ state: "connect-failed", at: "status" });
      expect(runs(transport)).toEqual([STATUS]);
    }
  });

  it("makes no code when the forward fails, and closes the forward when the code does", async () => {
    const noForward = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }, undefined, "failed"));
    expect(await connect(noForward, "box")).toEqual({ state: "connect-failed", at: "forward" });
    expect(runs(noForward)).toEqual([STATUS, "forward"]);
    for (const pair of [
      json({ refused: "no-engine" }, { code: 1 }),
      json({ code: "abc", expiresAt: EXPIRES }),
      json({ code: CODE, expiresAt: "soon" }),
      { code: null, timedOut: true },
    ]) {
      const transport = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }, pair));
      expect(await connect(transport, "box")).toEqual({ state: "connect-failed", at: "pair" });
      expect(transport.closed.count).toBe(1);
    }
  });

  it("closes the forward when the pairing command is aborted or the transport rejects", async () => {
    const stop = new AbortController();
    const aborted = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
    const run = aborted.run.bind(aborted);
    aborted.run = (name, command, options) =>
      command === PAIR
        ? new Promise((_, reject) => {
            options.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
            stop.abort();
          })
        : run(name, command, options);
    await expect(connect(aborted, "box", { signal: stop.signal })).rejects.toThrow("aborted");
    expect(aborted.closed.count).toBe(1);

    const rejecting = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
    const runAlso = rejecting.run.bind(rejecting);
    rejecting.run = (name, command, options) =>
      command === PAIR
        ? Promise.reject(new Error("the transport failed"))
        : runAlso(name, command, options);
    await expect(connect(rejecting, "box")).rejects.toThrow("the transport failed");
    expect(rejecting.closed.count).toBe(1);

    // A connected result hands the forward on: it is not closed.
    const whole = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
    expect(await connect(whole, "box")).toMatchObject({ state: "connected" });
    expect(whole.closed.count).toBe(0);
  });

  it("refuses a socket path that is not absolute, short and printable, and closes the forward", async () => {
    for (const socketPath of [
      "relative/engine.sock",
      "",
      `/${"a".repeat(100)}`,
      "/tmp/a\nb.sock",
      "/tmp/caf\u00e9.sock",
    ]) {
      const transport = fakeTransport(
        connectTable({ stdout: `${RUNNING}\n` }, undefined, { socketPath }),
      );
      expect(await connect(transport, "box"), JSON.stringify(socketPath)).toEqual({
        state: "connect-failed",
        at: "forward",
      });
      expect(transport.closed.count).toBe(1);
      expect(runs(transport)).toEqual([STATUS, "forward"]);
    }
    const longest = `/${"a".repeat(99)}`;
    expect(
      await connect(
        fakeTransport(connectTable({ stdout: `${RUNNING}\n` }, undefined, { socketPath: longest })),
        "box",
      ),
    ).toMatchObject({ state: "connected", socketPath: longest });
  });

  it("keeps a version that is not a release's out", async () => {
    const status = { stdout: `${JSON.stringify({ ...JSON.parse(RUNNING), version: "source" })}\n` };
    expect(await connect(fakeTransport(connectTable(status)), "box")).toMatchObject({
      state: "connected",
      version: null,
    });
  });
});

describe("update", () => {
  const updateTable: Table = {
    run: {
      [INSTALL_LINUX]: { stdout: lines({ result: "installed" }) },
      [SERVICE]: json({ installed: true, running: true, unit: "/x" }),
    },
  };
  const at = (version: string | null): Looked => ({
    ...LINUX,
    state: "installed",
    engine: { version, running: true },
  });

  it("installs and installs the service again when the box's engine is older", async () => {
    for (const version of ["1.3.9", "1.4.0-beta.2", null]) {
      const transport = fakeTransport(updateTable);
      expect(await update(transport, "box", at(version), PKG)).toEqual({
        state: "updated",
        version: "1.4.0",
        changed: true,
      });
      expect(runs(transport)).toEqual([INSTALL_LINUX, SERVICE]);
    }
  });

  it("does nothing when it is the same or newer", async () => {
    for (const version of ["1.4.0", "1.4.1", "2.0.0"]) {
      const transport = fakeTransport({});
      expect(await update(transport, "box", at(version), PKG)).toEqual({
        state: "updated",
        version,
        changed: false,
      });
      expect(transport.calls).toEqual([]);
    }
  });

  it("stops at install's or the service's own state", async () => {
    const failing = fakeTransport({
      run: { [INSTALL_LINUX]: { stdout: lines({ result: "checksum-mismatch" }) } },
    });
    expect(await update(failing, "box", at("1.0.0"), PKG)).toEqual({ state: "checksum-mismatch" });
    expect(runs(failing)).toEqual([INSTALL_LINUX]);
    const noSession = fakeTransport({
      run: { ...updateTable.run, [SERVICE]: json({ refused: "no-session" }, { code: 1 }) },
    });
    expect(await update(noSession, "box", at("1.0.0"), PKG)).toEqual({ state: "no-session" });
    expect(await update(fakeTransport({}), "box", at("1.0.0"), { version: "x" })).toEqual({
      state: "no-package",
    });
  });
});

describe("remove", () => {
  const removeTable = (
    uninstall: Partial<Answer>,
    script: Partial<Answer> = { stdout: lines({ result: "removed" }) },
    status: Partial<Answer> = json(
      { running: false, home: "/srv/sam/.clawtrate-engine" },
      { code: 1 },
    ),
  ): Table => ({
    run: {
      [TUNNEL_OFF]: { code: 1, stderr: "No engine is running" },
      [UNINSTALL]: uninstall,
      [STATUS]: status,
      [REMOVE]: script,
    },
  });

  it("turns the tunnel off, uninstalls the service, then removes the program", async () => {
    const transport = fakeTransport(
      removeTable(json({ installed: false, unit: "/x", removed: true })),
    );
    expect(await remove(transport, "box")).toEqual({ state: "removed" });
    expect(runs(transport)).toEqual([TUNNEL_OFF, UNINSTALL, STATUS, REMOVE]);
  });

  it("goes on when no program is there to uninstall, and stops on a refusal", async () => {
    expect(await remove(fakeTransport(removeTable({ code: 127 })), "box")).toEqual({
      state: "removed",
    });
    const refused = fakeTransport(removeTable(json({ refused: "unit-not-ours" }, { code: 1 })));
    expect(await remove(refused, "box")).toEqual({ state: "remove-failed", at: "service" });
    expect(runs(refused)).toEqual([TUNNEL_OFF, UNINSTALL]);
  });

  it("removes nothing while an engine still answers after its service is gone", async () => {
    const uninstalled = json({ installed: false, unit: "/x", removed: true });
    const running = fakeTransport(removeTable(uninstalled, undefined, { stdout: `${RUNNING}\n` }));
    expect(await remove(running, "box")).toEqual({ state: "remove-failed", at: "running" });
    expect(runs(running)).toEqual([TUNNEL_OFF, UNINSTALL, STATUS]);
    for (const status of [{ stdout: "garbage\n" }, { code: null, timedOut: true }]) {
      const unsure = fakeTransport(removeTable(uninstalled, undefined, status));
      expect(await remove(unsure, "box")).toEqual({ state: "remove-failed", at: "no-answer" });
      expect(runs(unsure)).toEqual([TUNNEL_OFF, UNINSTALL, STATUS]);
    }
    // No program to ask: no engine runs from it.
    const gone = fakeTransport(removeTable({ code: 127 }, undefined, { code: 127 }));
    expect(await remove(gone, "box")).toEqual({ state: "removed" });
  });

  it("reads the script's own failure, and nothing it did not say", async () => {
    const uninstalled = json({ installed: false, unit: "/x", removed: false });
    expect(
      await remove(
        fakeTransport(
          removeTable(uninstalled, { stdout: lines({ result: "remove-failed", at: "program" }) }),
        ),
        "box",
      ),
    ).toEqual({ state: "remove-failed", at: "program" });
    expect(
      await remove(
        fakeTransport(removeTable(uninstalled, { stdout: "result=3:removed\n" })),
        "box",
      ),
    ).toEqual({ state: "remove-failed", at: "no-answer" });
  });
});
