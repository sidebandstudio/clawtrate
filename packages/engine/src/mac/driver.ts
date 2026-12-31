import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { releaseCodes } from "./release.ts";

/** Only the explicit direct-capture refusal has this meaning. Discard all driver text. */
export class CaptureConfirmationRequired extends Error {}

/** Nothing was sent, as the app there isn't in front. The driver's text names it, so discard that too. */
export class NotInFront extends Error {}

export interface Driver {
  call(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{
    details: Record<string, unknown>;
    png?: string;
  }>;
  close(): void;
  /** The process is gone. A release that could not be verified is never tried again. */
  gone?: Promise<void | "unconfirmed">;
}

/** How long a closed driver has to end by itself. */
const END_MS = 500;

function listening(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path);
    const done = (ready: boolean) => {
      socket.destroy();
      resolve(ready);
    };
    socket.once("connect", () => done(true)).once("error", () => done(false));
    socket.setTimeout(250, () => done(false));
  });
}

async function socketReady(path: string): Promise<boolean> {
  const socket = lstatSync(path, { throwIfNoEntry: false });
  if (!socket) return false;
  if (!socket.isSocket() || socket.uid !== process.getuid?.())
    throw new Error("Computer socket is not private.");
  // The daemon binds first, then sets private permissions. Wait for both before probing it.
  if ((socket.mode & 0o777) !== 0o600 || !(await listening(path))) return false;
  const checked = lstatSync(path);
  if (
    checked.dev !== socket.dev ||
    checked.ino !== socket.ino ||
    checked.uid !== socket.uid ||
    checked.mode !== socket.mode
  )
    throw new Error("Computer socket changed during startup.");
  return true;
}

/** Wait for the console to finish before Take control can give the next person the pointer. */
function release(binary: string, codes: number[], done: (result: void | "unconfirmed") => void) {
  const helper = execFile(
    join(dirname(binary), "ClawtrateConsole"),
    ["release"],
    { env: { PATH: "/usr/bin:/bin" }, timeout: 1000, killSignal: "SIGKILL" },
    (error) => done(error ? "unconfirmed" : undefined),
  );
  // The helper might already have refused (for instance, the Mac locked).
  helper.stdin?.on("error", () => {}).end(Buffer.from(codes));
}

/** A direct child of the app owns the macOS grants. Its proxy only speaks to this private socket. */
export async function startDriver(
  binary: string,
  signal: AbortSignal,
  host: { appId: string; paired?: true },
): Promise<Driver> {
  signal.throwIfAborted();
  const home = mkdtempSync(join(tmpdir(), "ct-"));
  const socket = join(home, "driver.sock");
  const env = {
    HOME: home,
    TMPDIR: home,
    PATH: "/usr/bin:/bin",
    CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
    CUA_DRIVER_RS_UPDATE_CHECK: "false",
  };
  const child = spawn(
    binary,
    [
      "serve",
      "--embedded",
      "--parent-liveness-stdio",
      "--no-permissions-gate",
      "--socket",
      socket,
      "--host-bundle-id",
      host.appId,
      "--permission-mode",
      "unrestricted",
      "--dangerously-bypass-approvals",
    ],
    {
      stdio: ["pipe", "ignore", "ignore"],
      env: {
        ...env,
        CUA_DRIVER_EMBEDDED_HOST_PID: String(process.pid),
        // Only the checked app child may surface Apple's direct-capture confirmation.
        ...(host.paired && { CUA_DRIVER_ALLOW_CAPTURE_CONSENT_ALERT: "1" }),
      },
    },
  );
  const client = new Client({ name: "clawtrate", version: "1" });
  const session = randomUUID();
  const ended = new AbortController();
  const { promise: gone, resolve: left } = Promise.withResolvers<void | "unconfirmed">();
  // The host sends only one action at a time. Keep only its possible releases until it answers.
  let held: number[] = [];
  let force: NodeJS.Timeout | undefined;
  const close = () => {
    if (ended.signal.aborted) return;
    ended.abort();
    child.stdin.destroy();
    child.kill();
    force = setTimeout(() => child.kill("SIGKILL"), END_MS).unref();
    void client.close().catch(() => {});
  };
  child.stdin.once("error", close);
  child.once("error", () => {
    close();
    // One that never started has no end to wait for.
    if (child.pid === undefined) left(undefined);
  });
  child.once("close", () => {
    close();
    clearTimeout(force);
    if (held.length) release(binary, held, left);
    else left(undefined);
    rmSync(home, { force: true, recursive: true, maxRetries: 2 });
  });
  client.onclose = close;
  const call: Driver["call"] = async (name, args, stop) => {
    const request = AbortSignal.any([stop, ended.signal]);
    request.throwIfAborted();
    held = releaseCodes(name, args);
    const result = await client.callTool({ name, arguments: { ...args, session } }, undefined, {
      signal: request,
      timeout: 15000,
    });
    if (
      host.paired &&
      name === "get_desktop_state" &&
      result.isError === true &&
      Array.isArray(result.content) &&
      result.content.some(
        (part) =>
          part.type === "text" &&
          /^(?:Desktop screenshot failed: )?direct_capture_consent_required:/.test(part.text),
      )
    )
      throw new CaptureConfirmationRequired();
    // A text that went in only partly comes as an error that says how much of it did.
    const partly =
      name === "type_text" &&
      (result.structuredContent as { effect?: unknown } | undefined)?.effect === "partial";
    if (
      result.isError === true &&
      (result.structuredContent as { code?: unknown } | undefined)?.code ===
        "background_unavailable"
    ) {
      held = [];
      throw new NotInFront();
    }
    if ((result.isError && !partly) || "toolResult" in result)
      throw new Error("Computer action refused.");
    if (!Array.isArray(result.content)) throw new Error("Invalid computer response.");
    held = [];
    const image = result.content.find(
      (part) => part.type === "image" && part.mimeType === "image/png",
    );
    return {
      details:
        typeof result.structuredContent === "object" && result.structuredContent !== null
          ? { ...result.structuredContent }
          : {},
      ...(image?.type === "image" && { png: image.data }),
    };
  };
  try {
    const startup = AbortSignal.any([signal, ended.signal, AbortSignal.timeout(10000)]);
    if (Buffer.byteLength(socket) >= 104) throw new Error("Computer socket path too long.");
    while (!(await socketReady(socket))) await delay(40, undefined, { signal: startup });
    startup.throwIfAborted();
    await client.connect(
      new StdioClientTransport({
        command: binary,
        args: ["mcp", "--embedded", "--socket", socket],
        env,
        stderr: "ignore",
        maxBufferSize: 16 * 1024 * 1024,
      }),
      { signal: startup },
    );
    await call("start_session", {}, startup);
    return { call, close, gone };
  } catch (error) {
    close();
    throw error;
  }
}
