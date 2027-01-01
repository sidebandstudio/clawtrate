// install, keepRunning, connect, update and remove against a made-up transport: each state by its
// own cause, the order of calls, and that nothing follows a failure.
import { describe, expect, it } from "vitest";
import { connect, saysStopped } from "../src/connect.ts";
import { install } from "../src/install.ts";
import { keepRunning } from "../src/keep.ts";
import { remove } from "../src/remove.ts";
import { UPDATE_WAITS } from "../../engine/src/update.ts";
import { UPDATE_BEGUN } from "../src/scripts.ts";
import type { Answer, Looked, UpdateResult } from "../src/transport.ts";
import { update, UPDATE_TIMEOUT_MS, UPDATE_WAITING_TIMEOUT_MS } from "../src/update.ts";
import { answer, fakeTransport, lines, LOCAL_SOCKET, stopped, type Table } from "./fake.ts";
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
  UPDATE,
  UPDATE_NOW,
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
        { stdout: lines({ result: "install-failed", at: "start" }) },
        { state: "install-failed", at: "start" },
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
      lingering: "on",
      lingerCommand: null,
      phone: { host: PHONE_HOST, port: 443 },
    });
    expect(runs(transport)).toEqual([SERVICE, TUNNEL_ON]);
  });

  it("says lingering unknown, never on, when the engine did not say on or off, with the line", async () => {
    for (const lingering of ["unknown", undefined, "yes", true, "on "]) {
      const said = json({ installed: true, running: true, unit: "/x", lingering });
      expect(
        await keepRunning(fakeTransport(keepTable(said)), "box", LINUX),
        String(lingering),
      ).toEqual({
        state: "running",
        lingering: "unknown",
        lingerCommand: "sudo loginctl enable-linger sam",
        phone: null,
      });
    }
  });

  it("says not-installed on a box with no program, and turns no tunnel on", async () => {
    const transport = fakeTransport(keepTable({ code: 127, stderr: "sh: not found" }));
    expect(await keepRunning(transport, "box", LINUX)).toEqual({ state: "not-installed" });
    expect(runs(transport)).toEqual([SERVICE]);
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
        json({ installed: true, running: false, unit: "/x", refused: "port-in-use", port: 4790 }),
        { state: "port-in-use", port: 4790 },
      ],
      ...[0, 70000, "4790", 47.5, null].map((port): [Partial<Answer>, unknown] => [
        json({ installed: true, running: false, unit: "/x", refused: "port-in-use", port }),
        { state: "keep-running-failed", at: "service" },
      ]),
      [
        json({ installed: true, running: false, unit: "/x", refused: "port-in-use" }),
        { state: "keep-running-failed", at: "service" },
      ],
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

  /** A connect over streams, as on Windows. */
  const overStreams = async (
    pair?: Partial<Answer>,
    options?: Parameters<typeof connect>[2],
    run?: ReturnType<typeof fakeTransport>["run"],
  ) => {
    const transport = fakeTransport(connectTable({ stdout: RUNNING }, pair, "streams"));
    const inner = transport.run.bind(transport);
    if (run) transport.run = (...call) => (call[1] === PAIR ? run(...call) : inner(...call));
    const result = await connect(transport, "box", options);
    if (result.state !== "connected" || result.socketPath !== null) throw new Error("No streams.");
    return { transport, result };
  };

  it("#2195: over streams makes a code only when asked, a new one each time, on the same terms", async () => {
    const { transport, result } = await overStreams();
    expect(runs(transport)).toEqual([STATUS, "forward"]);
    expect(JSON.stringify(result)).not.toContain(CODE);
    expect(result.dial()).not.toBe(result.dial());
    expect(await result.pair()).toEqual({ state: "made", code: CODE, expiresAt: EXPIRES });
    expect(runs(transport)).toEqual([STATUS, "forward", PAIR]);
    expect(await result.pair()).toMatchObject({ state: "made" });
    expect(runs(transport)).toEqual([STATUS, "forward", PAIR, PAIR]);
    expect(transport.closed.count).toBe(0);
    await result.close();
    expect(transport.closed.count).toBe(1);
  });

  it("#2195: refuses a code over streams as over a socket, and leaves the forward to the caller", async () => {
    const paired = JSON.parse(PAIRED) as object;
    for (const pair of [
      json({ refused: "no-engine" }, { code: 1 }),
      json({ code: "abc", expiresAt: EXPIRES }),
      json({ code: CODE, expiresAt: "soon" }),
      json({ ...paired, port: 4791 }),
      json({ ...paired, engineId: ENGINE_ID.replace("0", "1") }),
      { code: null, timedOut: true },
    ]) {
      const { transport, result } = await overStreams(pair);
      const failed = { state: "connect-failed", at: "pair" };
      expect(await result.pair(), JSON.stringify(pair)).toEqual(failed);
      expect(transport.closed.count).toBe(0);
    }
  });

  it("#2195: a code asked for over streams hears Tailscale's check, and stops with connect's signal", async () => {
    const page = "https://login.tailscale.com/a/0example1";
    const said: (string | null)[] = [];
    const checked = await overStreams(
      undefined,
      { onCheck: (link) => said.push(link) },
      async (_name, _command, { onCheck }) => {
        onCheck?.(page);
        return answer({ stdout: PAIRED });
      },
    );
    said.length = 0;
    expect(await checked.result.pair()).toMatchObject({ state: "made" });
    expect(said).toEqual([page, null]);

    const stop = new AbortController();
    const stopping = await overStreams(
      undefined,
      { signal: stop.signal },
      (_name, _command, { signal }) =>
        new Promise((_, reject) => {
          signal!.addEventListener("abort", () => reject(signal!.reason));
          stop.abort(new Error("aborted"));
        }),
    );
    await expect(stopping.result.pair()).rejects.toThrow("aborted");
    expect(stopping.transport.closed.count).toBe(0);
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

  it("#4124: makes no code for a caller that has one", async () => {
    const transport = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
    expect(await connect(transport, "box", { code: false })).toMatchObject({
      state: "connected",
      socketPath: LOCAL_SOCKET,
      engineId: ENGINE_ID,
      code: "",
    });
    expect(runs(transport)).toEqual([STATUS, "forward"]);
  });

  it("says not-running when the engine does not answer, and does nothing more", async () => {
    for (const status of [
      json({ running: false, home: "/srv/sam/.clawtrate-engine" }, { code: 1 }),
      json({ refused: "no-engine" }, { code: 1 }),
    ]) {
      const transport = fakeTransport(connectTable(status));
      expect(await connect(transport, "box")).toEqual({ state: "not-running" });
      expect(runs(transport)).toEqual([STATUS]);
    }
  });

  it("#5484: says that no engine runs only where status itself does, by the same line, and dials nothing", async () => {
    const no = { running: false, home: "/srv/sam/.clawtrate-engine" };
    for (const [status, says] of [
      [json(no, { code: 1 }), true],
      [json({ ...no, service: "stopped" }, { code: 1 }), true],
      [json({ ...no, starting: true }, { code: 1 }), false],
      [json({ refused: "failed" }, { code: 1 }), false],
      [json({ running: true, port: 4790, engineId: ENGINE_ID }), false],
      [{ stdout: "Welcome\n", code: 1 }, false],
      [{ code: 127 }, false],
      // SSH doesn't get in, or is cut.
      [json(no, { code: 255 }), false],
      [json(no, { code: null }), false],
      [json(no, { code: 1, timedOut: true }), false],
    ] as const) {
      const transport = fakeTransport(connectTable(status));
      expect(await saysStopped(transport, "box"), JSON.stringify(status)).toBe(says);
      expect(runs(transport)).toEqual([STATUS]);
    }
  });

  it("#5907: an engine that doesn't answer while its update goes on is not said to have stopped", async () => {
    const no = { running: false, home: "/srv/sam/.clawtrate-engine" };
    const update = { from: "0.2.60", to: "1.4.0" };
    for (const [lastUpdate, says] of [
      [{ ...update, result: "running" }, false],
      [{ result: "running" }, false],
      [{ ...update, result: "updated" }, true],
      // One that was killed: `status` says "running" only of a run that lives.
      [{ ...update, result: "unfinished" }, true],
      [{ ...update, result: "cut-off" }, true],
      [null, true],
    ] as const) {
      const transport = fakeTransport(connectTable(json({ ...no, lastUpdate }, { code: 1 })));
      expect(await saysStopped(transport, "box"), JSON.stringify(lastUpdate)).toBe(says);
    }
  });

  it("says not-installed on a box with no engine at all, and does nothing more", async () => {
    const transport = fakeTransport(connectTable({ code: 127, stderr: "sh: not found" }));
    expect(await connect(transport, "box")).toEqual({ state: "not-installed" });
    expect(runs(transport)).toEqual([STATUS]);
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

  it("never hands on a forward that ended during the pairing command or just after it", async () => {
    // During: the forward ends while the command still runs, and `connect` answers without waiting
    // for it; the code the command makes after that is dropped.
    for (const how of ["end", "fail"] as const) {
      const transport = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
      const run = transport.run.bind(transport);
      let finish = (_answered: Answer): void => {};
      transport.run = (name, command, options) => {
        if (command !== PAIR) return run(name, command, options);
        if (how === "end") transport.ending.end({ code: 255 });
        else transport.ending.fail(new Error("the forward's process failed"));
        return new Promise((resolve) => {
          finish = resolve;
        });
      };
      const result = await connect(transport, "box");
      finish(answer({ stdout: `${PAIRED}\n` }));
      expect(result, how).toEqual({ state: "connect-failed", at: "forward" });
      expect(transport.closed.count).toBe(1);
      expect(JSON.stringify(result)).not.toContain(CODE);
    }

    // Just after: the command has answered with a good code, and the forward ends before the answer
    // is read.
    for (const how of ["end", "fail"] as const) {
      const transport = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
      const run = transport.run.bind(transport);
      transport.run = (name, command, options) => {
        if (command !== PAIR) return run(name, command, options);
        const answered = Promise.resolve(answer({ stdout: `${PAIRED}\n` }));
        void answered.then(() =>
          how === "end"
            ? transport.ending.end({ code: 255 })
            : transport.ending.fail(new Error("the forward's process failed")),
        );
        return answered;
      };
      const result = await connect(transport, "box");
      expect(result, how).toEqual({ state: "connect-failed", at: "forward" });
      expect(transport.closed.count).toBe(1);
    }
  });

  it("F-716: clears a check as soon as its call comes back whole, before its answer is read", async () => {
    const PAGE = "https://login.tailscale.com/a/0example1";
    /** What `onCheck` heard when only `asking`'s call asks for a check. */
    const heard = async (table: Table, asking: string) => {
      const transport = fakeTransport(table);
      const run = transport.run.bind(transport);
      transport.run = (name, command, options) => {
        if (command === asking) options.onCheck?.(PAGE);
        return run(name, command, options);
      };
      const said: (string | null)[] = [];
      const result = await connect(transport, "box", { onCheck: (page) => said.push(page) });
      return { result, said };
    };
    // Approved, and the engine there doesn't run.
    const stopped = await heard(connectTable(json({ running: false }, { code: 1 })), STATUS);
    expect(stopped).toEqual({ result: { state: "not-running" }, said: [PAGE, null] });
    // Approved, and pairing refused or answered with no code.
    for (const pair of [{ code: 1, stdout: "" }, json({ code: "nope" })]) {
      const refused = await heard(connectTable({ stdout: `${RUNNING}\n` }, pair), PAIR);
      expect(refused.result).toEqual({ state: "connect-failed", at: "pair" });
      expect(refused.said.slice(-2)).toEqual([PAGE, null]);
    }
    // Never answered: the check stands.
    const timedOut = await heard(connectTable({ code: null, timedOut: true }), STATUS);
    expect(timedOut.said).toEqual([PAGE]);
  });

  it("F-716: stops a pairing command left running when the forward ends", async () => {
    const transport = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
    const run = transport.run.bind(transport);
    let stopped = false;
    transport.run = (name, command, options) => {
      if (command !== PAIR) return run(name, command, options);
      transport.ending.end({ code: 255 });
      return new Promise((_, reject) =>
        options.signal?.addEventListener("abort", () => {
          stopped = true;
          reject(options.signal?.reason);
        }),
      );
    };
    expect(await connect(transport, "box")).toEqual({ state: "connect-failed", at: "forward" });
    expect(stopped).toBe(true);
  });

  it("runs no pairing command for a forward that had already ended when it was held", async () => {
    for (const how of ["end", "fail"] as const) {
      const transport = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
      const forward = transport.forward.bind(transport);
      transport.forward = async (name, remotePort, options) => {
        const made = await forward(name, remotePort, options);
        if (how === "end") transport.ending.end({ code: 255 });
        else transport.ending.fail(new Error("the forward's process failed"));
        return made;
      };
      expect(await connect(transport, "box"), how).toEqual({
        state: "connect-failed",
        at: "forward",
      });
      expect(runs(transport)).toEqual([STATUS, "forward"]);
      expect(transport.closed.count).toBe(1);
    }
  });

  it("leaves no rejection unhandled when the forward's end rejects", async () => {
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", listen);
    try {
      const transport = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
      const run = transport.run.bind(transport);
      transport.run = (name, command, options) => {
        if (command === PAIR) transport.ending.fail(new Error("the forward's process failed"));
        return run(name, command, options);
      };
      expect(await connect(transport, "box")).toEqual({ state: "connect-failed", at: "forward" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", listen);
    }
  });

  it("checks an abort itself: at the start, as the forward is held, and after the code", async () => {
    const reason = new Error("aborted");

    // Already aborted: nothing is called at all.
    const early = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
    await expect(connect(early, "box", { signal: stopped(reason) })).rejects.toBe(reason);
    expect(early.calls).toEqual([]);

    // Aborted as the forward resolves: no code is asked for, and the forward is closed.
    const atForward = new AbortController();
    const held = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
    const forward = held.forward.bind(held);
    held.forward = async (name, remotePort, options) => {
      const made = await forward(name, remotePort, options);
      atForward.abort(reason);
      return made;
    };
    await expect(connect(held, "box", { signal: atForward.signal })).rejects.toBe(reason);
    expect(runs(held)).toEqual([STATUS, "forward"]);
    expect(held.closed.count).toBe(1);

    // Aborted a moment later, by a caller that has a code: the forward is closed all the same.
    const afterForward = new AbortController();
    const given = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
    const forwards = given.forward.bind(given);
    given.forward = async (name, remotePort, options) => {
      const made = await forwards(name, remotePort, options);
      // As that is awaited, and then once more before it is handed on.
      void Promise.resolve().then(() => queueMicrotask(() => afterForward.abort(reason)));
      return made;
    };
    const kept = connect(given, "box", { signal: afterForward.signal, code: false });
    await expect(kept).rejects.toBe(reason);
    expect(given.closed.count).toBe(1);

    // Aborted just after the pairing command answered with a good code: never connected.
    const afterPair = new AbortController();
    const paired = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }));
    const run = paired.run.bind(paired);
    paired.run = async (name, command, options) => {
      const answered = await run(name, command, options);
      if (command === PAIR) afterPair.abort(reason);
      return answered;
    };
    await expect(connect(paired, "box", { signal: afterPair.signal })).rejects.toBe(reason);
    expect(runs(paired)).toEqual([STATUS, "forward", PAIR]);
    expect(paired.closed.count).toBe(1);
  });

  it("refuses a socket path with a dot, a double dot, an empty part, a trailing slash or a colon", async () => {
    for (const socketPath of [
      "/made-up/../engine.sock",
      "/made-up/./engine.sock",
      "/made-up//engine.sock",
      "/made-up/forwards/",
      "/",
      "/..",
      "/made-up/a:4790:engine.sock",
    ]) {
      const transport = fakeTransport(
        connectTable({ stdout: `${RUNNING}\n` }, undefined, { socketPath }),
      );
      expect(await connect(transport, "box"), socketPath).toEqual({
        state: "connect-failed",
        at: "forward",
      });
      expect(transport.closed.count).toBe(1);
      expect(runs(transport)).toEqual([STATUS, "forward"]);
    }
    expect(
      await connect(
        fakeTransport(
          connectTable({ stdout: `${RUNNING}\n` }, undefined, {
            socketPath: "/made-up/a.b/..engine.sock",
          }),
        ),
        "box",
      ),
    ).toMatchObject({ state: "connected" });
  });

  it("refuses a code from an engine that is not the one status said, or does not say which", async () => {
    const made = { code: CODE, expiresAt: EXPIRES };
    const other = "1c8d5f3a-0b2e-4d4c-9f6a-7b8c9d0e1f2a";
    for (const reply of [
      made,
      { ...made, port: 4790 },
      { ...made, engineId: ENGINE_ID },
      { ...made, port: "4790", engineId: ENGINE_ID },
      { ...made, port: 0, engineId: ENGINE_ID },
      { ...made, port: 70000, engineId: ENGINE_ID },
      { ...made, port: 4790.5, engineId: ENGINE_ID },
      { ...made, port: 4790, engineId: ENGINE_ID.toUpperCase() },
      { ...made, port: 4790, engineId: "../../x" },
      { ...made, port: 4791, engineId: ENGINE_ID },
      { ...made, port: 4790, engineId: other },
    ]) {
      const transport = fakeTransport(connectTable({ stdout: `${RUNNING}\n` }, json(reply)));
      const result = await connect(transport, "box");
      expect(result, JSON.stringify(reply)).toEqual({ state: "connect-failed", at: "pair" });
      expect(transport.closed.count).toBe(1);
      expect(JSON.stringify(result)).not.toContain(CODE);
    }
  });

  it("#4551: hands on the engine's key as pair says it, and refuses one no engine writes", async () => {
    const made = { code: CODE, expiresAt: EXPIRES, port: 4790, engineId: ENGINE_ID };
    const key = "A".repeat(43);
    const told = async (reply: object) =>
      connect(
        fakeTransport(connectTable({ stdout: `${RUNNING}\n` }, json({ ...made, ...reply }))),
        "box",
      );
    expect(await told({ key })).toMatchObject({ state: "connected", code: CODE, key });
    expect(await told({})).not.toHaveProperty("key");
    for (const malformed of ["", "short", `${key}A`, 7, null])
      expect(await told({ key: malformed })).toEqual({ state: "connect-failed", at: "pair" });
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
  /** What the engine's own update prints there, once this connection got there. */
  const said = (value: unknown, more: Partial<Answer> = {}): Partial<Answer> => ({
    stdout: `Welcome to box\n${UPDATE_BEGUN}\n${JSON.stringify(value)}\n`,
    ...more,
  });
  const updated = said({ updated: true, from: "0.2.60", to: "1.4.0" });
  const asked = (run: Table["run"]) => fakeTransport({ run: run! });

  it("#5412: runs the engine's own update there, which waits for nobody, and says from what to what", async () => {
    const transport = asked({ [UPDATE_NOW]: updated });
    expect(await update(transport, "box", { now: true })).toEqual({
      state: "updated",
      from: "0.2.60",
      to: "1.4.0",
    });
    expect(runs(transport)).toEqual([UPDATE_NOW]);
    // Longer than its own waits together, the way back included.
    const { feed, download, unpack, codesign, version, up, start, settle } = UPDATE_WAITS;
    const own = 2 * feed + download + unpack + codesign + version + 2 * (up + start + settle);
    expect(UPDATE_TIMEOUT_MS).toBeGreaterThan(own);
    expect(transport.calls[0]?.args[2]).toMatchObject({ timeoutMs: UPDATE_TIMEOUT_MS });
  });

  it("#5412: without --now runs the update as it is, and gives it time to wait for the turns at work", async () => {
    const transport = asked({ [UPDATE]: updated });
    expect(await update(transport, "box", { now: false })).toMatchObject({ state: "updated" });
    expect(runs(transport)).toEqual([UPDATE]);
    expect(UPDATE_WAITING_TIMEOUT_MS).toBeGreaterThan(UPDATE_TIMEOUT_MS + UPDATE_WAITS.turns);
    expect(transport.calls[0]?.args[2]).toMatchObject({ timeoutMs: UPDATE_WAITING_TIMEOUT_MS });
  });

  it("#5412: asks an engine from before --now again without it, and only that one", async () => {
    const older = asked({
      [UPDATE_NOW]: said({ refused: "usage" }, { code: 2 }),
      [UPDATE]: updated,
    });
    expect(await update(older, "box", { now: true })).toMatchObject({
      state: "updated",
      to: "1.4.0",
    });
    expect(runs(older)).toEqual([UPDATE_NOW, UPDATE]);
    const busy = asked({ [UPDATE_NOW]: said({ refused: "busy" }, { code: 1 }) });
    expect(await update(busy, "box", { now: true })).toEqual({ state: "refused", reason: "busy" });
    expect(runs(busy)).toEqual([UPDATE_NOW]);
  });

  it("#5412: tells how it ended: nothing newer, refused, ended early, cut off, or never begun", async () => {
    const cases: [Partial<Answer>, UpdateResult][] = [
      [said({ updated: false, current: "1.4.0" }), { state: "current", version: "1.4.0" }],
      [
        said({ refused: "no-room", missing: 1_600_000_000 }, { code: 1 }),
        { state: "refused", reason: "no-room", missing: 1_600_000_000 },
      ],
      [
        said({ refused: "no-room", missing: "2 GB" }, { code: 1 }),
        { state: "refused", reason: "no-room" },
      ],
      // #8386: with what is needed and what is free, from an engine that says it.
      [
        said({ refused: "no-room", missing: 1, room: { needed: 3, free: 2 } }, { code: 1 }),
        { state: "refused", reason: "no-room", missing: 1, room: { needed: 3, free: 2 } },
      ],
      [
        said({ refused: "no-room", missing: 1, room: { needed: "3 GB" } }, { code: 1 }),
        { state: "refused", reason: "no-room", missing: 1 },
      ],
      [{ stdout: `${UPDATE_BEGUN}\n`, code: 1 }, { state: "cut-off" }],
      [said({ refused: "Run this: rm" }, { code: 1 }), { state: "cut-off" }],
      [said({ updated: true, from: "0.2.60", to: "$(reboot)" }), { state: "cut-off" }],
      // It began there, and the connection went: it may still be under way.
      [{ stdout: `${UPDATE_BEGUN}\n`, code: 255 }, { state: "no-answer" }],
      [{ stdout: `${UPDATE_BEGUN}\n`, code: null, timedOut: true }, { state: "no-answer" }],
      // SSH never got there, whatever else it says.
      [{ code: 255, stderr: "Permission denied" }, { state: "not-reached" }],
      [{ code: null, timedOut: true }, { state: "not-reached" }],
      [{ ...updated, code: 127 }, { state: "not-installed" }],
    ];
    for (const [answer, result] of cases)
      expect(
        await update(asked({ [UPDATE_NOW]: answer }), "box", { now: true }),
        JSON.stringify(answer),
      ).toEqual(result);
  });

  it("#5412: runs nothing for a name that isn't one", async () => {
    const transport = fakeTransport({});
    expect(await update(transport, "-oProxyCommand=x", { now: true })).toEqual({
      state: "bad-name",
    });
    expect(transport.calls).toEqual([]);
  });
});

describe("remove", () => {
  const expectedEngine = { engineId: ENGINE_ID, running: true };
  /** The script read no lingering: a Mac has none. */
  const REMOVED_ON_A_MAC = { state: "removed", lingering: null, lingerOffCommand: null };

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
    expect(await remove(transport, "box", expectedEngine)).toEqual(REMOVED_ON_A_MAC);
    expect(runs(transport)).toEqual([TUNNEL_OFF, UNINSTALL, STATUS, REMOVE]);
  });

  it("#8543: removal reports lingering without offering to turn it off for other programs", async () => {
    const uninstalled = json({ installed: false, unit: "/x", removed: true });
    const cases: [Record<string, string>, unknown][] = [
      [
        { user: "sam", linger: "on" },
        { lingering: "on", lingerOffCommand: null },
      ],
      [
        { user: "sam", linger: "off" },
        { lingering: "off", lingerOffCommand: null },
      ],
      [
        { user: "sam", linger: "unknown" },
        { lingering: "unknown", lingerOffCommand: null },
      ],
      [
        { user: "sam", linger: "yes" },
        { lingering: "unknown", lingerOffCommand: null },
      ],
      // `on` with a user that fails its pattern: the account is unknown.
      [
        { user: "sam;reboot", linger: "on" },
        { lingering: "unknown", lingerOffCommand: null },
      ],
      [{ linger: "on" }, { lingering: "unknown", lingerOffCommand: null }],
    ];
    for (const [said, expected] of cases) {
      const script = { stdout: lines({ ...said, result: "removed" }) };
      expect(
        await remove(fakeTransport(removeTable(uninstalled, script)), "box", expectedEngine),
        JSON.stringify(said),
      ).toEqual({ state: "removed", ...(expected as object) });
    }
  });

  it("#7862: stops when the program disappears or refuses to uninstall", async () => {
    expect(await remove(fakeTransport(removeTable({ code: 127 })), "box", expectedEngine)).toEqual({
      state: "installation-unverified",
    });
    const refused = fakeTransport(removeTable(json({ refused: "unit-not-ours" }, { code: 1 })));
    expect(await remove(refused, "box", expectedEngine)).toEqual({
      state: "remove-failed",
      at: "service",
    });
    expect(runs(refused)).toEqual([TUNNEL_OFF, UNINSTALL]);
  });

  it("#4227: says no answer came when ssh couldn't reach the box, never that its service stayed", async () => {
    for (const uninstall of [
      { code: 255, stderr: "ssh: connect to host box.example port 22: Connection refused\n" },
      { code: null, timedOut: true },
    ]) {
      const away = fakeTransport(removeTable(uninstall));
      expect(await remove(away, "box", expectedEngine)).toEqual({
        state: "remove-failed",
        at: "no-answer",
      });
      expect(runs(away)).toEqual([TUNNEL_OFF, UNINSTALL]);
    }
  });

  it("#4269: says the box wasn't reached when ssh fails at the first call, and tries nothing more", async () => {
    const table = removeTable(json({ installed: false }));
    const failed = {
      code: 255,
      stderr: "ssh: connect to host box.example port 22: Connection refused\n",
    };
    const away = fakeTransport({ ...table, run: { ...table.run, [TUNNEL_OFF]: failed } });
    expect(await remove(away, "box", expectedEngine)).toEqual({
      state: "remove-failed",
      at: "reach",
    });
    expect(runs(away)).toEqual([TUNNEL_OFF]);
  });

  it("removes nothing while an engine still answers after its service is gone", async () => {
    const uninstalled = json({ installed: false, unit: "/x", removed: true });
    const running = fakeTransport(removeTable(uninstalled, undefined, { stdout: `${RUNNING}\n` }));
    expect(await remove(running, "box", expectedEngine)).toEqual({
      state: "remove-failed",
      at: "running",
    });
    expect(runs(running)).toEqual([TUNNEL_OFF, UNINSTALL, STATUS]);
    for (const status of [{ stdout: "garbage\n" }, { code: null, timedOut: true }]) {
      const unsure = fakeTransport(removeTable(uninstalled, undefined, status));
      expect(await remove(unsure, "box", expectedEngine)).toEqual({
        state: "remove-failed",
        at: "no-answer",
      });
      expect(runs(unsure)).toEqual([TUNNEL_OFF, UNINSTALL, STATUS]);
    }
    // The program disappeared between service removal and the last check.
    const gone = fakeTransport(removeTable(uninstalled, undefined, { code: 127 }));
    expect(await remove(gone, "box", expectedEngine)).toEqual({
      state: "remove-failed",
      at: "program",
    });
    expect(runs(gone)).toEqual([TUNNEL_OFF, UNINSTALL, STATUS]);
  });

  it("reads the script's own failure, and nothing it did not say", async () => {
    const uninstalled = json({ installed: false, unit: "/x", removed: false });
    expect(
      await remove(
        fakeTransport(
          removeTable(uninstalled, { stdout: lines({ result: "remove-failed", at: "program" }) }),
        ),
        "box",
        expectedEngine,
      ),
    ).toEqual({ state: "remove-failed", at: "program" });
    expect(
      await remove(
        fakeTransport(removeTable(uninstalled, { stdout: "result=3:removed\n" })),
        "box",
        expectedEngine,
      ),
    ).toEqual({ state: "remove-failed", at: "no-answer" });
  });
});
