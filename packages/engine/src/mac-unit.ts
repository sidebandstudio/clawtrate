// The launch agent `service install` writes on macOS, as it is read again: whether it is ours, the
// program it runs, and what of the person's environment it carries. It loads nothing else of the
// engine, so the app's main process can read the one that is there without loading one.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  type Stats,
} from "node:fs";
import { SERVICE_LABEL } from "./control-client.ts";

/**
 * The variables that say where the person keeps the homes bots are brought over from, copied into
 * the unit when they are set where `install` runs, so the service's engine finds the same homes.
 * Nothing else of the environment is copied. One that is not an absolute folder once a leading
 * `~/` is made the person's home is left out, and `install` says so; it never fails over one.
 */
export const CARRIED_ENV = ["OPENCLAW_STATE_DIR", "OPENCLAW_WORKSPACE_DIR", "HERMES_HOME"] as const;
/** A unit larger than this is not one of ours. */
const MAX_UNIT_BYTES = 64 * 1024;
export const SERVICE_MARKER =
  "Written by clawtrate-engine service install; clawtrate-engine service uninstall removes it.";
/** The line that marks a launch agent as ours. */
export const MAC_MARKER = `<!-- ${SERVICE_MARKER} -->`;

const unXml = (value: string): string =>
  value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

export const statOf = (path: string): Stats | undefined => {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

export type UnitText = { kind: "none" } | { kind: "other"; what: string } | { text: string };

/** The text of the unit at `file`, read without following a link; `what`: why it can't be ours. */
export function unitText(file: string): UnitText {
  const found = statOf(file);
  if (found === undefined) return { kind: "none" };
  const leftAlone = (what: string): UnitText => ({ kind: "other", what });
  if (found.isSymbolicLink()) return leftAlone("is a link");
  if (found.isDirectory()) return leftAlone("is a folder");
  if (!found.isFile()) return leftAlone("is not a regular file");
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) return leftAlone("is not a regular file");
    if (opened.size > MAX_UNIT_BYTES) return leftAlone("was not written by clawtrate-engine");
    return { text: readFileSync(fd, "utf8") };
  } finally {
    closeSync(fd);
  }
}

/** Whether a launch agent with this text carries our marker and label. */
export const macUnitOurs = (text: string): boolean =>
  text.split("\n").includes(MAC_MARKER) &&
  text.includes(`<key>Label</key>\n  <string>${SERVICE_LABEL}</string>\n`);

/** Whether it has macOS name the app where it lists the engine, as in Login Items. */
export const macUnitNamesApp = (text: string): boolean =>
  text.split("\n").includes("  <key>AssociatedBundleIdentifiers</key>");

/** The program a launch agent of ours runs; undefined when it can't be read. */
export function macUnitProgram(text: string): string[] | undefined {
  const lines = text.split("\n");
  const start = lines.indexOf("  <key>ProgramArguments</key>");
  const end = lines.indexOf("  </array>", start);
  if (start === -1 || end === -1 || lines[start + 1] !== "  <array>") return undefined;
  const words = lines
    .slice(start + 2, end)
    .map((line) => /^ {4}<string>(.*)<\/string>$/.exec(line));
  return words.every((word) => word !== null) ? words.map((word) => unXml(word[1]!)) : undefined;
}

/**
 * What a launch agent of ours carries of the environment it was installed from: its `PATH` and each
 * of `CARRIED_ENV` it has. An install run with these writes the same ones again. Undefined when it
 * has no `PATH` that can be read.
 */
export function macUnitEnv(text: string): Record<string, string> | undefined {
  const lines = text.split("\n");
  const start = lines.indexOf("  <key>EnvironmentVariables</key>");
  const end = lines.indexOf("  </dict>", start);
  if (start === -1 || end === -1) return undefined;
  const carried: Record<string, string> = {};
  for (let at = start + 2; at < end; at += 2) {
    const name = /^ {4}<key>(.*)<\/key>$/.exec(lines[at]!)?.[1];
    const value = /^ {4}<string>(.*)<\/string>$/.exec(lines[at + 1]!)?.[1];
    if (name === undefined || value === undefined) return undefined;
    if (name === "PATH" || (CARRIED_ENV as readonly string[]).includes(name))
      carried[name] = unXml(value);
  }
  return carried.PATH === undefined ? undefined : carried;
}
