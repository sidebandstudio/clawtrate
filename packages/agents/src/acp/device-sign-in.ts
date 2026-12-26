// A sign-in that prints a page's address and a short code, then waits: the person enters the code
// on that page, on any computer. Of what the program prints only that address and that code are
// taken; whether it signed in is never read from it, and nothing else is kept or passed on.

import type { DeviceSignIn, DeviceSignInStart, ProgramLaunch, SignInAccount } from "../adapter.ts";
import { DEVICE_CODE_MAX_CHARS } from "../codex/account.ts";
import { withDeadline, type StartProgram } from "../name.ts";

/** How a program is asked for such a sign-in, and where its page is. */
export interface PrintedSignIn {
  readonly args: readonly string[];
  /**
   * The arguments after `args` for each kind of account, for a program that has to be told which.
   * Not given: it is asked for its one sign-in.
   */
  readonly accounts?: Readonly<Partial<Record<SignInAccount, readonly string[]>>>;
  /** The one host its page may be on. */
  readonly host: string;
}

/** How long the program has to print its page and code. */
export const PRINTED_SIGN_IN_WAIT_MS = 30_000;
/** The longest line read; the rest of a longer one is dropped. */
const LINE_MAX_CHARS = 4_096;

/** A terminal's escape sequence, taken out whole. */
// eslint-disable-next-line no-control-regex
const ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/gu;
/** "Code: ABCD-EFGH", or "enter code ABCD-EFGH" inside a sentence. */
const CODE = /\b[Cc]ode:? +([A-Z0-9]{4,}(?:-[A-Z0-9]{4,})*)(?![\w-])/u;

/** The first `https://` address of `line` on `host`, with no user, password or port. */
export function printedPage(line: string, host: string): string | undefined {
  for (const [word] of line.matchAll(/https:\/\/[^\s\p{Cc}]+/gu)) {
    const url = URL.parse(word.replace(/[.,;)]+$/u, ""));
    if (url?.hostname !== host || url.protocol !== "https:") continue;
    if (url.username === "" && url.password === "" && url.port === "") return url.href;
  }
  return undefined;
}

/** The short code `line` names, as the program prints one. */
export function printedCode(line: string): string | undefined {
  const code = CODE.exec(line)?.[1];
  return code === undefined || code.length > DEVICE_CODE_MAX_CHARS ? undefined : code;
}

/** Gives each whole line of what comes in chunks, a carriage return ending one too. */
function byLine(take: (line: string) => void): (chunk: string) => void {
  let line = "";
  return (chunk) => {
    const parts = chunk.split(/[\r\n]/u);
    parts.forEach((part, index) => {
      line = (line + part).slice(0, LINE_MAX_CHARS);
      if (index === parts.length - 1) return;
      take(line.replace(ESCAPE, ""));
      line = "";
    });
  };
}

/**
 * Starts `launch` and answers once it has printed its page and its code. It asks nothing of the
 * person here: the program's input is closed from the start. It ends the program on any other
 * answer, and at once when `signal` says to stop before that.
 */
export async function startPrintedSignIn(
  start: StartProgram,
  launch: ProgramLaunch,
  name: string,
  host: string,
  signal: AbortSignal,
  deadlineMs = PRINTED_SIGN_IN_WAIT_MS,
): Promise<DeviceSignInStart> {
  if (signal.aborted) return { failed: "could-not-start" };
  let url: string | undefined;
  let code: string | undefined;
  const {
    promise: printed,
    resolve,
    reject,
  } = Promise.withResolvers<{
    url: string;
    code: string;
  }>();
  const take = (line: string): void => {
    if (url !== undefined && code !== undefined) return;
    url ??= printedPage(line, host);
    code ??= printedCode(line);
    if (url !== undefined && code !== undefined) resolve({ url, code });
  };
  let program: ReturnType<StartProgram>;
  try {
    // Each stream has its own lines: the two may come mixed.
    program = start({ ...launch, stdin: "", onStdout: byLine(take), onStderr: byLine(take) });
  } catch {
    return { failed: "could-not-start" };
  }
  const ended: DeviceSignIn["ended"] = program.ended.then(
    ({ code: status }) => (status === 0 ? "completed" : "failed"),
    () => "failed",
  );
  void ended.then(() => reject(new Error("it ended first")));
  try {
    const given = await withDeadline(name, { deadlineMs, signal }, (cut) => {
      cut.addEventListener("abort", () => reject(new Error("it was stopped")), { once: true });
      return printed;
    });
    return {
      started: {
        ...given,
        ended,
        exited: ended.then(() => {}),
        async stop() {
          program.stop();
        },
      },
    };
  } catch {
    program.stop();
    return { failed: "could-not-start" };
  }
}
