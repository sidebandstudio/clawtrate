// What happens when something changes the folder between two steps of a call: each test hooks
// one file-system call the module makes and changes the folder just before it runs.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type * as nodeFs from "node:fs";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { BOT_FILE_MAX_BYTES } from "../../src/wire/frames.ts";
import {
  BotError,
  createBot,
  listBots,
  readBotFile,
  turnText,
  readBot,
  writeBot,
  writeBotFile,
} from "../../src/index.ts";

interface Step {
  name: string;
  args: unknown[];
}

const hooks = vi.hoisted(() => ({
  before: undefined as ((step: Step) => void) | undefined,
  after: undefined as ((step: Step, result: unknown) => void) | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof nodeFs>();
  const wrapped: Record<string, unknown> = { ...fs };
  for (const name of [
    "fsyncSync",
    "mkdirSync",
    "openSync",
    "readFileSync",
    "readSync",
    "renameSync",
    "writeFileSync",
  ] as const) {
    const real = fs[name] as (...args: unknown[]) => unknown;
    wrapped[name] = (...args: unknown[]) => {
      hooks.before?.({ name, args });
      const result = real(...args);
      hooks.after?.({ name, args }, result);
      return result;
    };
  }
  return wrapped;
});

/** Runs `change` once, just before the first call `matches`. */
function beforeStep(matches: (step: Step) => boolean, change: () => void): void {
  hooks.before = (step) => {
    if (!matches(step)) return;
    hooks.before = undefined;
    change();
  };
  onTestFinished(() => {
    hooks.before = undefined;
  });
}

const pathIs =
  (name: string, test: (path: string) => boolean, argument = 0) =>
  (step: Step) =>
    step.name === name && typeof step.args[argument] === "string" && test(step.args[argument]);

const refusal = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    if (error instanceof BotError) return error.code;
    throw error;
  }
  return undefined;
};

/** A bot with a real `memory/` and `skills/`, and beside the root a folder it must never reach. */
function setUp() {
  const parent = tempDir("bots-steps-");
  const root = join(parent, "bots");
  const outside = join(parent, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.md"), "secret");
  const { id } = createBot(root, { name: "Ada", job: "Job.", agent: "codex" });
  const folder = join(root, id);
  mkdirSync(join(folder, "memory"));
  writeFileSync(join(folder, "memory", "secret.md"), "inside");
  mkdirSync(join(folder, "skills"));
  /** Puts a link to the outside folder where `name` was, as a bot's agent could. */
  const swap = (name: string) => () => {
    renameSync(join(folder, name), join(folder, `${name}-real`));
    symlinkSync(outside, join(folder, name), process.platform === "win32" ? "junction" : "dir");
  };
  const outsideIsUntouched = () => {
    expect(readdirSync(outside)).toEqual(["secret.md"]);
    expect(readFileSync(join(outside, "secret.md"), "utf8")).toBe("secret");
  };
  return { root, id, folder, swap, outsideIsUntouched };
}

describe("a folder swapped for a link in the middle of a call", () => {
  it("is refused by a read after the check", () => {
    const { root, id, swap } = setUp();
    beforeStep(
      pathIs("openSync", (path) => path.endsWith("secret.md")),
      swap("memory"),
    );
    expect(refusal(() => readBotFile(root, id, "memory/secret.md"))).toBe("invalid");
  });

  it("is refused by a write once its new file is made, which is then removed", () => {
    const { root, id, swap, outsideIsUntouched } = setUp();
    beforeStep(
      (step) =>
        pathIs("openSync", (path) => path.includes(".pwn.md."))(step) ||
        pathIs("writeFileSync", (path) => path.includes(".pwn.md."))(step),
      swap("memory"),
    );
    expect(refusal(() => writeBotFile(root, id, "memory/pwn.md", "x", null))).toBe("invalid");
    outsideIsUntouched();
  });

  it("is refused by a write just before its rename, and nothing is left outside", () => {
    const { root, id, folder, swap, outsideIsUntouched } = setUp();
    beforeStep(
      pathIs("renameSync", (path) => path.includes(".pwn.md.")),
      swap("memory"),
    );
    expect(refusal(() => writeBotFile(root, id, "memory/pwn.md", "x", null))).toBe("invalid");
    outsideIsUntouched();
    expect(existsSync(join(folder, "memory-real", "pwn.md"))).toBe(false);
  });

  it("is refused when a folder is made, and the folder made outside is removed", () => {
    const { root, id, folder, swap, outsideIsUntouched } = setUp();
    beforeStep(
      pathIs("mkdirSync", (path) => dirname(path) === join(folder, "skills")),
      swap("skills"),
    );
    expect(refusal(() => writeBotFile(root, id, "skills/new/SKILL.md", "x", null))).toBe("invalid");
    outsideIsUntouched();
  });
});

describe("other changes between two steps", () => {
  it("does not hang on a pipe put in place of a file after its check", async () => {
    const { root, id, folder } = setUp();
    const memory = join(folder, "MEMORY.md");
    const pipe = process.platform === "win32" ? await windowsPipe() : undefined;
    let writer: ReturnType<typeof spawn> | undefined;
    beforeStep(
      pathIs("openSync", (path) => path === memory),
      () => {
        rmSync(memory);
        if (pipe !== undefined) {
          symlinkSync(pipe, memory, "file");
          return;
        }
        makePipe(memory);
        // Opens the pipe for writing after two seconds, so a read that waits does not wait for good.
        const code = `setTimeout(() => { try { require("node:fs").openSync(process.argv[1], require("node:fs").constants.O_WRONLY | require("node:fs").constants.O_NONBLOCK); } catch {} }, 2000);`;
        writer = spawn(process.execPath, ["-e", code, memory], { stdio: "ignore" });
      },
    );
    const started = Date.now();
    expect(refusal(() => readBotFile(root, id, "MEMORY.md"))).toBe("invalid");
    expect(Date.now() - started).toBeLessThan(1000);
    if (writer !== undefined && writer.exitCode === null) await once(writer, "exit");
  });

  it("refuses a write held to a hash when the file changes just before the rename", () => {
    const { root, id, folder } = setUp();
    const memory = join(folder, "MEMORY.md");
    const { hash } = readBotFile(root, id, "MEMORY.md");
    // The new file is flushed just before the last check and the rename.
    beforeStep(
      (step) => step.name === "fsyncSync",
      () => writeFileSync(memory, "The agent's edit."),
    );
    expect(refusal(() => writeBotFile(root, id, "MEMORY.md", "Mine.", hash))).toBe("changed");
    expect(readFileSync(memory, "utf8")).toBe("The agent's edit.");
    expect(readdirSync(folder).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("gives a create that loses its folder name to another the next name", () => {
    const parent = tempDir("bots-steps-");
    const root = join(parent, "bots");
    mkdirSync(root);
    const taken = join(root, "ada");
    beforeStep(
      (step) =>
        pathIs("mkdirSync", (path) => path === taken)(step) ||
        pathIs("renameSync", (path) => path === taken, 1)(step),
      () => {
        mkdirSync(taken);
        writeFileSync(join(taken, "theirs.md"), "theirs");
      },
    );
    expect(createBot(root, { name: "Ada", job: "", agent: "codex" }).id).toBe("ada-2");
    expect(readFileSync(join(taken, "theirs.md"), "utf8")).toBe("theirs");
  });

  it("leaves no bot when create fails at its last step", () => {
    const parent = tempDir("bots-steps-");
    const root = join(parent, "bots");
    mkdirSync(root);
    beforeStep(
      pathIs("renameSync", (path) => path === join(root, "ada"), 1),
      () => {
        throw new Error("crashed");
      },
    );
    expect(() => createBot(root, { name: "Ada", job: "Job.", agent: "codex" })).toThrow(BotError);
    expect(readdirSync(root)).toEqual([]);
    expect(listBots(root)).toEqual({ bots: [], notBots: [] });
    expect(createBot(root, { name: "Ada", job: "Job.", agent: "codex" }).id).toBe("ada");
  });

  it("flushes each new file before its rename and, on POSIX, the folder after it", () => {
    const parent = tempDir("bots-steps-");
    const root = join(parent, "bots");
    mkdirSync(root);
    const opened = new Map<number, string>();
    const log: string[] = [];
    hooks.after = (step, result) => {
      if (step.name === "openSync") opened.set(result as number, String(step.args[0]));
      if (step.name === "fsyncSync") log.push(`flush ${opened.get(step.args[0] as number)}`);
      if (step.name === "renameSync")
        log.push(`rename ${String(step.args[0])} ${String(step.args[1])}`);
    };
    onTestFinished(() => {
      hooks.after = undefined;
    });

    const { id } = createBot(root, { name: "Ada", job: "", agent: "codex" });
    const created = log.findIndex(
      (line) => line.startsWith("rename") && line.endsWith(join(root, id)),
    );
    const temp = log[created]?.split(" ")[1] ?? "";
    for (const file of ["AGENTS.md", "SOUL.md", "MEMORY.md", "CLAUDE.md", "bot.json"]) {
      expect(log.slice(0, created)).toContain(`flush ${join(temp, file)}`);
    }
    if (process.platform !== "win32") {
      expect(log.slice(0, created)).toContain(`flush ${temp}`);
      expect(log.slice(created + 1)).toContain(`flush ${root}`);
    }

    log.length = 0;
    writeBot(root, id, { ...readBot(root, id), name: "Ada Two" });
    const renamed = log.findIndex((line) => line.startsWith("rename"));
    const written = log[renamed]?.split(" ")[1] ?? "";
    expect(written).toContain(".bot.json.");
    expect(log.slice(0, renamed)).toContain(`flush ${written}`);
    if (process.platform !== "win32") {
      expect(log.slice(renamed + 1)).toContain(`flush ${join(root, id)}`);
    }
  });

  it("reads MEMORY.md for a turn only as far as a memory file can be long", () => {
    const { root, id, folder } = setUp();
    writeFileSync(join(folder, "MEMORY.md"), "m".repeat(4 * 1024 * 1024));
    let bytes = 0;
    hooks.after = (step, result) => {
      if (step.name === "readSync") bytes += result as number;
      if (step.name === "readFileSync") bytes += (result as { length: number }).length;
    };
    onTestFinished(() => {
      hooks.after = undefined;
    });
    turnText(root, id);
    expect(bytes).toBeLessThan(BOT_FILE_MAX_BYTES + 64 * 1024);
  });
});

// Windows named pipes live outside the file system. A file link lets the open reach a real pipe.
async function windowsPipe(): Promise<string> {
  const path = `\\\\.\\pipe\\bots-steps-${randomUUID()}`;
  const server = createServer((socket) => socket.destroy());
  onTestFinished(() => {
    server.close();
  });
  server.listen(path);
  await once(server, "listening");
  return path;
}

function makePipe(path: string): void {
  // Node has no call that makes a pipe; mkfifo is on macOS and Linux.
  const result = spawnSync("mkfifo", [path]);
  if (result.status !== 0) throw new Error("mkfifo failed");
}
