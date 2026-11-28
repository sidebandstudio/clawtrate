// Which OpenClaw an iPhone job ran on (#1115). Once per job, ios.test.ts asks the gateway itself:
// the version its hello reports (`server.version`) to a client of the check's own, which is
// unpaired afterwards, and the version the instance's command line prints (`openclaw --version`).
// The job's report says it, as a notice on CI and one line in the log. Only a version string is
// ever printed: a read that fails, or answers anything but a version, is said to be unread, and
// fails no check.

import { openInstance } from "../../../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../../../tools/dev-gateway/src/operator.ts";
import { env, operator, type ReportLine } from "./harness.ts";

/**
 * The two reads, each the version as reported, or null. Either may throw. `signal` aborts when the
 * whole read is out of time, so a command still running is ended.
 */
export type VersionReads = {
  /**
   * The gateway's own report: `server.version` in its hello. `seen` is told as soon as the hello
   * has come, before anything else the read does, so cleanup that hangs can't lose it.
   */
  hello: (signal: AbortSignal, seen: (version: string | null) => void) => Promise<string | null>;
  /** The command line's: `openclaw --version`. */
  cli: (signal: AbortSignal) => Promise<string | null>;
};

/** How long both reads may take together, the unpairing included. */
const READ_LIMIT_MS = 2 * 60_000;

/** An OpenClaw version as npm publishes one, such as 2026.11.10, with a prerelease or without. */
const VERSION = /^\d{4}\.\d{1,2}\.\d{1,3}(?:-[0-9A-Za-z.-]{1,40})?$/;

/** A value that reads as a version, or null. */
const asVersion = (value: string | null): string | null =>
  typeof value === "string" && VERSION.test(value) ? value : null;

/** The version a read gave, or null for a failure or anything else. */
async function read(how: () => Promise<string | null>): Promise<string | null> {
  try {
    return asVersion(await how());
  } catch {
    return null;
  }
}

/** The report's line on which OpenClaw the checks ran on. It never throws and ends in time. */
export async function ranOn(reads: VersionReads, limitMs = READ_LIMIT_MS): Promise<ReportLine> {
  const outOfTime = new AbortController();
  let hello: string | null = null;
  let cli: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<true>((resolve) => {
    timer = setTimeout(() => resolve(true), limitMs);
  });
  const both = Promise.all([
    read(() =>
      reads.hello(outOfTime.signal, (value) => {
        hello = asVersion(value);
      }),
    ).then((value) => {
      hello = value ?? hello;
    }),
    read(() => reads.cli(outOfTime.signal)).then((value) => {
      cli = value;
    }),
  ]).then(() => false as const);
  const ranOut = await Promise.race([both, late]);
  clearTimeout(timer);
  if (ranOut) {
    outOfTime.abort();
    const limit = `${Math.round(limitMs / 1000)} s`;
    return {
      message: hello
        ? `These checks ran on OpenClaw ${hello}, as the gateway's hello says; the rest wasn't read within ${limit}`
        : `The OpenClaw version couldn't be read within ${limit}`,
      type: "warning",
    };
  }
  if (hello === null)
    return {
      message: cli
        ? `The gateway's hello couldn't be read for its OpenClaw version; openclaw --version says ${cli}`
        : "The OpenClaw version couldn't be read, from the gateway's hello or from openclaw --version",
      type: "warning",
    };
  if (cli === null)
    return {
      message: `These checks ran on OpenClaw ${hello}, as the gateway's hello says; openclaw --version couldn't be read`,
      type: "notice",
    };
  if (cli !== hello)
    return {
      message: `These checks ran on OpenClaw ${hello}, as the gateway's hello says, but openclaw --version says ${cli}`,
      type: "warning",
    };
  return {
    message: `These checks ran on OpenClaw ${hello}: the gateway's hello and openclaw --version both say so`,
    type: "notice",
  };
}

/** A client of the check's own, as far as the read uses it. */
export type HelloClient = Pick<OperatorSession, "serverVersion" | "deviceId" | "close">;

/**
 * The version the gateway reported in its hello to a client of the check's own. The client is
 * closed and its pairing removed afterwards, so the gateway is left as it was.
 */
export async function helloVersion(
  open: () => Promise<HelloClient>,
  unpair: (deviceId: string) => Promise<unknown>,
  seen: (version: string | null) => void = () => {},
): Promise<string | null> {
  const client = await open();
  seen(client.serverVersion);
  try {
    return client.serverVersion;
  } finally {
    await client.close();
    await unpair(client.deviceId).catch(() => {});
  }
}

/** Run an OpenClaw command on the checks' own instance, ended when `signal` aborts. */
async function run(args: string[], signal: AbortSignal): Promise<string> {
  const result = await openInstance(env.instance).runner.run(args, { signal });
  if (result.status !== 0) throw new Error(`openclaw ${args.join(" ")} failed`);
  return result.stdout;
}

/** The version `openclaw --version` printed, whole, prerelease and all, or null. */
export function printedVersion(stdout: string): string | null {
  return (
    /(?<![0-9A-Za-z.])v?(\d{4}\.\d{1,2}\.\d{1,3}(?:-[0-9A-Za-z.-]{1,40})?)(?![0-9A-Za-z])/.exec(
      stdout,
    )?.[1] ?? null
  );
}

/** The reads against the checks' own instance, read-only. */
export function instanceReads(): VersionReads {
  return {
    hello: (signal, seen) =>
      helloVersion(
        () => operator("Clawtrate version check", ["operator.read"]),
        (deviceId) => run(["devices", "remove", deviceId], signal),
        seen,
      ),
    cli: async (signal) => printedVersion(await run(["--version"], signal)),
  };
}
