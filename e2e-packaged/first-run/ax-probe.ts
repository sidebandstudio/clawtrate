// TEMPORARY diagnostic for a throwaway pull request, never merged: what the conversation looks
// like to Accessibility. It publishes roles, subroles, DOM ids and classes, short labels that
// pass a strict shape, and for every text only its length and whether it is or holds the
// scripted reply or the sent message. Never a text itself.
import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { privateText } from "./screens.ts";

const run = promisify(execFile);
const ROLE = /^AX[A-Za-z]{0,40}$/;
const NAME = /^[A-Za-z0-9_ -]{0,120}$/;
const LABEL = /^[A-Za-z0-9 .,:·'’?!()-]{0,60}$/;

function textFacts(text: string, reply: string, message: string) {
  const of = (needle: string) => (text === needle ? "eq" : text.includes(needle) ? "has" : "no");
  return `len=${text.length} reply=${of(reply)} message=${of(message)}`;
}

/** One public line per node of the raw tree dump. */
export function sanitizeTree(rawTree: string, reply: string, message: string): string[] {
  return rawTree.split("\n").flatMap((line) => {
    if (!line) return [];
    const [
      depth = "",
      role = "",
      subrole = "",
      id = "",
      classes = "",
      desc = "",
      title = "",
      ...rest
    ] = line.split("\t");
    const value = rest.join("\t");
    const name = (text: string) =>
      text === "" ? "" : NAME.test(text) && !privateText(text) ? text : "[other]";
    const label = (text: string) =>
      text === "" || text === "missing value"
        ? ""
        : text.includes(reply) || text.includes(message) || !LABEL.test(text) || privateText(text)
          ? `[${textFacts(text, reply, message)}]`
          : text;
    const fields = [
      /^\d{1,3}$/.test(depth) ? depth : "?",
      ROLE.test(role) ? role : "?",
      ROLE.test(subrole) ? subrole : subrole ? "?" : "",
      `id=${name(id)}`,
      `class=${name(classes)}`,
      `desc=${label(desc)}`,
      `title=${label(title)}`,
      value === "" || value === "missing value"
        ? "value="
        : `value=[${textFacts(value, reply, message)}]`,
    ];
    return [fields.join("\t")];
  });
}

/** How a read of one mode goes: its time, and only a fixed class and number when it fails. */
export async function timedRead(script: string, pid: number, mode: string, timeout: number) {
  const start = performance.now();
  try {
    const { stdout } = await run("/usr/bin/osascript", [script, String(pid), mode, ""], {
      timeout,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { ms: Math.round(performance.now() - start), outcome: "ok", stdout };
  } catch (error) {
    const e = error as { killed?: boolean; stderr?: string };
    const number = /\((-?\d{1,6})\)\s*$/.exec(String(e.stderr ?? "").trim())?.[1] ?? "none";
    return {
      ms: Math.round(performance.now() - start),
      outcome: e.killed ? "timeout" : `error ${number}`,
      stdout: "",
    };
  }
}

export async function probe(
  out: string,
  raw: string,
  script: string,
  pid: number,
  moment: string,
  reply: string,
  message: string,
) {
  const file = join(out, "ax-tree.txt");
  const rawFile = join(raw, "ax-tree-raw.txt");
  appendFileSync(file, `== ${moment}\n`);
  for (const mode of ["read", "transcript", "read", "transcript"]) {
    const result = await timedRead(script, pid, mode, 12_000);
    const lines = result.stdout.split("\n");
    const facts =
      mode === "transcript"
        ? `found=${lines.includes("AXTranscript\tfound")} replyLines=${lines.filter((l) => l.includes(reply)).length}`
        : `lines=${lines.length} replyLines=${lines.filter((l) => l.includes(reply)).length}`;
    appendFileSync(file, `timed\t${mode}\t${result.ms}ms\t${result.outcome}\t${facts}\n`);
  }
  const tree = await timedRead(script, pid, "tree", 180_000);
  appendFileSync(file, `timed\ttree\t${tree.ms}ms\t${tree.outcome}\n`);
  appendFileSync(rawFile, `== ${moment}\n${tree.stdout}\n`);
  appendFileSync(file, sanitizeTree(tree.stdout, reply, message).join("\n") + "\n");
}
