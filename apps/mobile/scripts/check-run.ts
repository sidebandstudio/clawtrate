// Record the device's name before creation and its identifier as soon as it exists.
// Cleanup verifies both, plus the runner's start time in case its PID was reused.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

export const DEVICE_PREFIX = "Clawtrate checks ";

export type CheckRecord = {
  /** A random run identifier, 48 lowercase hex digits. */
  run: string;
  pid: number;
  /** When the runner started, as `ps -o lstart` prints it. */
  started: string;
  /** The device's identifier, once it exists. */
  device: string | null;
  /** The name reserved before creation. Older records only have a device identifier. */
  deviceName?: string;
};

export type DeviceChoice = { runtime: string; type: string; label: string };

/** An early boot's choice and result for the run that will use it. */
export type EarlyBoot = {
  run: string;
  state: "booting" | "booted" | "failed";
  choice?: DeviceChoice;
  requestedType?: string;
  message?: string;
};

export function newRun(): string {
  return randomBytes(24).toString("hex");
}

export function deviceName(run: string): string {
  return `${DEVICE_PREFIX}${run}`;
}

/** A device is the run's when its identifier is the one the run recorded and its name is the run's. */
export function ownsDevice(record: CheckRecord, device: { udid: string; name: string }): boolean {
  const named = record.deviceName ?? `${DEVICE_PREFIX}${record.run.slice(0, 12)}`;
  return record.device !== null && device.udid === record.device && device.name === named;
}

export function readRecord(path: string): CheckRecord | null {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as Partial<CheckRecord>;
    if (
      typeof value.run !== "string" ||
      !/^[0-9a-f]{48}$/.test(value.run) ||
      typeof value.pid !== "number" ||
      typeof value.started !== "string" ||
      (value.deviceName !== undefined && value.deviceName !== deviceName(value.run)) ||
      (value.device !== null && typeof value.device !== "string")
    )
      return null;
    return value as CheckRecord;
  } catch {
    return null;
  }
}

/** Written whole to a temporary file and renamed into place, so a reader never sees half a record. */
export function writeRecord(path: string, record: CheckRecord | EarlyBoot): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

/** When a process started, as `ps` prints it, or null when there is no such process. */
export function startTime(pid: number): string | null {
  try {
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

/** Whether the run that wrote a record is still running: the same PID, started at the same time. */
export function runnerAlive(
  record: CheckRecord,
  startOf: (pid: number) => string | null = startTime,
): boolean {
  return startOf(record.pid) === record.started;
}

/**
 * Maestro 2.12.1 asks its servers for a newer version and can send them an
 * error report, whatever its analytics setting says. For the checks it is
 * pointed at a loopback port nothing listens on, so neither leaves this machine.
 * Its Java temp folder is the run's own `temp`, which the run removes when it ends:
 * Java on macOS ignores TMPDIR, and Maestro leaves its iOS runner's output there (#3443).
 */
export function maestroEnv(
  closedPort: number,
  temp: string,
  opts?: string,
): Record<string, string> {
  return {
    MAESTRO_OPTS: [opts, `-Djava.io.tmpdir=${temp}`].filter(Boolean).join(" "),
    CLAWTRATE_IOS_MAESTRO_TEMP: temp,
    MAESTRO_CLI_NO_ANALYTICS: "1",
    MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: "true",
    MAESTRO_DISABLE_UPDATE_CHECK: "true",
    MAESTRO_API_URL: `http://127.0.0.1:${closedPort}`,
    // On a loaded machine its runner can take many minutes to start on the device.
    MAESTRO_DRIVER_STARTUP_TIMEOUT: "600000",
  };
}
