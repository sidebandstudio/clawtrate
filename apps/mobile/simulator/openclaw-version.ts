// Which OpenClaw an iPhone job ran on (#1115). Once per job, ios.test.ts asks the gateway itself:
// the version its hello reports (`server.version`) to a client of the check's own, which is
// unpaired afterwards, and the version the instance's command line prints (`openclaw --version`).
// The job's report says it, as a notice on CI and one line in the log. Only a version string is
// ever printed: a read that fails, or answers anything but a version, is said to be unread, and
// fails no check.

import { cliVersion, openInstance } from "../../../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../../../tools/dev-gateway/src/operator.ts";
import { env, openclaw, operator, type ReportLine } from "./harness.ts";

/** The two reads, each the version as reported, or null. Either may throw. */
export type VersionReads = {
  /** The gateway's own report: `server.version` in its hello. */
  hello: () => Promise<string | null>;
  /** The command line's: `openclaw --version`. */
  cli: () => Promise<string | null>;
};

/** An OpenClaw version as npm publishes one, such as 2026.11.10, with a prerelease or without. */
const VERSION = /^\d{4}\.\d{1,2}\.\d{1,3}(?:-[0-9A-Za-z.]{1,40})?$/;

/** The version a read gave, or null for a failure or anything else. */
async function read(how: () => Promise<string | null>): Promise<string | null> {
  try {
    const value = await how();
    return typeof value === "string" && VERSION.test(value) ? value : null;
  } catch {
    return null;
  }
}

/** The report's line on which OpenClaw the checks ran on. It never throws. */
export async function ranOn(reads: VersionReads): Promise<ReportLine> {
  const [hello, cli] = await Promise.all([read(reads.hello), read(reads.cli)]);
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
): Promise<string | null> {
  const client = await open();
  try {
    return client.serverVersion;
  } finally {
    await client.close();
    await unpair(client.deviceId).catch(() => {});
  }
}

/** The reads against the checks' own instance, read-only. */
export function instanceReads(): VersionReads {
  return {
    hello: () =>
      helloVersion(
        () => operator("Clawtrate version check", ["operator.read"]),
        (deviceId) => openclaw(["devices", "remove", deviceId]),
      ),
    cli: () => cliVersion(openInstance(env.instance)),
  };
}
