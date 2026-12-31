// How the import reads what it copies out of the other product's home: a bot's single files, and a
// skill's folder. The home was read before, so each file and folder is checked to be the one read
// then, and the bytes come from the file that was checked, never from its path again.
import { lstatSync, readdirSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import {
  entryId,
  folderId,
  OPEN_PLAIN,
  unchanged,
  WHY,
  whyNotThatFile,
  type SeenFolder,
} from "@clawtrate/import";
import { codeOf, isNewPlainName, isSampleEnv } from "../bots/files.ts";
import { folderNameSays, keyKindByName } from "../key-files/index.ts";

export type Read =
  | Uint8Array
  | "missing"
  | "too-large"
  | "unreadable"
  | "not-plain"
  /** Another file is there than the one listed, or a folder on the way is another. */
  | "changed";

/**
 * Every file the import copies is read here: opened without following a link, refused unless the
 * open descriptor is the plain file at `path` with one name and at most `max` bytes, and streamed
 * from it. With `id` it must be the file listed before, and each of `folders`, the ones it is in,
 * the folder listed.
 */
export async function readSource(
  path: string,
  max: number,
  id?: string,
  folders: readonly SeenFolder[] = [],
): Promise<Read> {
  let handle: FileHandle;
  try {
    handle = await open(path, OPEN_PLAIN);
  } catch (error) {
    if (!unchanged(folders)) return "changed";
    const code = codeOf(error);
    return code === "ENOENT" ? "missing" : code === "ELOOP" ? "not-plain" : "unreadable";
  }
  try {
    const stat = await handle.stat({ bigint: true });
    if (!unchanged(folders)) return "changed";
    const why = whyNotThatFile(path, stat, id);
    if (why !== undefined) return why === WHY.changed ? "changed" : "not-plain";
    if (stat.size > max) return "too-large";
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      size += (chunk as Buffer).length;
      if (size > max) return "too-large";
      parts.push(chunk as Buffer);
    }
    return Buffer.concat(parts);
  } catch {
    return "unreadable";
  } finally {
    await handle.close();
  }
}

export interface SkillFile {
  /** Its place under the skill's folder. */
  parts: string[];
  path: string;
  size: number;
  id: string;
  /** Whether it may be run, as a script a skill starts by its path must. */
  runs: boolean;
  /** The folders it is in, the skill's own first. */
  folders: readonly SeenFolder[];
}

/**
 * A skill folder's plain files, its `SKILL.md` first; what is not copied is left, a key file among
 * them, which is known by its name here and never opened. A program's own folder for sign-ins, such
 * as `.ssh`, is left as one, by its name, and not listed. Throws when the skill's folder is not the
 * one the home's reader found, or a folder in it changes while it is listed.
 */
export function skillFiles(
  skill: SeenFolder,
  leave: (code: string, where: string) => void,
): SkillFile[] {
  const files: SkillFile[] = [];
  const confirm = (folders: readonly SeenFolder[]) => {
    if (!unchanged(folders)) throw new Error("A skill's folder changed while it was listed.");
  };
  const visit = (parts: string[], folders: readonly SeenFolder[]) => {
    const at = folders.at(-1)!.path;
    confirm(folders);
    const entries = readdirSync(at, { withFileTypes: true });
    confirm(folders);
    for (const entry of entries) {
      const path = join(at, entry.name);
      const own = [...parts, entry.name];
      const fits = isNewPlainName(entry.name);
      if (entry.isDirectory() && fits) {
        const id = folderId(path);
        if (id === undefined) throw new Error("A skill's folder changed while it was listed.");
        visit(own, [...folders, { path, id }]);
      } else if (
        keyKindByName(own) !== undefined ||
        (entry.isDirectory() && folderNameSays(entry.name) === "sign-ins")
      )
        leave("skillSecretFiles", path);
      else if (entry.isSymbolicLink()) leave("skillLinks", path);
      else if (!entry.isFile() || !(fits || isSampleEnv(entry.name)))
        leave("skillOtherFiles", path);
      else {
        const stat = lstatSync(path, { bigint: true });
        const runs = (stat.mode & 0o111n) !== 0n;
        files.push({ parts: own, path, size: Number(stat.size), id: entryId(stat), runs, folders });
      }
    }
  };
  visit([], [skill]);
  return files.sort((a, b) => Number(isSkillsOwn(b)) - Number(isSkillsOwn(a)));
}

/** Whether a file is the skill's `SKILL.md`, in any letters: some disks ignore their case. */
export const isSkillsOwn = ({ parts }: Pick<SkillFile, "parts">): boolean =>
  parts.length === 1 && parts[0]?.toLowerCase() === "skill.md";
