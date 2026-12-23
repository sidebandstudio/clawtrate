// The programs packaging starts, each answered by a stand-in, and which of the release's Google
// sign-in settings each could see: by their names, never a value. A test file takes `watched` in
// place of node:child_process. It imports nothing that starts a program itself, since the stand-in
// for that module loads it.
import type * as ChildProcess from "node:child_process";
import { basename } from "node:path";
import { onTestFinished } from "vitest";
import type { RELEASE_CONNECTION_VARIABLES } from "../../packaging/connections.ts";
import type { Run, RunResult } from "../../packaging/release-beta.ts";

/** Made-up sign-in settings, all six. */
export const SETTINGS: Record<(typeof RELEASE_CONNECTION_VARIABLES)[number], string> = {
  CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client",
  CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
  CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail,calendar",
  CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID: "early-client",
  CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET: "made-up-early",
  CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS: "calendar",
};
export const SETTING_NAMES = Object.keys(SETTINGS);
/** The groups are ordinary words, so only the clients' own values are looked for. */
const VALUES = Object.entries(SETTINGS).filter(([name]) => !name.endsWith("GROUPS"));

/** What a program is given to read, as text: Node takes bytes in any view of them. */
const textOf = (input: unknown) =>
  ArrayBuffer.isView(input)
    ? Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString()
    : String(input ?? "");

/** Whether `text` holds a client's value. */
export const holdsValue = (text: string) => VALUES.some(([, value]) => text.includes(value));

export interface Launch {
  /** The program's name and that of its first argument. */
  tool: string;
  /** The settings it could see, in its environment, its arguments or its input, by name. */
  sees: string[];
}

type Options = { env?: NodeJS.ProcessEnv | undefined; input?: unknown };
/** Answers a program in its place; undefined runs the real one. */
type Answer = (...call: Parameters<Run>) => RunResult | undefined;
let answer: Answer | undefined;
let seen: Launch[] = [];

/** Until the test ends, `by` answers every program started. Gives the list each is added to. */
export function answered(by: Answer): Launch[] {
  answer = by;
  onTestFinished(() => void (answer = undefined));
  return (seen = []);
}

function asked(command: string, args: readonly string[] = [], options: Options = {}) {
  if (!answer) return undefined;
  const env = options.env ?? process.env;
  const held = [...args, ...Object.values(env), textOf(options.input)].join("\0");
  const names = VALUES.filter(([, value]) => held.includes(value)).map(([name]) => name);
  seen.push({
    tool: [command, ...args.slice(0, 1)].map((each) => basename(each)).join(" "),
    sees: SETTING_NAMES.filter((name) => name in env || names.includes(name)),
  });
  return answer(command, [...args], options as Parameters<Run>[2]);
}

/** `child`, with the values written to it once it runs added to what the last program could see. */
function heard(child: ChildProcess.ChildProcess): ChildProcess.ChildProcess {
  const launch = answer && seen.at(-1);
  const { stdin } = child;
  if (!launch || !stdin) return child;
  let given = "";
  for (const way of ["write", "end"] as const) {
    const send = stdin[way].bind(stdin) as (...call: unknown[]) => unknown;
    stdin[way] = ((...call: unknown[]) => {
      if (typeof call[0] !== "function") given += textOf(call[0]);
      const names = VALUES.filter(([, value]) => given.includes(value)).map(([name]) => name);
      launch.sees = SETTING_NAMES.filter(
        (name) => launch.sees.includes(name) || names.includes(name),
      );
      return send(...call);
    }) as never;
  }
  return child;
}

/** node:child_process with every program answered while a test asks for it, and as it is otherwise. */
export function watched(actual: typeof ChildProcess) {
  const unexpected = (name: "exec" | "execSync" | "execFile" | "fork") =>
    ((...call: unknown[]) => {
      if (answer) throw new Error(`A program was started with ${name}, which no stand-in answers.`);
      return (actual[name] as (...call: unknown[]) => unknown)(...call);
    }) as never;
  const mocked = {
    ...actual,
    spawnSync: ((command: string, args: string[], options: ChildProcess.SpawnSyncOptions) => {
      const result = asked(command, args, options);
      if (!result) return actual.spawnSync(command, args, options);
      const { status, stdout, stderr } = result;
      return { pid: 0, output: [null, stdout, stderr], status, stdout, stderr, signal: null };
    }) as never,
    execFileSync: ((command: string, args: string[], options: ChildProcess.ExecFileSyncOptions) => {
      const result = asked(command, args, options);
      if (!result) return actual.execFileSync(command, args, options);
      if (result.status !== 0) throw new Error(`Command failed: ${basename(command)}`);
      return result.stdout;
    }) as never,
    // A real program, which says and ends as the answer does.
    spawn: ((command: string, args: string[], options: ChildProcess.SpawnOptions) => {
      const result = asked(command, args, options);
      if (!result) return heard(actual.spawn(command, args, options));
      const { status, stdout, stderr } = result;
      const code = `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)}); process.exitCode = ${status};`;
      return heard(actual.spawn(process.execPath, ["-e", code], options));
    }) as never,
    exec: unexpected("exec"),
    execSync: unexpected("execSync"),
    execFile: unexpected("execFile"),
    fork: unexpected("fork"),
  };
  return { ...mocked, default: mocked };
}
