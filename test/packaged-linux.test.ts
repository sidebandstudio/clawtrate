// The Linux launch check's own reading (e2e-packaged/linux.ts): the session it refuses to run in,
// what it says when Chromium found no sandbox, and how it reads a desktop entry and the processes
// under the app.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  confinement,
  desktopEntry,
  linuxSessionProblem,
  processTree,
  sandboxRefusal,
  stillRunning,
  type TreeProcess,
  underDbusRunSession,
  underXvfbRun,
} from "../e2e-packaged/linux.ts";

describe("the Linux launch check", () => {
  it("#6985: runs only on an X server and a session bus of the run's own", () => {
    const own = "unix:path=/tmp/dbus-0123456789,guid=00112233445566778899aabbccddeeff";
    const check = (env: NodeJS.ProcessEnv, ownBus = true, ownDisplay = true) =>
      linuxSessionProblem({ DISPLAY: ":99", ...env }, 1000, ownBus, ownDisplay);
    expect(check({ DBUS_SESSION_BUS_ADDRESS: own })).toBeNull();
    // No X server, or one xvfb-run did not start, such as the person's own display.
    expect(linuxSessionProblem({ DBUS_SESSION_BUS_ADDRESS: own }, 1000, true, true)).toMatch(
      /xvfb-run -a/,
    );
    expect(check({ DISPLAY: ":0", DBUS_SESSION_BUS_ADDRESS: own }, true, false)).toMatch(
      /xvfb-run -a/,
    );
    // Outside dbus-run-session any bus is refused, or none, which the app could find itself:
    // a session bus can live at any path, as one dbus-launch starts does.
    for (const address of [
      own,
      "unix:abstract=/tmp/dbus-0123456789,guid=00112233445566778899aabbccddeeff",
      "unix:runtime=yes",
      "tcp:host=localhost,port=1234",
      undefined,
    ])
      expect(check({ DBUS_SESSION_BUS_ADDRESS: address }, false), String(address)).toMatch(
        /dbus-run-session/,
      );
    // Even under dbus-run-session, the account's own bus is refused.
    for (const account of [
      "unix:path=/run/user/1000/bus",
      "unix:guid=00112233445566778899aabbccddeeff,path=/run/user/1000/bus",
      `${own};unix:path=/run/user/1000/bus`,
      // The same path, written another way.
      "unix:path=/run/user/1000/../1000/bus",
      "unix:path=/run/user/1000/%62us",
      // One the check can't read.
      "unix:path=/tmp/%zz",
    ])
      expect(check({ DBUS_SESSION_BUS_ADDRESS: account }), account).toMatch(/dbus-run-session/);
    expect(
      check({
        XDG_RUNTIME_DIR: "/var/run/me",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/var/run/me/bus",
      }),
    ).toMatch(/dbus-run-session/);
    // A bus the check can't place is the one dbus-run-session started.
    for (const unplaced of [
      "unix:abstract=/tmp/dbus-0123456789,guid=00112233445566778899aabbccddeeff",
      "unix:runtime=yes",
      "unix:tmpdir=/tmp",
      "tcp:host=localhost,port=1234",
    ])
      expect(check({ DBUS_SESSION_BUS_ADDRESS: unplaced }), unplaced).toBeNull();
  });

  it.runIf(process.platform === "linux")(
    "#6985: knows a session bus that dbus-run-session started from the processes above the run",
    async () => {
      // A stand-in named dbus-run-session, with a child of its own as the check would be.
      const standIn = spawn(
        process.execPath,
        [
          "-e",
          `const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); console.log(c.pid); process.stdin.on("end", () => { c.kill(); process.exit(); }); process.stdin.resume()`,
        ],
        { argv0: "dbus-run-session", stdio: ["pipe", "pipe", "ignore"] },
      );
      const ended = once(standIn, "exit");
      try {
        const [line] = (await once(standIn.stdout!, "data")) as [Buffer];
        const child = Number(line.toString().trim());
        expect(underDbusRunSession(standIn.pid)).toBe(true);
        expect(underDbusRunSession(child)).toBe(true);
        // An ordinary process is under one only if this run is.
        const ordinary = underDbusRunSession(process.pid);
        expect(underDbusRunSession(process.ppid)).toBe(ordinary);
        expect(underDbusRunSession(1)).toBe(false);
      } finally {
        standIn.stdin!.end();
        await ended;
      }
    },
  );

  it.runIf(process.platform === "linux")(
    "#6985: knows an X server that xvfb-run, a script, started from the processes above the run",
    async () => {
      // A stand-in script named xvfb-run, which runs as its interpreter with its path second.
      const dir = mkdtempSync(join(tmpdir(), "clawtrate-xvfb-"));
      const script = join(dir, "xvfb-run");
      writeFileSync(
        script,
        `console.log(process.pid); process.stdin.on("end", () => process.exit()); process.stdin.resume()`,
      );
      const standIn = spawn(process.execPath, [script], { stdio: ["pipe", "pipe", "ignore"] });
      const ended = once(standIn, "exit");
      try {
        await once(standIn.stdout!, "data");
        expect(underXvfbRun(standIn.pid)).toBe(true);
        expect(underXvfbRun(1)).toBe(false);
      } finally {
        standIn.stdin!.end();
        await ended;
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("#6985: says that Chromium stopped for want of a sandbox, in words of its own", () => {
    for (const line of [
      "[1:1:FATAL:setuid_sandbox_host.cc] The SUID sandbox helper binary was found, but is not configured correctly. Rather than run without sandboxing I'm aborting now. You need to make sure that /tmp/x/chrome-sandbox is owned by root and has mode 4755.",
      "[1:1:FATAL:zygote_host_impl_linux.cc] No usable sandbox! If you are running on Ubuntu 23.10+ or another Linux distro that has disabled unprivileged user namespaces with AppArmor, see /tmp/x. If you want to live dangerously and need an immediate workaround, you can try using --no-sandbox.",
    ]) {
      const said = sandboxRefusal(`[engine agents] scripted\n${line}\n`);
      expect(said).toMatch(/chrome-sandbox to root with mode 4755/);
      expect(said).toMatch(/Never --no-sandbox\.$/);
      expect(said).not.toContain("/tmp/x");
    }
    expect(sandboxRefusal("[engine agents] scripted\n")).toBeNull();
  });

  it("#6985: reads the keys of a desktop entry's own group, the first of each", () => {
    const entry = desktopEntry(
      [
        "[Desktop Entry]",
        "Name=Clawtrate",
        "Exec=/opt/Clawtrate/clawtrate -- %u",
        "# MimeType=text/plain",
        "MimeType=x-scheme-handler/clawtrate;",
        "Name[fr]=Clawtrate",
        "Name=Another",
        "",
        "[Desktop Action new]",
        "Exec=/elsewhere",
      ].join("\n"),
    );
    expect(Object.fromEntries(entry)).toEqual({
      Name: "Clawtrate",
      Exec: "/opt/Clawtrate/clawtrate -- %u",
      MimeType: "x-scheme-handler/clawtrate;",
      "Name[fr]": "Clawtrate",
    });
  });

  it.runIf(process.platform === "linux")(
    "#6985: finds every process under the app, at any depth, and sees each one end",
    async () => {
      // A child that starts a grandchild, as Chromium's zygotes start the renderers, and ends it
      // when the test writes to the child.
      const grandchild = "setInterval(() => {}, 999)";
      const child = spawn(
        process.execPath,
        [
          "-e",
          `const g = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" }); process.stdin.on("data", () => g.kill()); setInterval(() => {}, 1000)`,
        ],
        { stdio: ["pipe", "ignore", "ignore"] },
      );
      const ended = once(child, "exit");
      let tree: TreeProcess[] = [];
      try {
        await expect
          .poll(() => {
            tree = processTree(child.pid!);
            return tree.length;
          })
          .toBe(2);
        expect(tree[0]!.pid).toBe(child.pid);
        expect(tree[1]!.command).toContain(grandchild);
        expect(stillRunning(tree)).toEqual(tree.map(({ pid }) => pid));
        // A process with the same PID that started at another time is another process.
        expect(stillRunning([{ ...tree[0]!, start: "0" }])).toEqual([]);
        expect(confinement(child.pid!).nspid[0]).toBe(child.pid);
        child.stdin!.write("end\n");
        await expect.poll(() => stillRunning(tree), { timeout: 10_000 }).toEqual([child.pid]);
        child.kill();
        await ended;
        expect(stillRunning(tree)).toEqual([]);
      } finally {
        // Only what this test started, by PID: the child and the grandchild it started.
        for (const pid of stillRunning(tree).reverse()) process.kill(pid, "SIGKILL");
        child.kill("SIGKILL");
      }
    },
  );
});
