// A program gets an empty working directory for each question. Questions with images use a
// private directory in this engine's home so an interrupted removal survives a restart.
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const ROOT = "question-previews";
const QUESTION = /^ask-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// The exclusive home lock excludes other engines. Also protect questions still closing in this
// process when the engine starts again, even if the home was spelled differently.
const active = new Set<string>();
type Log = (line: string) => void;

function report(log: Log | undefined, message: string) {
  try {
    log?.(message);
  } catch {
    // A logging failure cannot change the answer or stop cleanup of the next folder.
  }
}

async function privateRoot(home: string) {
  const root = join(home, ROOT);
  await mkdir(root, { mode: 0o700, recursive: true });
  if (!(await lstat(root)).isDirectory()) throw new Error("Question storage is unavailable.");
  return root;
}

export async function questionFolder(home: string, images: boolean) {
  if (!images) return mkdtemp(join(tmpdir(), "clawtrate-ask-"));
  const root = await privateRoot(home);
  const name = "ask-" + randomUUID();
  const path = join(root, name);
  active.add(name);
  try {
    await mkdir(path, { mode: 0o700 });
    return path;
  } catch (error) {
    active.delete(name);
    throw error;
  }
}

export async function removeQuestionFolder(path: string, log?: Log) {
  try {
    const remove = () => rm(path, { recursive: true, force: true, maxRetries: 2 });
    await remove().catch(remove);
  } catch {
    // Leave the private folder in place for the next start. Never log the path or file names.
    report(log, "A temporary question folder could not be removed.");
  } finally {
    active.delete(basename(path));
  }
}

/** Called after taking the home lock and before accepting questions. Never scan a shared folder. */
export async function recoverQuestionFolders(home: string, log?: Log) {
  try {
    const root = join(home, ROOT);
    if (!(await lstat(root)).isDirectory()) return;
    for (const item of await readdir(root, { withFileTypes: true })) {
      if (item.isDirectory() && QUESTION.test(item.name) && !active.has(item.name))
        await removeQuestionFolder(join(root, item.name), log);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      report(log, "Temporary question folders could not be checked.");
  }
}
