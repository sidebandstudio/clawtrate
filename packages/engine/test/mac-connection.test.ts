// Fake executables use only temporary files and the private descriptors they inherit.
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { macConnection } from "../src/mac/connection.ts";
import { teamRequirement } from "../src/update.ts";

const team = "ABCDE12345";
const unavailable = "Computer use is unavailable on this Mac.";
const desktop = `
const socket = new (require("node:net").Socket)({fd:3});
socket.on("error", () => process.exit(1));
socket.on("data", data => socket.write(data));
socket.write("attached");
setTimeout(()=>process.exit(2), 5000).unref();
`;

function fixture() {
  const lib = realpathSync(tempDir("mac-connection-"));
  const file = join(lib, "ClawtrateLink");
  const log = join(lib, "calls");
  const status = (text: string, code = 0) =>
    writeFileSync(join(lib, "plan"), JSON.stringify({ text, code }));
  writeFileSync(
    file,
    `#!${process.execPath}
const fs=require("node:fs");
const path=require("node:path");
const read=name=>path.join(__dirname,name);
const mode=process.argv[2] || "offer";
if (process.env.PATH!=="/usr/bin:/bin" || process.env.HOME || process.argv.length>3) process.exit(10);
const {text,code}=JSON.parse(fs.readFileSync(read("plan")));
const log=word=>fs.appendFileSync(read("calls"), word+"\\n");
log(mode);
if(text==="wait") {
  process.stdin.on("end",()=>log("cancelled")).resume();
} else if(mode==="--inspect") {
  process.stdout.write(text);
  process.exitCode=code;
} else if(mode==="--install") {
  const zip=fs.fstatSync(3);
  if(zip.nlink || fs.readFileSync(3,"utf8")!=="archive") process.exit(11);
  process.exitCode=code;
} else if (code) {
  process.exit(code);
} else {
  const app=require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(desktop)}],{stdio:["ignore","ignore","ignore",3]});
  app.unref();
}
`,
    { mode: 0o700 },
  );
  status("ready\n");
  const verify = vi.fn(async (_path: string, _rule: string, _stop: AbortSignal) => {});
  const connection = macConnection(lib, team, verify);
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  function archive() {
    const path = join(lib, "input");
    writeFileSync(path, "archive", { mode: 0o600 });
    const fd = openSync(path, "r");
    unlinkSync(path);
    onTestFinished(() => closeSync(fd));
    return fd;
  }
  return {
    lib,
    file,
    signal: controller.signal,
    controller,
    status,
    archive,
    verify,
    ...connection,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
  };
}

describe.runIf(process.platform !== "win32")("the private Mac child", () => {
  it("#3348: a Mac inspection accepts one exact status and rejects extra output or a failed child", async () => {
    const f = fixture();
    for (const state of ["ready", "locked", "display", "missing", "failed"]) {
      f.status(state + "\n");
      expect(await f.inspect(f.signal)).toBe(state);
    }
    for (const text of [
      "",
      "missing",
      "ready\n\n",
      "locked\nmissing\n",
      "MISSING\n",
      "unknown\n",
      "x".repeat(2048),
    ]) {
      f.status(text);
      expect(await f.inspect(f.signal)).toBe("failed");
    }
    f.status("missing\n", 1);
    expect(await f.inspect(f.signal)).toBe("failed");
    expect(f.verify).toHaveBeenCalledWith(
      f.file,
      teamRequirement(team) + ' and identifier "dev.clawtrate.engine.computer-link"',
      f.signal,
    );
    expect(new Set(f.calls())).toEqual(new Set(["--inspect"]));
  }, 20000);

  it("#3348: only a checked executable from this release can open a Mac connection", async () => {
    const f = fixture();
    expect(() => f.open(f.signal)).toThrow(unavailable);
    expect(await macConnection(f.lib, "invalid", f.verify).inspect(f.signal)).toBe("failed");
    expect(f.verify).not.toHaveBeenCalled();
    f.verify.mockRejectedValueOnce(new Error(f.file));
    expect(await f.inspect(f.signal)).toBe("failed");
    f.verify.mockImplementationOnce(async () => {
      appendFileSync(f.file, "\n");
    });
    expect(await f.inspect(f.signal)).toBe("failed");
    chmodSync(f.file, 0o777);
    expect(await f.inspect(f.signal)).toBe("failed");
    chmodSync(f.file, 0o700);
    renameSync(f.file, join(f.lib, "other"));
    symlinkSync("other", f.file);
    expect(await f.inspect(f.signal)).toBe("failed");
    expect(f.calls()).toEqual([]);
  });

  it("#3348: changing the Mac connection after inspection blocks launch and installation", async () => {
    const f = fixture();
    expect(await f.inspect(f.signal)).toBe("ready");
    appendFileSync(f.file, "\n");
    expect(() => f.open(f.signal)).toThrow(unavailable);
    f.status("missing\n");
    expect(await f.inspect(f.signal)).toBe("missing");
    appendFileSync(f.file, "\n");
    await expect(f.install(f.archive(), f.signal)).rejects.toThrow(unavailable);
    expect(f.calls()).toEqual(["--inspect", "--inspect"]);
  });

  it("#3348: installation can receive the unnamed archive only once for the same missing app request", async () => {
    const f = fixture();
    const fd = f.archive();
    await expect(f.install(fd, f.signal)).rejects.toThrow(unavailable);
    f.status("missing\n");
    expect(await f.inspect(f.signal)).toBe("missing");
    await expect(f.install(fd, new AbortController().signal)).rejects.toThrow(unavailable);
    await expect(f.install(fd, f.signal)).resolves.toBeUndefined();
    await expect(f.install(fd, f.signal)).rejects.toThrow(unavailable);
    expect(f.calls()).toEqual(["--inspect", "--install"]);
  });

  it("#3348: a later refusal retires a pending installation before the archive is handed over", async () => {
    const f = fixture();
    f.status("missing\n");
    expect(await f.inspect(f.signal)).toBe("missing");
    const waiting = Promise.withResolvers<void>();
    f.verify.mockImplementationOnce(() => waiting.promise);
    const install = f.install(f.archive(), f.signal);
    f.status("locked\n");
    expect(await f.inspect(new AbortController().signal)).toBe("locked");
    waiting.resolve();
    await expect(install).rejects.toThrow(unavailable);
    expect(f.calls()).toEqual(["--inspect", "--inspect"]);
  });

  it("#3348: a stale absence cannot offer an installation after the app is found", async () => {
    const f = fixture();
    const waiting = Promise.withResolvers<void>();
    f.verify.mockImplementationOnce(() => waiting.promise);
    const previous = f.inspect(f.signal);
    expect(await f.inspect(new AbortController().signal)).toBe("ready");
    f.status("missing\n");
    waiting.resolve();
    expect(await previous).toBe("failed");
    await expect(f.install(f.archive(), f.signal)).rejects.toThrow(unavailable);
    expect(f.calls()).toEqual(["--inspect", "--inspect"]);
  });

  it("#3348: competing approvals cannot send two installers or queue one behind the first", async () => {
    const f = fixture();
    f.status("missing\n");
    const other = new AbortController().signal;
    expect(await f.inspect(f.signal)).toBe("missing");
    expect(await f.inspect(other)).toBe("missing");
    const results = await Promise.allSettled([
      f.install(f.archive(), f.signal),
      f.install(f.archive(), other),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(f.calls()).toEqual(["--inspect", "--inspect", "--install"]);
  });

  it("#3348: a failed installation needs a new check and leaves that check usable", async () => {
    const f = fixture();
    f.status("missing\n");
    expect(await f.inspect(f.signal)).toBe("missing");
    const other = new AbortController().signal;
    expect(await f.inspect(other)).toBe("missing");
    f.status("", 1);
    await expect(f.install(f.archive(), f.signal)).rejects.toThrow(unavailable);
    f.status("missing\n");
    await expect(f.install(f.archive(), other)).rejects.toThrow(unavailable);
    expect(await f.inspect(other)).toBe("missing");
    await expect(f.install(f.archive(), other)).resolves.toBeUndefined();
    expect(f.calls()).toEqual(["--inspect", "--inspect", "--install", "--inspect", "--install"]);
  });

  it("#3348: Stop closes the installer’s lifetime descriptor before it can finish", async () => {
    const f = fixture();
    f.status("missing\n");
    expect(await f.inspect(f.signal)).toBe("missing");
    f.status("wait");
    const done = expect(f.install(f.archive(), f.signal)).rejects.toThrow(unavailable);
    await vi.waitFor(() => expect(f.calls()).toContain("--install"), { timeout: 5000 });
    f.controller.abort();
    await done;
    expect(f.calls()).toEqual(["--inspect", "--install", "cancelled"]);
  });

  it("#3348: Stop during a Mac status check cancels that child and cannot start another", async () => {
    const f = fixture();
    f.status("wait");
    const checked = f.inspect(f.signal);
    await vi.waitFor(() => expect(f.calls()).toContain("--inspect"), { timeout: 5000 });
    f.controller.abort();
    expect(await checked).toBe("failed");
    expect(await f.inspect(f.signal)).toBe("failed");
    expect(() => f.open(f.signal)).toThrow(unavailable);
    expect(f.calls()).toEqual(["--inspect", "cancelled"]);
  });

  it("#3348: the private Mac stream survives the short-lived helper and closes when the session ends", async () => {
    const f = fixture();
    expect(await f.inspect(f.signal)).toBe("ready");
    const stream = f.open(f.signal);
    expect(String((await once(stream, "data"))[0])).toBe("attached");
    const reply = once(stream, "data");
    stream.write("hello");
    expect(String((await reply)[0])).toBe("hello");
    const closed = once(stream, "close");
    f.controller.abort();
    await closed;
    expect(f.calls()).toEqual(["--inspect", "offer"]);
  });

  it("#3348: a failed handoff closes the Mac stream without trying to launch again", async () => {
    const f = fixture();
    expect(await f.inspect(f.signal)).toBe("ready");
    f.status("", 1);
    const stream = f.open(f.signal);
    stream.resume();
    await once(stream, "close");
    expect(() => f.open(f.signal)).toThrow(unavailable);
    expect(f.calls()).toEqual(["--inspect", "offer"]);
  });

  it("#3348: a later locked Mac check invalidates the earlier ready result", async () => {
    const f = fixture();
    expect(await f.inspect(f.signal)).toBe("ready");
    f.status("locked\n");
    expect(await f.inspect(f.signal)).toBe("locked");
    expect(() => f.open(f.signal)).toThrow(unavailable);
    expect(f.calls()).toEqual(["--inspect", "--inspect"]);
  });

  it.each(["copies", "outside", "absent", "old"] as const)(
    "#4270: the answer %s is its own, and takes back an earlier ready or missing one",
    async (state) => {
      const f = fixture();
      expect(await f.inspect(f.signal)).toBe("ready");
      f.status(state + "\n");
      expect(await f.inspect(f.signal)).toBe(state);
      expect(() => f.open(f.signal)).toThrow(unavailable);
      f.status("missing\n");
      expect(await f.inspect(f.signal)).toBe("missing");
      f.status(state + "\n");
      expect(await f.inspect(new AbortController().signal)).toBe(state);
      await expect(f.install(f.archive(), f.signal)).rejects.toThrow(unavailable);
      for (const text of [state, state + "\n/", state.toUpperCase() + "\n"]) {
        f.status(text);
        expect(await f.inspect(f.signal)).toBe("failed");
      }
      f.status(state + "\n", 1);
      expect(await f.inspect(f.signal)).toBe("failed");
    },
  );

  it("#3348: a cancelled Mac check cannot launch the app for another session", async () => {
    const f = fixture();
    const request = new AbortController();
    expect(await f.inspect(request.signal)).toBe("ready");
    request.abort();
    expect(() => f.open(f.signal)).toThrow(unavailable);
    expect(f.calls()).toEqual(["--inspect"]);
    expect(await f.inspect(f.signal)).toBe("ready");
    const stream = f.open(f.signal);
    expect(String((await once(stream, "data"))[0])).toBe("attached");
    const closed = once(stream, "close");
    f.controller.abort();
    await closed;
  });

  it("#3348: a late inspection cannot override a more recent display failure", async () => {
    const f = fixture();
    const waiting = Promise.withResolvers<void>();
    f.verify.mockImplementationOnce(() => waiting.promise);
    const first = f.inspect(f.signal);
    f.status("display\n");
    expect(await f.inspect(new AbortController().signal)).toBe("display");
    f.status("ready\n");
    waiting.resolve();
    expect(await first).toBe("failed");
    expect(() => f.open(f.signal)).toThrow(unavailable);
  });

  it("#3348: two successful overlapping inspections can share the Mac but cannot open it twice", async () => {
    const f = fixture();
    const waiting = Promise.withResolvers<void>();
    f.verify.mockImplementationOnce(() => waiting.promise);
    const first = f.inspect(f.signal);
    expect(await f.inspect(new AbortController().signal)).toBe("ready");
    const stream = f.open(f.signal);
    expect(String((await once(stream, "data"))[0])).toBe("attached");
    waiting.resolve();
    expect(await first).toBe("ready");
    expect(() => f.open(f.signal)).toThrow(unavailable);
    const closed = once(stream, "close");
    f.controller.abort();
    await closed;
  });
});
