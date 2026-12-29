// The SSH transport against stand-in programs (fake-programs.ts): the argument lists it starts
// them with, its limits, and the person's settings files it reads. No real `ssh`, `ssh-keygen` or
// `tailscale` runs, and the only `~/.ssh` read is the test's own.

import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import {
  ANSWER_LIMIT_BYTES,
  PEERS_LIMIT_BYTES,
  SOCKET_PATH_LIMIT,
  SSH_CHECK_OPTIONS,
  SSH_FORWARD_OPTIONS,
  SSH_KEYS_ONLY_OPTIONS,
  SSH_NEW_KEY_OPTIONS,
  SSH_QUIET_OPTIONS,
  SSH_RUN_OPTIONS,
  SSH_SAFE_OPTIONS,
} from "@clawtrate/machines";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  SETTINGS_CUT_MARK,
  SETTINGS_DEPTH_LIMIT,
  SETTINGS_FILE_LIMIT_BYTES,
  machineTalks,
  machineTransport,
} from "../../src/main/machines/transport.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { type Behaviour, fakes, installFake } from "./fake-programs.ts";

const call = { timeoutMs: 10_000 };

/** Tailscale SSH's banner while it holds the sign-in for a check, with a made-up page. */
const CHECK_PAGE = "https://login.tailscale.com/a/0example1";
const banner = (page: string) =>
  `# Tailscale SSH requires an additional check.\n# To authenticate, visit: ${page}\n`;

function setUp(
  said: { ssh?: Behaviour; tailscale?: Behaviour } = {},
  names?: string[],
  checkWaitMs?: number,
) {
  const fake = fakes(names);
  const transport = machineTransport({
    env: fake.env(said),
    home: fake.home,
    tailscaleApp: null,
    ...(checkWaitMs === undefined ? {} : { checkWaitMs }),
  });
  return { fake, transport };
}

// The child runs on a real clock. Calls use timers, forwards compare the
// current time on each socket poll. Advance only the clock each one reads.
afterEach(() => {
  vi.useRealTimers();
});

const started = (fake: ReturnType<typeof fakes>) =>
  expect.poll(() => fake.calls(), { timeout: 5_000, interval: 0 }).toHaveLength(1);

const SECOND_PAGE = "https://login.tailscale.com/a/0example2";

function signIn(kind: "run" | "forward", secondPage = false) {
  vi.useFakeTimers({ toFake: kind === "run" ? ["setTimeout", "clearTimeout"] : ["Date"] });
  const { fake, transport } = setUp(
    {
      ssh: {
        hold: banner(CHECK_PAGE),
        ...(secondPage
          ? { stderr: banner(SECOND_PAGE), hang: true }
          : { stdout: "out", listen: kind === "forward" }),
      },
    },
    undefined,
    secondPage ? 2_000 : undefined,
  );
  const heard: string[] = [];
  const options = {
    timeoutMs: secondPage ? 500 : 1_000,
    signal: AbortSignal.timeout(10_000),
    onCheck(page: string) {
      heard.push(page);
      if (heard.length === 1) {
        vi.advanceTimersByTime(secondPage ? 1_200 : 2_500);
        fake.release();
      } else {
        // The second page has only the remaining 800 ms of the first wait.
        vi.advanceTimersByTime(800);
      }
    },
  };
  return { fake, transport, heard, options };
}

describe("run", () => {
  it("starts ssh with the package's options, then --, the name and the command, with no shell", async () => {
    const { fake, transport } = setUp({ ssh: { stdout: "out", stderr: "err", code: 7 } });
    const command = `echo "$HOME"; touch 'a b' && $(id) | cat`;

    const answer = await transport.run("you@box", command, { ...call, input: "the input" });

    expect(answer).toEqual({ code: 7, stdout: "out", stderr: "err", timedOut: false, cut: false });
    expect(fake.calls()).toEqual([
      {
        program: "ssh",
        args: [
          ...SSH_SAFE_OPTIONS,
          ...SSH_QUIET_OPTIONS,
          ...SSH_RUN_OPTIONS,
          "--",
          "you@box",
          command,
        ],
        input: "the input",
      },
    ]);
  });

  it("runs nothing for a name that starts with -", async () => {
    const { fake, transport } = setUp();
    for (const answer of [
      await transport.run("-oProxyCommand=x", "true", call),
      await transport.resolve("-G", call),
      await transport.forward("-x", 18789, call),
    ]) {
      expect(JSON.stringify(answer)).toContain('"code":null');
    }
    expect(fake.calls()).toEqual([]);
  });

  it("#3699: ends the running process at the time limit and answers timedOut", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { fake, transport } = setUp({ ssh: { hang: true } });
    const running = transport.run("box", "true", {
      timeoutMs: 300,
      signal: AbortSignal.timeout(10_000),
    });
    await started(fake);
    vi.advanceTimersByTime(300);
    const answer = await running;
    expect(answer).toMatchObject({ code: null, timedOut: true, cut: false });
    expect(fake.ended()).toEqual(["ssh"]);
  });

  it("F-716: hears Tailscale's check on stderr, then waits for the person past the call's limit", async () => {
    const { fake, transport, heard, options } = signIn("run");
    const answer = await transport.run("box", "true", options);
    expect(heard).toEqual([CHECK_PAGE]);
    expect(answer).toMatchObject({ code: 0, stdout: "out", timedOut: false });
    expect(fake.ended()).toEqual([]);
    // Only a call that listens for a check lets `ssh` print the banner.
    expect(fake.calls()[0]?.args.slice(0, 2)).toEqual([...SSH_CHECK_OPTIONS]);
  });

  it("F-716: gives a check's wait once, from the first check, however many pages follow", async () => {
    const { transport, heard, options } = signIn("run", true);
    const answer = await transport.run("box", "true", options);
    expect(answer).toMatchObject({ code: null, timedOut: true });
    expect(heard).toEqual([CHECK_PAGE, SECOND_PAGE]);
  });

  it("F-716: hears a page cut between two reads only once its line has ended", async () => {
    const whole = banner(CHECK_PAGE);
    const at = whole.indexOf("0example1") + 3;
    const { transport } = setUp({
      ssh: {
        drip: [
          [0, whole.slice(0, at)],
          [400, whole.slice(at)],
        ],
      },
    });
    const heard: string[] = [];
    await transport.run("box", "true", { timeoutMs: 5_000, onCheck: (page) => heard.push(page) });
    expect(heard).toEqual([CHECK_PAGE]);
  });

  it("F-716: hears no lookalike page, and the call's own limit stands", async () => {
    const lookalike = "https://login.tailscale.com.example.invalid/a/0example1";
    const { transport } = setUp({ ssh: { stderr: banner(lookalike), hang: true } });
    const heard: string[] = [];
    const answer = await transport.run("box", "true", {
      timeoutMs: 300,
      onCheck: (page) => heard.push(page),
    });
    expect(heard).toEqual([]);
    expect(answer).toMatchObject({ code: null, timedOut: true });
  });

  it("rejects on an abort, once the process has ended", async () => {
    const { fake, transport } = setUp({ ssh: { hang: true } });
    const stop = new AbortController();
    const running = transport.run("box", "true", { timeoutMs: 10_000, signal: stop.signal });
    await started(fake);
    stop.abort(new Error("stopped"));
    await expect(running).rejects.toThrow("stopped");
    expect(fake.ended()).toEqual(["ssh"]);
    await expect(transport.run("box", "true", { ...call, signal: stop.signal })).rejects.toThrow();
  });

  it.each(["run", "forward"] as const)(
    "#3873: a stop made as a check's page is heard ends the %s, once the process has ended",
    async (kind) => {
      const { fake, transport } = setUp({ ssh: { stderr: banner(CHECK_PAGE), hang: true } });
      const stop = new AbortController();
      const options = {
        timeoutMs: 10_000,
        signal: stop.signal,
        onCheck: () => stop.abort(new Error("stopped")),
      };
      const running =
        kind === "run"
          ? transport.run("box", "true", options)
          : transport.forward("box", 18789, options);
      await expect(running).rejects.toThrow("stopped");
      expect(fake.ended()).toEqual(["ssh"]);
    },
  );

  it("keeps 64 KiB of an output, ends the process and answers cut", async () => {
    const { fake, transport } = setUp({ ssh: { flood: ANSWER_LIMIT_BYTES + 4096, hang: true } });
    const answer = await transport.run("box", "true", call);
    expect(answer).toMatchObject({ code: null, cut: true, timedOut: false });
    expect(answer.stdout).toHaveLength(ANSWER_LIMIT_BYTES);
    expect(fake.ended()).toEqual(["ssh"]);
  });

  it("answers code null for a program that isn't there", async () => {
    const { transport } = setUp({}, []);
    expect(await transport.run("box", "true", call)).toEqual({
      code: null,
      stdout: "",
      stderr: "",
      timedOut: false,
      cut: false,
    });
  });

  it("never writes what a program printed to the app's log", async () => {
    const secret = "pairing-code-4f1c9a";
    const { transport } = setUp({ ssh: { stdout: secret, stderr: secret } });
    const written: string[] = [];
    const spies = [
      ...(["log", "info", "warn", "error", "debug"] as const).map((method) =>
        vi
          .spyOn(console, method)
          .mockImplementation((...args) => void written.push(args.join(" "))),
      ),
      ...[process.stdout, process.stderr].map((stream) =>
        vi
          .spyOn(stream, "write")
          .mockImplementation((chunk) => (written.push(String(chunk)), true)),
      ),
    ];
    try {
      expect((await transport.run("box", "pair", call)).stdout).toBe(secret);
      await transport.resolve("box", call);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(written.join("\n")).not.toContain(secret);
  });
});

describe("resolve", () => {
  it("is ssh -G -- <name>", async () => {
    const { fake, transport } = setUp({ ssh: { stdout: "hostname box.example\n" } });
    expect((await transport.resolve("box", call)).stdout).toBe("hostname box.example\n");
    expect(fake.calls().map((c) => c.args)).toEqual([["-G", "--", "box"]]);
  });
});

describe("known", () => {
  it("runs ssh-keygen -F once a file, [host]:port off port 22, a missing file not found", async () => {
    const { fake, transport } = setUp();
    const ssh = join(fake.home, ".ssh");
    mkdirSync(ssh);
    writeFileSync(join(ssh, "known_hosts"), "other.example ssh-ed25519 AAAA\n");
    writeFileSync(join(fake.dir, "global"), "[box.example]:2222 ssh-ed25519 AAAA\n");
    const files = ["~/.ssh/known_hosts", "~/.ssh/known_hosts2", join(fake.dir, "global")];

    expect(await transport.known("box.example", 2222, files, call)).toMatchObject({ code: 0 });
    expect(fake.calls().map((c) => [c.program, ...c.args])).toEqual([
      ["ssh-keygen", "-F", "[box.example]:2222", "-f", join(ssh, "known_hosts")],
      ["ssh-keygen", "-F", "[box.example]:2222", "-f", join(ssh, "known_hosts2")],
      ["ssh-keygen", "-F", "[box.example]:2222", "-f", join(fake.dir, "global")],
    ]);

    expect(await transport.known("box.example", 22, files, call)).toEqual({
      code: 1,
      stdout: "",
      stderr: "",
      timedOut: false,
      cut: false,
    });
    expect(fake.calls().at(-1)?.args.slice(0, 2)).toEqual(["-F", "box.example"]);
    expect(await transport.known("box.example", 22, ["~/.ssh/not-there"], call)).toMatchObject({
      code: 1,
    });
  });

  it("#5442: says when a file that is there couldn't be read, unless another one holds the host", async () => {
    const { fake, transport } = setUp();
    const shut = join(fake.home, "shut");
    writeFileSync(shut, "box.example ssh-ed25519 AAAA\n");
    chmodSync(shut, 0o000);
    const open = join(fake.home, "open");
    writeFileSync(open, "other.example ssh-ed25519 AAAA\n");
    const known = (host: string, ...files: string[]) => transport.known(host, 22, files, call);
    expect(await known("box.example", shut, open)).toMatchObject({ code: 255 });
    expect(await known("box.example", open, "~/not-there", shut)).toMatchObject({ code: 255 });
    expect(await known("other.example", shut, open)).toMatchObject({ code: 0 });
    // A folder that can't be looked into may hold it too.
    const folder = join(fake.home, "folder");
    mkdirSync(folder);
    chmodSync(folder, 0o000);
    onTestFinished(() => chmodSync(folder, 0o700));
    expect(await known("box.example", join(folder, "keys"))).toMatchObject({ code: 255 });
  });
});

/** A known-hosts line of a made-up computer. */
const LINE = "box.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIexample";

describe("the keys one call goes by", () => {
  /** What `ssh` was given: its options for them, and the file as it was while it ran. */
  const ran = async (keys?: readonly string[]) => {
    const folder = tempDir("t-");
    vi.stubEnv("TMPDIR", folder);
    onTestFinished(() => void vi.unstubAllEnvs());
    const { fake, transport } = setUp({ ssh: { stdout: "out" } });
    const answer = await transport.run("box", "true", { ...call, ...(keys && { keys }) });
    const left = readdirSync(folder).filter((name) => !name.startsWith("ctm-"));
    return { answer, left, args: fake.calls()[0]!.args, known: fake.known() };
  };

  it("#4146: only the keys it is given count, first of all, in a file that is gone afterwards", async () => {
    const { answer, left, args, known } = await ran([LINE, `${LINE}2`]);
    expect(answer.stdout).toBe("out");
    const file = args[SSH_KEYS_ONLY_OPTIONS.length + 1]!.replace("UserKnownHostsFile=", "");
    expect(args).toEqual([
      ...SSH_KEYS_ONLY_OPTIONS,
      ...["-o", `UserKnownHostsFile=${file}`],
      ...SSH_SAFE_OPTIONS,
      ...SSH_QUIET_OPTIONS,
      ...SSH_RUN_OPTIONS,
      ...["--", "box", "true"],
    ]);
    // `ssh` takes the first value it is given: no other file, and a key it doesn't know is refused.
    expect(SSH_KEYS_ONLY_OPTIONS.join(" ")).toBe(
      "-o GlobalKnownHostsFile=/dev/null -o CheckHostIP=no",
    );
    expect(SSH_SAFE_OPTIONS).toContain("StrictHostKeyChecking=yes");
    expect(known).toEqual([{ file, mode: 0o600, folder: 0o700, text: `${LINE}\n${LINE}2\n` }]);
    expect(left).toEqual([]);
  });

  it("#4146: without them the person's own known hosts count, as ever, and with none no computer does", async () => {
    const { args } = await ran();
    expect(args.join(" ")).not.toContain("KnownHostsFile");
    const { known } = await ran([]);
    expect(known).toMatchObject([{ text: "" }]);
  });

  it("#4146: where no file of its own can be made, nothing is dialled", async () => {
    const { fake, transport } = setUp();
    const spaced = join(tempDir("t-"), "a folder");
    mkdirSync(spaced);
    vi.stubEnv("TMPDIR", spaced);
    onTestFinished(() => void vi.unstubAllEnvs());
    expect(await transport.run("box", "true", { ...call, keys: [LINE] })).toMatchObject({
      code: null,
    });
    const talks = machineTalks({ env: fake.env(), home: fake.home });
    const hears = () => ({});
    expect(await talks.talk("box", "true", { ...call, keys: [LINE], hears })).toMatchObject({
      code: null,
    });
    expect(fake.calls()).toEqual([]);
  });
});

describe("a new computer's key", () => {
  const BLOB = Buffer.from("a made-up key of the box, long enough").toString("base64");
  const LINE = `box.example ssh-ed25519 ${BLOB}`;
  const PRINT = createHash("sha256")
    .update(Buffer.from(BLOB, "base64"))
    .digest("base64")
    .replace(/=+$/, "");
  /** The test's own folder for what the transport makes for a call. */
  const ownTemp = () => {
    const folder = tempDir("t-");
    vi.stubEnv("TMPDIR", folder);
    return folder;
  };
  /** What a call left there, beside the stand-ins' own folder. */
  const left = (folder: string) => readdirSync(folder).filter((name) => !name.startsWith("ctm-"));
  afterEach(() => void vi.unstubAllEnvs());

  it("#5442: is read from a file of its own that only that call has, and gone after it", async () => {
    const folder = ownTemp();
    const { fake, transport } = setUp({ ssh: { key: `${LINE}\n`, hang: true } });
    const shown = await transport.newKey("you@box", "box.example", call);
    expect(shown).toEqual({ line: LINE, print: `256 SHA256:${PRINT} box.example (ED25519)\n` });
    const [{ file, ...taken }] = fake.taken() as [ReturnType<typeof fake.taken>[number]];
    expect(taken).toEqual({ mode: 0o700, free: true });
    expect(fake.calls()).toEqual([
      {
        program: "ssh",
        args: [
          ...SSH_NEW_KEY_OPTIONS,
          "-o",
          `UserKnownHostsFile=${file}`,
          ...SSH_SAFE_OPTIONS,
          ...SSH_QUIET_OPTIONS,
          ...SSH_RUN_OPTIONS,
          "--",
          "you@box",
        ],
        input: "",
      },
      { program: "ssh-keygen", args: ["-F", "box.example", "-f", file], input: "" },
      { program: "ssh-keygen", args: ["-l", "-E", "sha256", "-f", file], input: "" },
    ]);
    // Ended as soon as the key was there, before it could sign in; nothing of it stays.
    expect(fake.ended()).toEqual(["ssh"]);
    expect(left(folder)).toEqual([]);
    expect(existsSync(join(fake.home, ".ssh"))).toBe(false);
  });

  it("#5442: takes a key on that call alone, signing in with nothing", async () => {
    const options = SSH_NEW_KEY_OPTIONS.join(" ");
    for (const option of [
      "StrictHostKeyChecking=accept-new",
      "GlobalKnownHostsFile=/dev/null",
      "PreferredAuthentications=none",
      "PubkeyAuthentication=no",
    ])
      expect(options).toContain(option);
    const others = [
      SSH_SAFE_OPTIONS,
      SSH_QUIET_OPTIONS,
      SSH_RUN_OPTIONS,
      SSH_FORWARD_OPTIONS,
      SSH_CHECK_OPTIONS,
    ].flat();
    expect(others.join(" ")).not.toMatch(/accept-new|KnownHostsFile|StrictHostKeyChecking=(?!yes)/);
  });

  it("#5442: is none, with nothing left behind, when ssh ends without one or writes more than one", async () => {
    const folder = ownTemp();
    for (const ssh of [
      { code: 255, stderr: "ssh: connect to host box.example port 22: Connection refused\n" },
      { key: `${LINE}\n${LINE}\n` },
      // No newline: it isn't whole.
      { key: LINE },
      { key: "" },
    ]) {
      const { fake, transport } = setUp({ ssh });
      expect(await transport.newKey("box", "box.example", call), JSON.stringify(ssh)).toBeNull();
      expect(fake.calls().map((each) => each.program)).toEqual(["ssh"]);
      expect(left(folder)).toEqual([]);
    }
  });

  it("#5442: is none when the line isn't for the host it was asked for", async () => {
    const folder = ownTemp();
    const { fake, transport } = setUp({ ssh: { key: `${LINE}\n`, hang: true } });
    expect(await transport.newKey("box", "[box.example]:2222", call)).toBeNull();
    expect(fake.calls().map((each) => each.args[0])).not.toContain("-l");
    expect(left(folder)).toEqual([]);
  });

  it("#5442: doesn't wait for a program ssh started that is still there, with the key or on a stop", async () => {
    const folder = ownTemp();
    // The one that stays is this test's to end, by its own id.
    const holder = (fake: ReturnType<typeof fakes>) =>
      onTestFinished(() => {
        process.kill(Number(readFileSync(join(fake.dir, "holder"), "utf8")));
      });
    const keyed = setUp({ ssh: { key: `${LINE}\n`, holder: true, hang: true } });
    expect(await keyed.transport.newKey("box", "box.example", call)).toMatchObject({ line: LINE });
    holder(keyed.fake);
    const slow = setUp({ ssh: { holder: true, hang: true } });
    const stop = new AbortController();
    const reading = slow.transport.newKey("box", "box.example", { ...call, signal: stop.signal });
    const refused = expect(reading).rejects.toThrow("Not now.");
    await expect.poll(() => existsSync(join(slow.fake.dir, "holder"))).toBe(true);
    await started(slow.fake);
    stop.abort(new Error("Not now."));
    await refused;
    holder(slow.fake);
    expect(left(folder)).toEqual([]);
  }, 10_000);

  it("#5442: is none for a computer too slow to show one, whose call is ended", async () => {
    const folder = ownTemp();
    const { fake, transport } = setUp({ ssh: { hang: true } });
    vi.useFakeTimers({ toFake: ["Date"] });
    const reading = transport.newKey("box", "box.example", { timeoutMs: 20_000 });
    await started(fake);
    vi.advanceTimersByTime(20_000);
    expect(await reading).toBeNull();
    expect(fake.ended()).toEqual(["ssh"]);
    expect(left(folder)).toEqual([]);
  });

  it("#5442: stops with the person's stop, and leaves nothing", async () => {
    const folder = ownTemp();
    const { fake, transport } = setUp({ ssh: { hang: true } });
    const stop = new AbortController();
    const reading = transport.newKey("box", "box.example", { ...call, signal: stop.signal });
    const refused = expect(reading).rejects.toThrow("Not now.");
    await started(fake);
    stop.abort(new Error("Not now."));
    await refused;
    expect(fake.ended()).toEqual(["ssh"]);
    expect(left(folder)).toEqual([]);
  });

  it("#5442: isn't asked for by a name that starts with -, or where the folder's path would split", async () => {
    const { fake, transport } = setUp();
    expect(await transport.newKey("-oProxyCommand=x", "box.example", call)).toBeNull();
    const spaced = join(tempDir("t-"), "a folder");
    mkdirSync(spaced);
    vi.stubEnv("TMPDIR", spaced);
    expect(await transport.newKey("box", "box.example", call)).toBeNull();
    expect(fake.calls()).toEqual([]);
  });

  it("#5442: is kept at the end of the known hosts, with every byte before it as it was", async () => {
    const { fake, transport } = setUp();
    const ssh = join(fake.home, ".ssh");
    const file = join(ssh, "known_hosts");
    // The first one: the folder and the file are made as `ssh` makes them.
    expect(await transport.keepKey("~/.ssh/known_hosts", LINE)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(`${LINE}\n`);
    expect([ssh, file].map((path) => lstatSync(path).mode & 0o777)).toEqual([0o700, 0o600]);
    for (const [before, after] of [
      ["", `${LINE}\n`],
      ["# mine\nother ssh-rsa AAAA\n", `# mine\nother ssh-rsa AAAA\n${LINE}\n`],
      ["other ssh-rsa AAAA", `other ssh-rsa AAAA\n${LINE}\n`],
    ] as const) {
      writeFileSync(file, before);
      expect(await transport.keepKey("~/.ssh/known_hosts", LINE)).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(after);
    }
    expect(readdirSync(ssh)).toEqual(["known_hosts"]);
    expect(fake.calls()).toEqual([]);
  });

  it("#5442: says so where the known hosts can't be written, and makes no folder but ssh's own", async () => {
    const { fake, transport } = setUp();
    expect(await transport.keepKey(join(fake.home, "work", "known_hosts"), LINE)).toBe(false);
    expect(readdirSync(fake.home)).toEqual([]);
    const file = join(fake.home, "known_hosts");
    writeFileSync(file, "other ssh-rsa AAAA\n");
    chmodSync(file, 0o400);
    expect(await transport.keepKey("~/known_hosts", LINE)).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("other ssh-rsa AAAA\n");
    mkdirSync(join(fake.home, "folder"));
    expect(await transport.keepKey("~/folder", LINE)).toBe(false);
  });
});

describe("forward", () => {
  const forwardArgs = (socketPath: string) => [
    ...SSH_SAFE_OPTIONS,
    ...SSH_QUIET_OPTIONS,
    ...SSH_FORWARD_OPTIONS,
    "-L",
    `${socketPath}:127.0.0.1:18789`,
    "--",
    "box",
  ];
  /** The folder of the socket the stand-in was told to make. */
  const folderOf = (fake: ReturnType<typeof fakes>) => {
    const args = fake.calls()[0]?.args ?? [];
    return dirname(args[args.indexOf("-L") + 1]?.split(":")[0] ?? "");
  };
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("answers forwarded once ssh's socket is there, in a fresh 0700 folder, and close removes it", async () => {
    // As `ssh` on a Mac: a word on stderr that is no failure, and exit 0 when it is ended.
    const { fake, transport } = setUp({
      ssh: {
        listen: true,
        stderr: "setsockopt TCP_NODELAY: Operation not supported on socket\n",
        termCode: 0,
      },
    });
    const held = await transport.forward("box", 18789, call);
    if (held.state !== "forwarded" || held.socketPath === null)
      throw new Error(`not forwarded: ${JSON.stringify(held)}`);

    const folder = dirname(held.socketPath);
    expect(dirname(folder)).toBe(tmpdir());
    expect(Buffer.byteLength(held.socketPath)).toBeLessThanOrEqual(SOCKET_PATH_LIMIT);
    expect(fake.calls()[0]?.args).toEqual(forwardArgs(held.socketPath));
    expect(fake.calls()[0]?.args).not.toContain("ClearAllForwardings=yes");
    // When ssh started: the folder was already 0700, and nothing was at the socket's path.
    expect(fake.forwards()).toEqual([{ mode: 0o700, free: true }]);
    expect(lstatSync(held.socketPath).isSocket()).toBe(true);
    expect(readdirSync(folder)).toEqual([basename(held.socketPath)]);
    await expect(connects(held.socketPath)).resolves.toBe(true);

    await held.close();
    await held.close();
    // The app's own close: code null, never read as a drop or a failure.
    await expect(held.ended).resolves.toMatchObject({ code: null, timedOut: false, cut: false });
    expect(fake.ended()).toEqual(["ssh"]);
    expect(existsSync(folder)).toBe(false);
  });

  it("F-716: waits past its limit for a forward Tailscale holds for a check", async () => {
    const { transport, heard, options } = signIn("forward");
    const held = await transport.forward("box", 18789, options);
    expect(heard).toEqual([CHECK_PAGE]);
    if (held.state !== "forwarded" || held.socketPath === null)
      throw new Error(`not forwarded: ${JSON.stringify(held)}`);
    await held.close();
  });

  it("F-716: gives a held forward a check's wait once, from the first check", async () => {
    const { transport, heard, options } = signIn("forward", true);
    const held = await transport.forward("box", 18789, options);
    expect(held).toMatchObject({ state: "forward-failed", answer: { timedOut: true } });
    expect(heard).toEqual([CHECK_PAGE, SECOND_PAGE]);
  });

  it("F-716: hears no check once the forward is held", async () => {
    const { fake, transport } = setUp({
      ssh: { listen: true, drip: [[600, banner(CHECK_PAGE)]] },
    });
    const heard: string[] = [];
    const held = await transport.forward("box", 18789, {
      timeoutMs: 10_000,
      onCheck: (page) => heard.push(page),
    });
    if (held.state !== "forwarded" || held.socketPath === null)
      throw new Error(`not forwarded: ${JSON.stringify(held)}`);
    expect(fake.calls()[0]?.args.slice(0, 2)).toEqual([...SSH_CHECK_OPTIONS]);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(heard).toEqual([]);
    await held.close();
  });

  it("F-716: keeps a held forward up however much ssh prints after it", async () => {
    const { fake, transport } = setUp({
      ssh: { listen: true, drip: [[400, "x".repeat(ANSWER_LIMIT_BYTES + 4096)]] },
    });
    const held = await transport.forward("box", 18789, call);
    if (held.state !== "forwarded" || held.socketPath === null)
      throw new Error(`not forwarded: ${JSON.stringify(held)}`);
    let ended = false;
    void held.ended.then(() => (ended = true));
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(ended).toBe(false);
    expect(fake.ended()).toEqual([]);
    await expect(connects(held.socketPath)).resolves.toBe(true);
    await held.close();
  });

  it("answers a drop with ssh's own code, and keeps the folder until close", async () => {
    const { transport } = setUp({ ssh: { listen: true, exitAfterMs: 500 } });
    const held = await transport.forward("box", 18789, call);
    if (held.state !== "forwarded" || held.socketPath === null) throw new Error("not forwarded");
    // A drop: ssh's own code, though `close` comes after.
    await expect(held.ended).resolves.toMatchObject({ code: 0, timedOut: false, cut: false });
    expect(existsSync(dirname(held.socketPath))).toBe(true);
    await held.close();
    await expect(held.ended).resolves.toMatchObject({ code: 0 });
    expect(existsSync(dirname(held.socketPath))).toBe(false);
  });

  it("answers forward-failed and removes the folder when ssh exits at once", async () => {
    const { fake, transport } = setUp({
      ssh: { stderr: "Permission denied (publickey).\n", code: 255 },
    });
    expect(await transport.forward("box", 18789, call)).toEqual({
      state: "forward-failed",
      answer: {
        code: 255,
        stdout: "",
        stderr: "Permission denied (publickey).\n",
        timedOut: false,
        cut: false,
      },
    });
    expect(existsSync(folderOf(fake))).toBe(false);
  });

  it("never counts a plain file or someone else's socket, and removes the folder at the time limit", async () => {
    const ownUid = process.getuid?.() ?? 0;
    for (const [said, socketUid] of [
      [{ plainFile: true }, ownUid],
      [{ listen: true }, ownUid + 1],
    ] as const) {
      const { fake, transport } = setUp({ ssh: said });
      // The first look is the temporary folder's, the app's own; every one after is the socket's.
      vi.spyOn(process, "getuid").mockReturnValueOnce(ownUid).mockReturnValue(socketUid);
      const failed = await transport.forward("box", 18789, { timeoutMs: 1500 });
      vi.restoreAllMocks();
      expect(failed).toMatchObject({ state: "forward-failed", answer: { timedOut: true } });
      expect(fake.forwards()).toHaveLength(1);
      expect(fake.ended()).toEqual(["ssh"]);
      expect(existsSync(folderOf(fake))).toBe(false);
    }
  });

  it("answers forward-failed, making nothing, when the path won't fit or the parent isn't private", async () => {
    const root = tempDir("ctl-");
    const long = join(root, "x".repeat(SOCKET_PATH_LIMIT));
    const shared = join(root, "shared");
    mkdirSync(long, { mode: 0o700 });
    mkdirSync(shared, { mode: 0o700 });
    chmodSync(shared, 0o777);
    for (const parent of [long, shared]) {
      const { fake, transport } = setUp({ ssh: { listen: true } });
      vi.stubEnv("TMPDIR", parent);
      expect(tmpdir()).toBe(parent);
      expect(await transport.forward("box", 18789, call)).toMatchObject({
        state: "forward-failed",
        answer: { code: null },
      });
      expect(fake.calls()).toEqual([]);
      expect(readdirSync(parent)).toEqual([]);
    }
  });

  it("rejects at once on a signal already aborted, starting nothing", async () => {
    const { fake, transport } = setUp({ ssh: { listen: true } });
    const stop = new AbortController();
    stop.abort(new Error("stopped"));
    // A temp folder of its own: other test files make and remove theirs in the shared one meanwhile.
    const own = tempDir("ctl-");
    vi.stubEnv("TMPDIR", own);
    expect(tmpdir()).toBe(own);
    await expect(transport.forward("box", 18789, { ...call, signal: stop.signal })).rejects.toThrow(
      "stopped",
    );
    await expect(transport.run("box", "true", { ...call, signal: stop.signal })).rejects.toThrow(
      "stopped",
    );
    expect(fake.calls()).toEqual([]);
    expect(readdirSync(own)).toEqual([]);
  });

  it("removes the folder on an abort before the socket is there", async () => {
    const { fake, transport } = setUp({ ssh: { hang: true } });
    const stop = new AbortController();
    const holding = transport.forward("box", 18789, { ...call, signal: stop.signal });
    await started(fake);
    stop.abort(new Error("stopped"));
    await expect(holding).rejects.toThrow("stopped");
    expect(fake.ended()).toEqual(["ssh"]);
    expect(existsSync(folderOf(fake))).toBe(false);
  });
});

describe("settingsText", () => {
  let fake: ReturnType<typeof fakes>;
  const write = (path: string, text: string) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };
  const read = () =>
    machineTransport({ env: fake.env(), home: fake.home, tailscaleApp: null }).settingsText(call);
  afterEach(() => vi.restoreAllMocks());

  it("is empty with no settings", async () => {
    fake = fakes([]);
    expect(await read()).toEqual([]);
  });

  it("follows Include as ssh does: relative, glob, nested, missing, twice and a cycle", async () => {
    fake = fakes([]);
    const ssh = join(fake.home, ".ssh");
    const elsewhere = join(fake.home, "elsewhere");
    write(
      join(ssh, "config"),
      [
        "Host first",
        "Include conf.d/*",
        `  include = "${join(elsewhere, "with space")}" ~/.ssh/not-there # a comment`,
        "Match host x",
        "  Include ~/last",
      ].join("\n"),
    );
    write(join(ssh, "conf.d", "b"), "Host b\n");
    write(join(ssh, "conf.d", "a"), "Include nested\n");
    write(join(ssh, "conf.d", ".hidden"), "Host hidden\n");
    write(join(ssh, "nested"), "Include config\nInclude conf.d/a\n");
    write(join(elsewhere, "with space"), "Host spaced\n");
    write(join(fake.home, "last"), "Host last\n  Include conf.d/b\n");

    expect((await read()).map(({ path, from }) => ({ path, from }))).toEqual([
      { path: join(ssh, "config"), from: undefined },
      { path: join(ssh, "conf.d", "a"), from: { file: 0, line: 1 } },
      { path: join(ssh, "nested"), from: { file: 1, line: 0 } },
      { path: join(ssh, "conf.d", "b"), from: { file: 0, line: 1 } },
      { path: join(elsewhere, "with space"), from: { file: 0, line: 2 } },
      { path: join(fake.home, "last"), from: { file: 0, line: 4 } },
      { path: join(ssh, "conf.d", "b"), from: { file: 5, line: 1 } },
    ]);
  });

  it(`stops ${SETTINGS_DEPTH_LIMIT} deep`, async () => {
    fake = fakes([]);
    const ssh = join(fake.home, ".ssh");
    write(join(ssh, "config"), "Include d1\n");
    for (let depth = 1; depth <= 20; depth += 1)
      write(join(ssh, `d${depth}`), `Include d${depth + 1}\n`);
    const files = await read();
    expect(files).toHaveLength(SETTINGS_DEPTH_LIMIT + 1);
    expect(files.at(-1)?.path).toBe(join(ssh, `d${SETTINGS_DEPTH_LIMIT}`));
  });

  it("cuts a long file at a line's end and marks it", async () => {
    fake = fakes([]);
    const line = "Host a-rather-long-name-for-one-machine\n";
    write(
      join(fake.home, ".ssh", "config"),
      line.repeat(Math.ceil((SETTINGS_FILE_LIMIT_BYTES * 2) / line.length)),
    );
    const [file] = await read();
    expect(file?.text.endsWith(`\n${SETTINGS_CUT_MARK}`)).toBe(true);
    expect(file?.text.length).toBeLessThanOrEqual(
      SETTINGS_FILE_LIMIT_BYTES + SETTINGS_CUT_MARK.length,
    );
    expect(
      file?.text
        .replace(SETTINGS_CUT_MARK, "")
        .split("\n")
        .slice(0, -1)
        .every((l) => l === line.trim()),
    ).toBe(true);
  });
});

describe("peersText", () => {
  it("is tailscale status --json's text", async () => {
    const { fake, transport } = setUp({ tailscale: { stdout: '{"Peer":{}}' } });
    expect(await transport.peersText(call)).toBe('{"Peer":{}}');
    expect(fake.calls()).toEqual([{ program: "tailscale", args: ["status", "--json"], input: "" }]);
  });

  it("is null past 1 MiB, on a failure, and when tailscale is missing", async () => {
    expect(
      await setUp({ tailscale: { flood: PEERS_LIMIT_BYTES + 1 } }).transport.peersText(call),
    ).toBeNull();
    expect(
      await setUp({ tailscale: { flood: PEERS_LIMIT_BYTES } }).transport.peersText(call),
    ).toHaveLength(PEERS_LIMIT_BYTES);
    expect(
      await setUp({ tailscale: { stdout: "{}", code: 1 } }).transport.peersText(call),
    ).toBeNull();
    expect(await setUp({}, ["ssh"]).transport.peersText(call)).toBeNull();
  });

  it("asks the app's own program when tailscale is not on the PATH", async () => {
    const fake = fakes(["ssh"]);
    const app = join(fake.dir, "..", "Tailscale");
    installFake(app);
    const transport = machineTransport({
      env: fake.env({ tailscale: { stdout: "{}" } }),
      home: fake.home,
      tailscaleApp: app,
    });
    expect(await transport.peersText(call)).toBe("{}");
  });

  it("asks the app's own program when the tailscale on the PATH fails, as one without its daemon does", async () => {
    const fake = fakes(["ssh", "tailscale"]);
    const app = join(fake.dir, "..", "ts-app");
    installFake(app);
    const env = {
      ...fake.env({
        tailscale: { stderr: "failed to connect to local Tailscale daemon", code: 1 },
      }),
      FAKE_TS_APP: JSON.stringify({ stdout: '{"Peer":{}}' }),
    };
    const transport = machineTransport({ env, home: fake.home, tailscaleApp: app });
    expect(await transport.peersText(call)).toBe('{"Peer":{}}');
    expect(fake.calls().map((each) => [each.program, ...each.args])).toEqual([
      ["tailscale", "status", "--json"],
      ["ts-app", "status", "--json"],
    ]);
    // One that answered too much is not asked again.
    const flooded = machineTransport({
      env: { ...env, FAKE_TAILSCALE: JSON.stringify({ flood: PEERS_LIMIT_BYTES + 1 }) },
      home: fake.home,
      tailscaleApp: app,
    });
    expect(await flooded.peersText(call)).toBeNull();
    expect(fake.calls()).toHaveLength(3);
  });
});

/** Whether the stand-in's socket at `path` takes a connection. */
function connects(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ path });
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("error", () => resolve(false));
  });
}

describe("#4146: a command that is answered as it goes", () => {
  it("#4146: what it is told goes to its standard input alone, the bytes cleared once written", async () => {
    const fake = fakes();
    const talks = machineTalks({ env: fake.env({ ssh: { asks: "Password? " } }), home: fake.home });
    const secret = Buffer.from("open sesame\n");
    const heard: { stdout: string; stderr: string }[] = [];
    const ended = await talks.talk("studio", "the line there", {
      ...call,
      keys: [LINE],
      hears(said) {
        heard.push(said);
        if (said.stdout === "") return { send: secret };
        return said.stdout.endsWith("then\n") ? { end: true } : { send: "then\n" };
      },
    });
    expect(ended).toMatchObject({ code: 0, stderr: "Password? ", stdout: "open sesame\nthen\n" });
    expect(heard.map(({ stdout }) => stdout)).toEqual(["", "open sesame\n", "open sesame\nthen\n"]);
    expect([...secret]).toEqual(Array(secret.length).fill(0));
    const [{ args, input }, ...more] = fake.calls() as [ReturnType<typeof fake.calls>[number]];
    expect(more).toEqual([]);
    expect(input).toBe("open sesame\nthen\n");
    // As every command there runs: `ssh` asks for nothing itself, and a changed key ends it.
    expect(args).toEqual([
      ...SSH_KEYS_ONLY_OPTIONS,
      ...["-o", expect.stringMatching(/^UserKnownHostsFile=\/.+\/ctk-\w+\/keys$/)],
      ...SSH_SAFE_OPTIONS,
      ...SSH_QUIET_OPTIONS,
      ...SSH_RUN_OPTIONS,
      ...["--", "studio", "the line there"],
    ]);
  });

  it("#4146: it is asked again once nothing more came for as long as it said", async () => {
    const fake = fakes();
    const talks = machineTalks({ env: fake.env({ ssh: { asks: "Password? " } }), home: fake.home });
    const heard: object[] = [];
    await talks.talk("studio", "the line there", {
      ...call,
      keys: [LINE],
      hears(said) {
        heard.push(said);
        if (said.quiet) return { end: true };
        // The answer comes long before this, so nothing is asked again for the first.
        return said.stdout === "" ? { send: "one\n", quietMs: 60_000 } : { quietMs: 1 };
      },
    });
    const all = { stdout: "one\n", stderr: "Password? " };
    expect(heard).toEqual([{ ...all, stdout: "" }, all, { ...all, quiet: true }]);
  });

  it("#4146: it ends when it is called off, and never starts for a name that is no name", async () => {
    const fake = fakes();
    const talks = machineTalks({ env: fake.env({ ssh: { asks: "Password? " } }), home: fake.home });
    const off = new AbortController();
    const hears = () => {
      off.abort(new Error("called off"));
      return {};
    };
    await expect(
      talks.talk("studio", "the line there", { ...call, keys: [LINE], signal: off.signal, hears }),
    ).rejects.toThrow("called off");
    expect(fake.ended()).toEqual(["ssh"]);
    const none = await talks.talk("-oProxyCommand=x", "the line there", {
      ...call,
      keys: [LINE],
      hears,
    });
    expect(none.code).not.toBe(0);
    expect(fake.ended()).toEqual(["ssh"]);
  });
});
