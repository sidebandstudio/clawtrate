import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import type { ComputerPreview } from "../computer.ts";
import { computerView } from "./computer-view.ts";
import type { ToolContext } from "./tool.ts";

const capture = promisify(execFile);

/** Only a dedicated local X display opted in by the service. */
export function virtualScreen(
  env: Readonly<Record<string, string>>,
  record: ToolContext["record"],
  name?: () => string | undefined,
) {
  const { DISPLAY, XAUTHORITY } = env;
  if (
    env.CLAWTRATE_VIRTUAL_SCREEN !== DISPLAY ||
    !DISPLAY ||
    !/^:[0-9]+$/.test(DISPLAY) ||
    !XAUTHORITY ||
    !isAbsolute(XAUTHORITY)
  )
    return;

  const pending = new Map<boolean, Promise<ComputerPreview>>();
  const preview = (full: boolean): Promise<ComputerPreview> => {
    const reading = pending.get(full);
    if (reading) return reading;
    // Never ask Xlib to find a display without the service's cookie.
    if (!existsSync(XAUTHORITY)) return Promise.resolve({ status: "display" });
    const frame = capture(
      "/usr/bin/import",
      [
        "-silent",
        "-window",
        "root",
        "-strip",
        "-resize",
        full ? "1440x900>" : "480x300>",
        "-quality",
        "80",
        "jpeg:-",
      ],
      {
        env: { DISPLAY, XAUTHORITY, MAGICK_DISK_LIMIT: "0", MAGICK_MAP_LIMIT: "0" },
        encoding: "buffer",
        timeout: 2500,
        maxBuffer: 2 * 1024 * 1024,
      },
    )
      .then<ComputerPreview, ComputerPreview>(
        ({ stdout }) => ({ status: "frame", jpeg: stdout.toString("base64") }),
        () => ({ status: "display" }),
      )
      .finally(() => pending.delete(full));
    pending.set(full, frame);
    return frame;
  };

  // Only the read goes on the wire. This screen owns no input session or permission switches.
  return computerView({ preview }, () => undefined, undefined, name).callers(record, (taskId) =>
    record.view((state) => state.runningTurn(taskId) !== undefined),
  )["computer.view"];
}
