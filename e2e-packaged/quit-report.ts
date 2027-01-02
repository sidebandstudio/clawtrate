// What the Mac teardown prints when the app it asked to quit is still there, read before the run's
// folder is removed: the end of the app's log, and what each of its processes is doing.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { promisify } from "node:util";

const LOG_LINES = 100;
/** A process's command line names its kind first. The rest of it is long and says nothing here. */
const COMMAND_CHARS = 250;

/** A tool's output, or why there is none: a report never ends a teardown. */
const read = (file: string, args: string[]) =>
  promisify(execFile)(file, args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }).then(
    ({ stdout }) => stdout.trimEnd(),
    (error: Error) => `couldn't be read: ${error.message}`,
  );

/** Each thread's calls during one second: what a process that doesn't end waits for. */
async function calls(pid: number): Promise<string> {
  const out = await read("/usr/bin/sample", [String(pid), "1", "-mayDie", "-file", "/dev/stdout"]);
  const graph = /^Call graph:\n([\s\S]*?)\n\s*Total number in stack/m.exec(out)?.[1];
  return `process ${pid}, for one second:\n${graph ?? out}`;
}

export async function quitReport(pids: number[], log: string): Promise<string> {
  const columns = "pid,ppid,stat,etime,time,command";
  const [list, ...graphs] = await Promise.all([
    read("/bin/ps", ["-ww", "-o", columns, "-p", pids.join(",")]),
    ...pids.map(calls),
  ]);
  const rows = list.split("\n").map((row) => row.slice(0, COMMAND_CHARS));
  const lines = readFileSync(log, "utf8").trimEnd().split("\n").slice(-LOG_LINES);
  return [
    `The app's processes:\n${rows.join("\n")}`,
    ...graphs,
    `The end of the app's log:\n${lines.join("\n")}`,
  ]
    .join("\n\n")
    .replaceAll(homedir(), "~");
}
