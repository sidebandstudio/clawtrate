import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { buildEnergySaver, compileEnergySaver } from "../packaging/energy-saver.ts";

const file = "ClawtrateEnergySaver.exe";
// A single MSVC link took over a minute on a busy Windows host. Allow for that only
// in setup. Every executable below still has five seconds to answer and stop.
const buildTimeout = 90_000;

describe.runIf(process.platform === "win32")("the Windows Energy Saver helper", () => {
  let app: string;
  beforeAll(async () => {
    app = join(tempDir("energy-"), "App & Helpers");
    await buildEnergySaver(app);
  }, buildTimeout);

  it("#312: the packaged helper reports the current setting and exits on stdin EOF", async () => {
    expect(await readdir(app)).toEqual([file]);

    const child = spawn(join(app, file), [], { windowsHide: true, timeout: 5_000 });
    const output: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => errors.push(chunk));
    // Keep the pipe open until the initial line arrives. The helper must flush without EOF.
    child.stdout.once("data", () => child.stdin.end());
    expect(await once(child, "close")).toEqual([0, null]);
    expect(Buffer.concat(output).toString("utf8")).toMatch(/^[01]\n$/);
    expect(errors).toEqual([]);
  });

  it("#312: the helper exits even if its parent closes all pipes during startup", async () => {
    const child = spawn(join(app, file), [], { windowsHide: true, timeout: 5_000 });
    const closed = once(child, "close");
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    expect(await closed).toEqual([0, null]);
  });

  let scratch: string;
  beforeAll(async () => {
    // Drive the very same callback with Windows broadcasts, without changing a system setting
    // or adding a test mode to the packaged executable.
    scratch = tempDir("energy tests-");
    await copyFile(
      join(import.meta.dirname, "../packaging/win/energy-saver.c"),
      join(scratch, "observer.c"),
    );
    await writeFile(
      join(scratch, "energy-saver.c"),
      `#define main observerMain
#include "observer.c"
#undef main

static void notify(LPCGUID guid, DWORD value, DWORD length) {
    struct {
        POWERBROADCAST_SETTING setting;
        BYTE tail[sizeof(DWORD) - 1];
    } event = {0};
    event.setting.PowerSetting = *guid;
    event.setting.DataLength = length;
    memcpy(event.setting.Data, &value, sizeof(value));
    changed(NULL, PBT_POWERSETTINGCHANGE, &event.setting);
}

int main(int argc, char **argv) {
    LPCGUID energy = saverSetting(26100);
    LPCGUID battery = saverSetting(19045);
    if (!IsEqualGUID(energy, &GUID_ENERGY_SAVER_STATUS) ||
        !IsEqualGUID(battery, &GUID_POWER_SAVING_STATUS)) return 1;
    if (argc == 2 && strcmp(argv[1], "heartbeat") == 0) {
        report(NULL);
        notify(energy, ENERGY_SAVER_OFF, 4);
        notify(energy, ENERGY_SAVER_STANDARD, 4);
        notify(energy, 99, 4);
        return waitForParent(GetStdHandle(STD_INPUT_HANDLE), 25);
    }
    notify(energy, ENERGY_SAVER_STANDARD, 4);
    notify(energy, ENERGY_SAVER_HIGH_SAVINGS, 4);
    notify(energy, ENERGY_SAVER_OFF, 1);
    notify(energy, ENERGY_SAVER_STANDARD, 4);
    notify(energy, ENERGY_SAVER_OFF, 4);
    notify(energy, 99, 4);
    notify(energy, ENERGY_SAVER_OFF, 4);
    notify(energy, ENERGY_SAVER_HIGH_SAVINGS, 4);
    notify(battery, 0, 4);
    notify(battery, 2, 4);
    notify(battery, 0, 4);
    notify(battery, 1, 4);
    notify(battery, 1, 4);
    notify(battery, 0, 4);
    return 0;
}
`,
    );
    await compileEnergySaver(scratch);
  }, buildTimeout);

  it("#312: the helper repeats only the latest valid state while waiting for stdin EOF", async () => {
    const child = spawn(join(scratch, file), ["heartbeat"], { windowsHide: true, timeout: 5_000 });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
      // Wait for both changes and at least two repeats, even if several arrive together.
      if (output.length >= 8 && !child.stdin.writableEnded) child.stdin.end();
    });
    expect(await once(child, "close")).toEqual([0, null]);
    expect(output).toMatch(/^0\n1\n(?:1\n){2,}$/);
  });

  it("#312: both Energy Saver levels count as on and Battery Saver reports only changes", async () => {
    const { stdout, stderr } = await promisify(execFile)(join(scratch, file), [], {
      windowsHide: true,
      timeout: 5_000,
    });
    expect(stdout).toBe("1\n0\n1\n0\n1\n0\n");
    expect(stderr).toBe("");
  });
});
