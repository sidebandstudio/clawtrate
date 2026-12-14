// How F-557's Simulator check opens the picture viewer (#1106): a tap on the picture, and another
// only while the viewer isn't up, as a person taps again when a tap doesn't take. A tap there with
// the viewer up lands on its backdrop and closes it. On the Simulator the first tap almost always
// opens it, so the taps after it are proven here, against a stand-in for the Maestro commands the
// steps use, and so is the run's report of which tap opened it.

import { describe, expect, it } from "vitest";
import { tapsTaken, tapUntilShown, type Step } from "../simulator/harness.ts";

const PICTURE = { id: "sent-picture", text: "Your picture: shot\\.png" };
const VIEWER = { id: "picture-viewer" };
const LABEL = "Tap the picture";
/** The steps failed: a wait that isn't optional ended with the viewer not up. */
class NotUp extends Error {}

/**
 * Run `steps` as Maestro does against a viewer that opens on its `opensOn`th tap on the picture
 * (never, for Infinity) and closes on a tap while it is up, as its backdrop does. With `late`, it
 * comes up only once the wait after that tap has given up. A wait for it passes once it is up and
 * fails the steps otherwise unless it is optional, and a flow `when` it isn't visible runs only
 * then. The output is Maestro's plain-text log of it: each command that ran named by its label, or
 * what it does, as "<name>... <status>", and a flow's commands indented under it.
 */
function run(steps: Step[], opensOn: number, { late = false } = {}) {
  let taps = 0;
  let tapsWhileUp = 0;
  let waits = 0;
  let up = false;
  let coming = false;
  const lines: string[] = [];
  const each = (commands: Step[], pad: string): void => {
    for (const command of commands) {
      if (typeof command === "string") throw new Error(`Unexpected command ${command}`);
      const [name, args] = Object.entries(command)[0] as [string, Record<string, unknown>];
      if (name === "tapOn") {
        const { label, ...where } = args as { label?: string };
        expect(where).toEqual(PICTURE);
        taps += 1;
        lines.push(`${pad}${label ?? `Tap on "${PICTURE.text}"`}... COMPLETED`);
        if (up) {
          tapsWhileUp += 1;
          up = false;
        } else if (taps - tapsWhileUp === opensOn) {
          up = !late;
          coming = late;
        }
      } else if (name === "extendedWaitUntil") {
        expect(args.visible).toEqual(VIEWER);
        expect(args.timeout).toBeLessThanOrEqual(5_000);
        waits += 1;
        const named = `${pad}Assert that id: ${VIEWER.id} is visible...`;
        if (!up && !args.optional) throw new NotUp(`${named} FAILED`);
        lines.push(`${named} ${up ? "COMPLETED" : "WARNED"}`);
        if (coming) [up, coming] = [true, false];
      } else if (name === "runFlow") {
        const flow = args as { when: { notVisible: unknown }; commands: Step[] };
        expect(flow.when).toEqual({ notVisible: VIEWER });
        const named = `${pad}Run flow when id: ${VIEWER.id} is not visible...`;
        lines.push(named);
        if (up) {
          lines.push(`${named} SKIPPED`);
          continue;
        }
        each(flow.commands, `${pad}  `);
        lines.push(`${named} COMPLETED`);
      } else throw new Error(`Unexpected command ${name}`);
    }
  };
  try {
    each(steps, "");
    return { passed: true, up, taps, tapsWhileUp, waits, output: `${lines.join("\n")}\n` };
  } catch (error) {
    if (!(error instanceof NotUp)) throw error;
    // As `steps` throws it: the flow's name and Maestro's output up to the command that failed.
    const output = `${lines.join("\n")}\n${error.message}`;
    return {
      passed: false,
      up,
      taps,
      tapsWhileUp,
      waits,
      output,
      error: new Error(`Steps "picture-larger" failed:\n${output}`),
    };
  }
}

describe("F-557: the check opens the picture viewer as a person does", () => {
  const open = tapUntilShown(PICTURE, VIEWER, LABEL);
  const report = (output: string) => tapsTaken(open, output, "the picture viewer", "opened");

  it("F-557: a tap that opens it is the only tap, and the report says tap 1", () => {
    const ran = run(open, 1);
    expect(ran).toMatchObject({ passed: true, up: true, taps: 1, tapsWhileUp: 0, waits: 1 });
    expect(report(ran.output)).toEqual({
      message: "the picture viewer opened on tap 1",
      type: "notice",
    });
  });

  it("F-557: a tap that doesn't open it is followed by another, each with its wait for the viewer", () => {
    const second = run(open, 2);
    expect(second).toMatchObject({ passed: true, up: true, taps: 2, tapsWhileUp: 0, waits: 2 });
    expect(report(second.output)).toEqual({
      message: "the picture viewer opened on tap 2 of 3",
      type: "notice",
    });
    const third = run(open, 3);
    expect(third).toMatchObject({ passed: true, up: true, taps: 3, tapsWhileUp: 0, waits: 3 });
    expect(report(third.output)).toEqual({
      message: "the picture viewer opened on tap 3 of 3",
      type: "notice",
    });
  });

  it("F-557: a viewer that never opens fails the steps after three taps, with the count in the failure", async () => {
    const ran = run(open, Infinity);
    expect(ran).toMatchObject({ passed: false, up: false, taps: 3, tapsWhileUp: 0, waits: 3 });
    expect(ran.error?.message).toContain(`Assert that id: ${VIEWER.id} is visible... FAILED`);
  });

  it("F-557: the picture is never tapped while the viewer is up, even when it comes up late", () => {
    for (const opensOn of [1, 2, 3])
      for (const late of [false, true])
        expect(run(open, opensOn, { late })).toMatchObject({ taps: opensOn, tapsWhileUp: 0 });
    // Up late after the first tap: the taps after it are skipped, and the viewer stays up.
    expect(run(open, 1, { late: true })).toMatchObject({ passed: true, up: true, waits: 1 });
  });
});
