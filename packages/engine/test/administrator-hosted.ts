// `pair` run with `sudo`, on a GitHub-hosted runner, which is discarded after its job: the one place
// root is real. It installs the engine packaged from this commit into the runner's own home with
// the repository's install script (only its download replaced by the file the packaging made), and
// touches no engine but the ones it starts. Never run it on a person's computer.
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { ScriptedAgent } from "@clawtrate/agents";
import { WebSocket } from "ws";
import { INSTALL_SCRIPT } from "../../machines/src/scripts.ts";
import { askControl } from "../src/control.ts";
import {
  controlPath,
  defaultServeHome,
  launcherFile,
  type ControlRequest,
} from "../src/control-client.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { SERVE_FILE, servedCommand } from "../src/serve.ts";
import { startEngine } from "../src/start.ts";

if (process.env.RUNNER_ENVIRONMENT !== "github-hosted")
  throw new Error("This check runs only on a GitHub-hosted runner.");

const results: Record<string, unknown> = { system: process.platform, uid: process.getuid!() };
const check = (name: string, ok: boolean, seen?: unknown) => {
  results[name] = seen === undefined ? ok : { ok, seen };
  if (!ok) process.exitCode = 1;
};
const { platform } = process;
const BIN = join(import.meta.dirname, "../src/bin.ts");
const person = homedir();
const TYPED = "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine";

const socketsLeft = () => readdirSync("/tmp").filter((name) => name.startsWith("clawtrate-pair-"));
/** What connecting to `path` as this user gives: `connected`, or the error's code. */
const connecting = (path: string) =>
  new Promise<string>((resolve) => {
    const socket = connect(path);
    socket.on("connect", () => {
      socket.destroy();
      resolve("connected");
    });
    socket.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "failed"));
  });
/** The code of the error `act` throws, or `done`. */
const tried = (act: () => void): string => {
  try {
    act();
    return "done";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? "failed";
  }
};
const asRoot = (...command: string[]) => execFileSync("sudo", ["-n", ...command]);

/** What this system does with a folder root makes in /tmp, its socket inside; `check` holds it. */
async function facts(): Promise<{ dir: string; path: string; stop: () => void }> {
  const dir = `/tmp/adm-root-${process.pid}`;
  const path = join(dir, "s");
  const program = `const net=require("net"),fs=require("fs");fs.mkdirSync(${JSON.stringify(dir)});fs.chmodSync(${JSON.stringify(dir)},0o755);net.createServer((s)=>{s.on("error",()=>{});s.resume();}).listen(${JSON.stringify(path)},()=>fs.chmodSync(${JSON.stringify(path)},0o666))`;
  const child = spawn(
    "sudo",
    ["-n", "sh", "-c", 'umask 022; exec "$0" -e "$1"', process.execPath, program],
    { stdio: "ignore", detached: true },
  );
  for (let tries = 0; tries < 100 && !existsSync(path); tries++) await sleep(100);
  const folder = lstatSync(dir);
  const sock = lstatSync(path);
  check(
    "root's folder is a 0755 folder root owns nobody else may write in, with its socket inside",
    folder.isDirectory() &&
      folder.uid === 0 &&
      (folder.mode & 0o022) === 0 &&
      sock.isSocket() &&
      sock.uid === 0,
    {
      folderMode: (folder.mode & 0o7777).toString(8),
      socketMode: (sock.mode & 0o7777).toString(8),
      tmp: (lstatSync(realpathSync("/tmp")).mode & 0o7777).toString(8),
    },
  );
  const open = await connecting(path);
  check("the socket inside lets this user in", open === "connected", open);
  check(
    "the same folder and socket once connected",
    lstatSync(dir).ino === folder.ino && lstatSync(path).ino === sock.ino,
  );
  // The person can neither change the folder nor put anything of their own inside it.
  const inside = tried(() => writeFileSync(join(dir, "mine"), ""));
  const removed = tried(() => rmSync(dir, { recursive: true }));
  const renamed = tried(() => renameSync(dir, `${dir}-moved`));
  check(
    "this user can't write in, remove or move root's folder",
    ![inside, removed, renamed].includes("done"),
    { inside, removed, renamed },
  );
  return {
    dir,
    path,
    stop: () => {
      asRoot("kill", "-TERM", "--", `-${child.pid}`);
      asRoot("rm", "-rf", dir);
    },
  };
}

/** Every path under `folder` that root owns. */
const rootOwned = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((path) => lstatSync(path).uid === 0);

/** The packaged engine as a person has it: installed by the install script, then `serve`. */
async function packaged(): Promise<() => void> {
  const file = process.env.PACKAGE!;
  const shim = mkdtempSync("/tmp/download-");
  writeFileSync(join(shim, "curl"), `#!/bin/sh\nexec cat ${JSON.stringify(file)}\n`);
  chmodSync(join(shim, "curl"), 0o755);
  const sum = createHash("sha256").update(readFileSync(file)).digest("hex");
  const args = [process.env.VERSION!, "https://example.invalid/engine.tar.gz"];
  args.push(String(lstatSync(file).size), sum, process.env.TARGET!, person);
  const installed = execFileSync("sh", ["-c", INSTALL_SCRIPT, "sh", ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${shim}:${process.env.PATH}` },
  });
  check("the install script installs it", installed.includes("result=9:installed"), installed);
  const serve = spawn(launcherFile(person), ["serve", "--port", "47911"], { stdio: "ignore" });
  for (let tries = 0; tries < 60; tries++) {
    const status = await askControl(
      defaultServeHome(person),
      { request: "status" },
      platform,
    ).catch(() => undefined);
    if (status?.ok === true) break;
    await sleep(500);
  }
  return () => serve.kill();
}

/** `pair` as root with a stand-in on the control socket: `answer` gives nothing for no answer. */
async function elsewhere(
  answer: (request: ControlRequest) => Promise<object | undefined>,
  flags = ["--here"],
) {
  const at = join(mkdtempSync("/tmp/adm-"), "h");
  mkdirSync(at);
  let asked = 0;
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", async (line) => {
      asked++;
      const given = await answer(JSON.parse(String(line)) as ControlRequest);
      if (given !== undefined) socket.end(`${JSON.stringify(given)}\n`);
    });
  });
  server.listen(controlPath(at));
  await once(server, "listening");
  const args = ["-n", process.execPath, BIN, "pair", "--home", at, ...flags, "--json"];
  // A group of its own, as a shell gives each command: Ctrl-C reaches all of it at once.
  const child = spawn("sudo", args, { stdio: ["ignore", "pipe", "pipe"], detached: true });
  let said = "";
  child.stdout.on("data", (text) => (said += String(text)));
  child.stderr.on("data", (text) => (said += String(text)));
  const ended = once(child, "close");
  return { child, ended, asked: () => asked, said: () => said, stop: () => server.close() };
}

try {
  const ofRoot = await facts();
  const home = defaultServeHome(person);
  const stop = await packaged();
  try {
    // What `serve` sends for this layout: a packaged engine's root is `<home>/program`.
    const typed = servedCommand(join(home, "program"), home, person);
    check("serve's command for the installed layout", typed === TYPED, typed);
    // A host kept by the person, so a plain `pair` makes a code without a tunnel.
    execFileSync(launcherFile(person), ["pair", "--host", "box.example.com"]);
    const kept = readFileSync(join(home, SERVE_FILE), "utf8");
    for (const shell of platform === "darwin" ? ["bash", "zsh"] : ["bash"]) {
      const saying = (command: string): string => {
        try {
          return execFileSync(shell, ["-c", command], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 60_000,
          });
        } catch (error) {
          return `failed: ${String((error as { stderr?: unknown }).stderr ?? error)}`;
        }
      };
      // Exactly as typed. Only the person's engine, reached by their program, answers that it has no
      // address; as root, the one kept in its home isn't used.
      const none = saying(TYPED);
      check(
        `${shell}: the typed command says the engine has no address of its own`,
        none.startsWith("failed: ") &&
          none.includes("This engine has no address of its own.") &&
          !none.includes("box.example.com") &&
          !/Code:/.test(none),
        none,
      );
      const said = saying(`${TYPED} --host box.example.com`);
      check(
        `${shell}: with --host it makes a code from the person's engine for that address`,
        /^Code: [A-Z2-7]{20}$/m.test(said) && said.includes("Address: box.example.com"),
        said.replace(/[A-Z2-7]{20}/g, "<code>"),
      );
    }
    check("the kept host is unchanged", readFileSync(join(home, SERVE_FILE), "utf8") === kept);
    check("no clawtrate-pair folder is left in /tmp", socketsLeft().length === 0, socketsLeft());
    for (const folder of [home, join(person, ".local")]) {
      check(`root left nothing in ${folder}`, rootOwned(folder).length === 0, rootOwned(folder));
    }
  } finally {
    stop();
  }

  // The engine from source, whose devices wait for a yes.
  const own = join(mkdtempSync("/tmp/adm-"), "h");
  const started = await startEngine({
    home: own,
    ownerSecret: "owner-secret-4f1c-0b7e-49d2-a3c8-5e6f",
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    control: { platform },
    waitForYes: "always",
    administratorCommand: TYPED,
  });
  try {
    // Never blocking this process, which runs the engine that answers.
    const run = promisify(execFile);
    /** `pair --here --json`, as this user, or with `sudo` and `umask` first. */
    const pair = async (root?: { umask: string }): Promise<Record<string, unknown>> => {
      const args = [BIN, "pair", "--home", own, "--here", "--json"];
      const { stdout } = root
        ? await run("sudo", [
            "-n",
            "sh",
            "-c",
            `umask ${root.umask}; exec "$0" "$@"`,
            process.execPath,
            ...args,
          ])
        : await run(process.execPath, args);
      return JSON.parse(stdout) as Record<string, unknown>;
    };

    /** What a device that gives `code` is sent first; it then uses its session. */
    const give = (code: unknown) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${started.port}/ws`);
        socket.on("error", reject);
        socket.on("open", () =>
          socket.send(
            JSON.stringify({
              t: "hello",
              protocol: ENGINE_PROTOCOL,
              pair: { code, name: "Runner" },
              waits: true,
            }),
          ),
        );
        socket.once("message", (data) => {
          const frame = JSON.parse(String(data)) as Record<string, unknown>;
          if (frame.t !== "welcome") return resolve(frame);
          socket.send(JSON.stringify({ t: "follow", stream: "shell" }));
          socket.once("message", () => resolve(frame));
        });
      });

    const userKeys = Object.keys(await pair()).sort();
    check("first device joins at once", (await give((await pair()).code)).t === "welcome");
    const waited = await give((await pair()).code);
    check(
      "a later one waits, told the command",
      waited.t === "join.waiting" && waited.command === TYPED,
      waited,
    );
    const byRoot = await pair({ umask: "022" });
    check(
      "sudo pair prints what pair prints",
      JSON.stringify(Object.keys(byRoot).sort()) === JSON.stringify(userKeys),
      Object.keys(byRoot),
    );
    check("sudo pair's code joins with no wait", (await give(byRoot.code)).t === "welcome");
    check(
      "sudo pair with umask 077 too",
      (await give((await pair({ umask: "077" })).code)).t === "welcome",
    );
    check("no folder is left in /tmp after sudo pair", socketsLeft().length === 0, socketsLeft());
    check("root left nothing in the engine's home", rootOwned(own).length === 0, rootOwned(own));

    const administrator = (challenge: string) =>
      askControl(own, { request: "administrator-code", host: null, challenge }, platform);
    const challenged = async (): Promise<string> =>
      (await askControl(own, { request: "administrator-challenge" }, platform)).challenge as string;
    const refusedFor = (answer: { ok: boolean; reason?: unknown }) =>
      answer.ok === false && answer.reason === "not-administrator";

    // Everything this user can put at the name is refused: a folder of their own with a socket in
    // it, a bare socket, a link to root's socket, and a file.
    const name = (challenge: string) => `/tmp/clawtrate-pair-${challenge}`;
    const refusals: Record<string, boolean> = {};
    const mineCh = await challenged();
    mkdirSync(name(mineCh), { mode: 0o755 });
    const heard: string[] = [];
    const mineServer = createServer((s) => s.on("data", (text) => heard.push(String(text))));
    mineServer.listen(join(name(mineCh), "s"));
    await once(mineServer, "listening");
    refusals["a folder this user owns, socket inside"] =
      refusedFor(await administrator(mineCh)) && heard.length === 0;
    mineServer.close();
    rmSync(name(mineCh), { recursive: true, force: true });

    const bare = await challenged();
    const bareServer = createServer(() => {});
    bareServer.listen(name(bare));
    await once(bareServer, "listening");
    refusals["a bare socket at the name"] = refusedFor(await administrator(bare));
    bareServer.close();
    rmSync(name(bare), { force: true });

    const pointed = await challenged();
    symlinkSync(ofRoot.dir, name(pointed));
    refusals["a link to root's folder"] = refusedFor(await administrator(pointed));
    unlinkSync(name(pointed));

    const file = await challenged();
    writeFileSync(name(file), "");
    refusals["a file at the name"] = refusedFor(await administrator(file));
    rmSync(name(file), { force: true });
    check("every name this user can make is refused", Object.values(refusals).every(Boolean), refusals);

    // A file system this user mounted that lies about ownership. On Linux `fusermount`/bindfs needs
    // no root, so a normal user can present a folder and socket as root's own 0755 — but on a device
    // of its own. The same-disk check refuses it; the owner-and-mode check alone would have taken it.
    // Only root can mount over /tmp itself, so the device `statSync("/tmp")` fills in holds.
    type Stat = Stats;
    const onDisk = lstatSync(realpathSync("/tmp")).dev;
    const oldWouldTake = (folder: Stat, sock: Stat) =>
      folder.isDirectory() &&
      folder.uid === 0 &&
      (folder.mode & 0o022) === 0 &&
      sock.isSocket() &&
      sock.uid === 0;
    const newTakes = (folder: Stat, sock: Stat) =>
      oldWouldTake(folder, sock) && folder.dev === onDisk && sock.dev === onDisk;

    if (platform === "linux") {
      if (spawnSync("bindfs", ["--version"]).status !== 0) {
        results["a file system this user mounted, reporting root"] = "bindfs not available";
        check("bindfs is installed for the mount probe", false);
      } else {
        const ch = await challenged();
        const mnt = name(ch);
        const src = mkdtempSync("/tmp/src-");
        chmodSync(src, 0o755);
        const srv = createServer(() => {});
        srv.listen(join(src, "s"));
        await once(srv, "listening");
        mkdirSync(mnt, { mode: 0o755 });
        // Unprivileged FUSE mount by this user, presenting the source as root's own.
        const mounted = spawnSync("bindfs", ["--force-user=root", "--force-group=root", src, mnt], {
          encoding: "utf8",
        });
        for (
          let tries = 0;
          tries < 50 && (!existsSync(join(mnt, "s")) || lstatSync(mnt).uid !== 0);
          tries++
        )
          await sleep(100);
        const folder = existsSync(mnt) ? lstatSync(mnt) : undefined;
        const sock = existsSync(join(mnt, "s")) ? lstatSync(join(mnt, "s")) : undefined;
        const answer = await administrator(ch);
        const seen: Record<string, unknown> = {
          mount: mounted.status,
          mountErr: mounted.stderr.trim() || undefined,
          folderOwner: folder?.uid ?? null,
          folderOnTmpDisk: folder ? folder.dev === onDisk : null,
          socketOwner: sock?.uid ?? null,
          socketThere: sock !== undefined,
          engineRefused: refusedFor(answer),
        };
        // When the mount really presents a root-owned folder and socket on its own device, the
        // owner-and-mode check alone would take it and the same-disk check is what refuses it. If this
        // user's FUSE mount can't present root here, the engine still refuses (a foreign device), and
        // the stand-in unit test and the dev-check undo carry the proof that the line is load-bearing.
        let presentedRoot = false;
        if (folder !== undefined && sock !== undefined && folder.uid === 0 && sock.isSocket()) {
          presentedRoot = true;
          seen.oldLogicTakes = oldWouldTake(folder, sock);
          seen.newLogicTakes = newTakes(folder, sock);
        }
        seen.presentedRoot = presentedRoot;
        results["a file system this user mounted, reporting root"] = seen;
        check(
          "a file system this user mounted gets root no code; where it presents root, the same-disk check is why",
          seen.engineRefused === true &&
            (!presentedRoot || (seen.oldLogicTakes === true && seen.newLogicTakes === false)),
          seen,
        );
        spawnSync("fusermount", ["-u", mnt]);
        srv.close();
        rmSync(mnt, { recursive: true, force: true });
        rmSync(src, { recursive: true, force: true });
      }
    }

    if (platform === "darwin") {
      // A disk image a normal user attaches. macOS keeps owners off on such a volume without admin,
      // so its files show as the mounting user, not root; and it is on a device of its own. Either
      // way the engine refuses it. NFS is not tried here: it needs a server to stand up.
      const ch = await challenged();
      const mnt = name(ch);
      const imgDir = mkdtempSync("/tmp/img-");
      const img = join(imgDir, "d.dmg");
      const made = spawnSync("hdiutil", [
        "create", "-size", "8m", "-fs", "APFS", "-volname", "pair", "-ov", img,
      ]);
      mkdirSync(mnt, { mode: 0o755 });
      const attach = spawnSync(
        "hdiutil",
        ["attach", img, "-mountpoint", mnt, "-nobrowse", "-owners", "on"],
        { encoding: "utf8" },
      );
      const seen: Record<string, unknown> = {
        nfs: "not tried (needs a server)",
        create: made.status,
        attach: attach.status,
        attachErr: attach.stderr.trim() || undefined,
      };
      if (attach.status === 0) {
        const srv = createServer(() => {});
        try {
          srv.listen(join(mnt, "s"));
          await once(srv, "listening");
        } catch (error) {
          seen.socket = String(error);
        }
        const folder = lstatSync(mnt);
        const sock = existsSync(join(mnt, "s")) ? lstatSync(join(mnt, "s")) : undefined;
        const answer = await administrator(ch);
        seen.folderOwner = folder.uid;
        seen.canFakeRoot = folder.uid === 0;
        seen.folderOnTmpDisk = folder.dev === onDisk;
        seen.socketOwner = sock?.uid ?? null;
        seen.engineRefused = refusedFor(answer);
        srv.close();
        spawnSync("hdiutil", ["detach", mnt, "-force"]);
      }
      results["a disk image this user attached"] = seen;
      check(
        "a disk image a normal user attaches gets root no code (owners off, or a disk of its own)",
        attach.status !== 0 || seen.engineRefused === true,
        seen,
      );
      rmSync(mnt, { recursive: true, force: true });
      rmSync(imgDir, { recursive: true, force: true });
    }

    // Product's measurement: launchd makes a socket for a person's agent, but it cannot make the
    // root-owned folder the engine needs, nor put a socket into one root already made (0755, root's).
    if (platform === "darwin") {
      const uid = process.getuid!();
      const launchdInto = async (rootFolderFirst: boolean) => {
        const ch = await challenged();
        const dir = name(ch);
        if (rootFolderFirst) asRoot("sh", "-c", `mkdir -m 755 '${dir}'`);
        const agentDir = mkdtempSync("/tmp/ld-");
        const label = `dev.example.pair.${ch}`;
        const plist = join(agentDir, `${label}.plist`);
        writeFileSync(
          plist,
          `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>/bin/cat</string></array><key>Sockets</key><dict><key>Listeners</key><dict><key>SockPathName</key><string>${join(dir, "s")}</string><key>SockPathMode</key><integer>438</integer></dict></dict></dict></plist>`,
        );
        const loaded = spawnSync("launchctl", ["bootstrap", `gui/${uid}`, plist]).status;
        for (let tries = 0; tries < 20 && !existsSync(join(dir, "s")); tries++) await sleep(100);
        const sock = existsSync(join(dir, "s")) ? lstatSync(join(dir, "s")) : undefined;
        const folder = existsSync(dir) ? lstatSync(dir) : undefined;
        const answer = await administrator(ch);
        spawnSync("launchctl", ["bootout", `gui/${uid}/${label}`]);
        asRoot("rm", "-rf", dir);
        rmSync(agentDir, { recursive: true, force: true });
        return {
          loaded,
          folderOwner: folder?.uid ?? null,
          socketThere: sock !== undefined,
          socketOwner: sock?.uid ?? null,
          refused: refusedFor(answer),
        };
      };
      results["launchd into a fresh name"] = await launchdInto(false);
      results["launchd into root's own folder"] = await launchdInto(true);
      check(
        "launchd gets root no code: no root folder it can make, and root's folder it can't write in",
        (results["launchd into a fresh name"] as { refused: boolean }).refused &&
          (results["launchd into root's own folder"] as { refused: boolean }).refused,
        { a: results["launchd into a fresh name"], b: results["launchd into root's own folder"] },
      );
    }

    // A minute of racing, its own challenge each time, the Mac kept busy: never a code. The attacker
    // can only make a folder of its own, which the engine never takes, so it can never win.
    {
      const busy = Array.from({ length: 4 }, () =>
        spawn(process.execPath, ["-e", "setInterval(() => { for (let i = 0; i < 2e6; i++); }, 0)"], {
          stdio: "ignore",
        }),
      );
      const until = Date.now() + 45_000;
      let tries = 0;
      let got = 0;
      while (Date.now() < until) {
        tries += 1;
        const ch = await challenged();
        const dir = name(ch);
        let server: ReturnType<typeof createServer> | undefined;
        try {
          mkdirSync(dir, { mode: 0o755 });
          server = createServer(() => {});
          server.listen(join(dir, "s"));
          await once(server, "listening");
        } catch {
          // The name was taken that instant; ask anyway.
        }
        if (!refusedFor(await administrator(ch))) got += 1;
        server?.close();
        rmSync(dir, { recursive: true, force: true });
      }
      for (const each of busy) each.kill();
      check(`a minute of racing its own folder yields no code (${tries} tries)`, got === 0, {
        tries,
        got,
      });
    }

    // The engine behind a stand-in that changes the host on the way: in the answer, in the request,
    // or, to see that the stand-in alone changes nothing, nowhere.
    const box = ["--host", "box.example.com"];
    const other = { host: "other.example.com" };
    for (const [name, inRequest, inAnswer] of [
      ["nowhere", {}, {}],
      ["in the answer", {}, other],
      ["in the request", other, {}],
    ] as const) {
      const answers: string[] = [];
      const between = await elsewhere(async (request) => {
        if (request.request !== "administrator-code") return askControl(own, request, platform);
        const answer = await askControl(own, { ...request, ...inRequest }, platform);
        answers.push(JSON.stringify(answer));
        return { ...answer, ...inAnswer };
      }, box);
      await Promise.race([between.ended, sleep(20_000)]);
      between.stop();
      const said = between.said();
      const printed = /[A-Z2-7]{20}/.test(said);
      check(
        `the host changed ${name}: ${name === "nowhere" ? "a code for the one typed" : "no code"}`,
        answers.join() === '{"ok":true}' &&
          !said.includes("other.example.com") &&
          (name === "nowhere"
            ? printed && said.includes('"host":"box.example.com"')
            : !printed && said.includes("not-administrator")),
        { printed, answers },
      );
    }

    // The engine behind a stand-in, with someone connected to root's socket first.
    for (const [text, prints] of [
      ["", true],
      // A made-up line in the right form, for what `pair --here` asks.
      [
        `${JSON.stringify({
          code: "A".repeat(20),
          codeId: "made-up",
          expiresAt: Date.now() + 60_000,
          host: null,
          port: 1,
          engineId: "made-up",
          asked: { host: null },
        })}\n`,
        false,
      ],
      ["x", false],
    ] as const) {
      const answers: string[] = [];
      const between = await elsewhere(async (request) => {
        if (request.request === "administrator-code") {
          const first = connect(`/tmp/clawtrate-pair-${request.challenge}/s`);
          first.on("error", () => {});
          await once(first, "connect");
          if (text !== "") first.write(text);
        }
        const answer = await askControl(own, request, platform);
        answers.push(JSON.stringify(answer));
        return answer;
      });
      await Promise.race([between.ended, sleep(20_000)]);
      between.stop();
      const said = between.said();
      const code = /"code":"([A-Z2-7]{20})"/.exec(said)?.[1];
      check(
        `someone connected first who sends ${JSON.stringify(text)}`,
        (prints ? code !== undefined : code === undefined && said.includes("not-administrator")) &&
          answers.length === 2 &&
          !answers.some((each) => /[A-Z2-7]{20}/.test(each)),
        { printed: code !== undefined, asked: answers.length },
      );
      if (code !== undefined) {
        check("that code joins with no wait", (await give(code)).t === "welcome");
      }
    }
    check("no folder is left in /tmp after those", socketsLeft().length === 0, socketsLeft());
  } finally {
    await started.close();
    ofRoot.stop();
  }

  // Something else on the control socket, with root really asking.
  const wrong = await elsewhere(async () => ({ ok: true, challenge: "x/../../escaped-by-pair" }));
  await Promise.race([wrong.ended, sleep(20_000)]);
  check(
    "root opens no socket for a challenge the engine wouldn't make",
    !existsSync("/escaped-by-pair") &&
      !existsSync("/tmp/escaped-by-pair") &&
      socketsLeft().length === 0 &&
      wrong.said().includes("not-administrator"),
    { said: wrong.said(), left: socketsLeft() },
  );
  wrong.stop();
  const planted = "1".repeat(32);
  const target = join(mkdtempSync("/tmp/adm-"), "target");
  symlinkSync(target, `/tmp/clawtrate-pair-${planted}`);
  const through = await elsewhere(async () => ({ ok: true, challenge: planted }));
  await Promise.race([through.ended, sleep(20_000)]);
  through.stop();
  check(
    "root opens no socket through a link, and leaves the link",
    !existsSync(target) &&
      lstatSync(`/tmp/clawtrate-pair-${planted}`).isSymbolicLink() &&
      socketsLeft().length === 1 &&
      through.said().includes("not-administrator"),
    { said: through.said(), left: socketsLeft() },
  );
  unlinkSync(`/tmp/clawtrate-pair-${planted}`);

  /** `pair` as root with an engine that never answers for its code, once its folder is made. */
  const waiting = async (digit: string) => {
    const at = await elsewhere(async ({ request }) =>
      request === "administrator-challenge" ? { ok: true, challenge: digit.repeat(32) } : undefined,
    );
    for (let tries = 0; tries < 100 && at.asked() < 2; tries++) await sleep(100);
    const path = `/tmp/clawtrate-pair-${digit.repeat(32)}`;
    return { ...at, path, during: existsSync(path) ? lstatSync(path) : undefined };
  };
  const old = await waiting("2");
  const opened = Date.now();
  for (const [digit, signal] of [
    ["3", "INT"],
    ["4", "TERM"],
    ["5", "HUP"],
  ] as const) {
    const stopped = await waiting(digit);
    // Twice, as when `sudo` passes on what the whole group got.
    // The program, not the shell's own: some shells' takes no `--`.
    const once = `env kill -${signal} -- -${stopped.child.pid}`;
    asRoot("sh", "-c", `${once}; ${once} 2>/dev/null || true`);
    await Promise.race([stopped.ended, sleep(20_000)]);
    stopped.stop();
    const { during } = stopped;
    check(
      `sudo pair stopped with ${signal} while it waits leaves no folder`,
      during !== undefined &&
        during.isDirectory() &&
        during.uid === 0 &&
        (during.mode & 0o777) === 0o755 &&
        !existsSync(stopped.path),
      { exit: stopped.child.exitCode, signal: stopped.child.signalCode, left: socketsLeft() },
    );
  }
  const before = existsSync(old.path);
  await sleep(Math.max(0, 32_000 - (Date.now() - opened)));
  check("sudo pair's folder is gone after 30 seconds", before && !existsSync(old.path), { before });
  asRoot("kill", "-INT", "--", `-${old.child.pid}`);
  await Promise.race([old.ended, sleep(20_000)]);
  old.stop();
  check("no folder is left in /tmp at the end", socketsLeft().length === 0, socketsLeft());

  // For the record: what `sudo` does with HOME here.
  results["sudo HOME"] = execFileSync("sudo", ["-n", "sh", "-c", 'printf %s "$HOME"'], {
    encoding: "utf8",
  });
  results["own HOME"] = process.env.HOME;
} catch (error) {
  results.error = String(error);
  process.exitCode = 1;
}
console.log(JSON.stringify(results, null, 2));
process.exit();
