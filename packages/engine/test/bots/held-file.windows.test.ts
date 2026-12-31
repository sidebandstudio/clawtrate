// A bot's file that another program has open for itself alone, on a real Windows disk: a look at the
// bot's folder can't read it, and still sees that it is as it was.
import { closeSync, constants, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { createBot } from "../../src/bots/index.ts";
import { ownFiles, sameUnread } from "../../src/bots/own-files.ts";

/** libuv's `UV_FS_O_EXLOCK`: no other handle to the file may be opened. */
const ALONE = 0x10000000;

it.runIf(process.platform === "win32")(
  "#6170: a file another program has open on Windows can't be read, and is seen to be as it was before and after",
  () => {
    const root = tempDir("held-file-");
    const { id } = createBot(root, { name: "Notes", job: "", agent: "codex" });
    const file = join(root, id, "AGENTS.md");
    writeFileSync(file, "Be kind.\n");
    const look = () => ownFiles(root, id).files.get("AGENTS.md")!;
    const before = look();
    expect(before.unread).toBeUndefined();
    let held: number | undefined = openSync(file, constants.O_RDONLY | ALONE);
    onTestFinished(() => {
      if (held !== undefined) closeSync(held);
    });
    expect(() => readFileSync(file)).toThrow(/EBUSY|EPERM|EACCES/);
    const during = look();
    expect(during.unread).toBe(true);
    expect(sameUnread(before, during)).toBe(true);
    closeSync(held);
    held = undefined;
    const after = look();
    expect(after).toEqual(before);
    expect(sameUnread(during, after)).toBe(true);
  },
);
