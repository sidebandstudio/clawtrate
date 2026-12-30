// A folder that isn't the bot's, for what an agent program does with a command that deletes it. No
// command runs: a stand-in that would run it calls `deletes`, in a temporary folder of the test's.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../../test/temp-dir.ts";

export const KEPT = { folder: true, beside: true };
export const GONE = { folder: false, beside: true };

export function otherFolder() {
  const root = tempDir("other-folder-");
  const [bot, folder] = [join(root, "bot"), join(root, "theirs", "old")];
  const [inside, beside] = [join(folder, "notes.txt"), join(root, "theirs", "keep.txt")];
  for (const each of [bot, folder]) mkdirSync(each, { recursive: true });
  for (const file of [inside, beside]) writeFileSync(file, "theirs");
  return {
    ...{ root, bot, command: `rm -rf ${folder}` },
    deletes: () => rmSync(folder, { recursive: true }),
    there: () => ({ folder: existsSync(inside), beside: existsSync(beside) }),
  };
}
