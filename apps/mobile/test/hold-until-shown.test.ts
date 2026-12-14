// How F-027's Simulator check opens a bot's sheet on Home (#1974): a hold on the row, and another
// only while the sheet isn't up, as a person holds again when a hold right after the last sheet's
// Hide doesn't take. On the Simulator the first hold almost always opens it, so the holds after it
// are proven here, against a stand-in for the Maestro commands the steps use, and so is the run's
// report of which hold opened each bot's sheet.

import { describe, expect, it } from "vitest";
import { holdUntilShown, tapsTaken, type Step } from "../simulator/harness.ts";

const ROW = { id: "bot-pip" };
const SHEET = "Hide from sidebar";
const LABEL = "Hold Pip";
/** The steps failed: a wait that isn't optional ended with the sheet not up. */
class NotUp extends Error {}

/**
 * Run `steps` as Maestro does against a sheet that opens on its `opensOn`th hold on the row
 * (never, for Infinity). With `late`, the sheet comes up only once the wait after that hold has
 * given up. A wait for the sheet passes once it is up and fails otherwise unless optional, and a
 * flow `when` it isn't visible runs only then.
 */
function run(steps: Step[], opensOn: number, { target = ROW, late = false } = {}) {
  let holds = 0;
  let holdsWhileUp = 0;
  let waits = 0;
  let up = false;
  let coming = false;
  const lines: string[] = [];
  const each = (commands: Step[], pad: string): void => {
    for (const command of commands) {
      if (typeof command === "string") throw new Error(`Unexpected command ${command}`);
      const [name, args] = Object.entries(command)[0] as [string, Record<string, unknown>];
      if (name === "longPressOn") {
        const { label, ...where } = args as { label?: string };
        expect(where).toEqual(target);
        holds += 1;
        lines.push(`${pad}${label ?? `Long press on id: ${target.id}`}... COMPLETED`);
        if (up) {
          holdsWhileUp += 1;
        } else if (holds - holdsWhileUp === opensOn) {
          up = !late;
          coming = late;
        }
      } else if (name === "extendedWaitUntil") {
        expect(args.visible).toBe(SHEET);
        expect(args.timeout).toBeLessThanOrEqual(10_000);
        waits += 1;
        const named = `${pad}Assert that "${SHEET}" is visible...`;
        if (!up && !args.optional) throw new NotUp(`${named} FAILED`);
        lines.push(`${named} ${up ? "COMPLETED" : "WARNED"}`);
        if (coming) [up, coming] = [true, false];
      } else if (name === "runFlow") {
        const flow = args as { when: { notVisible: unknown }; commands: Step[] };
        expect(flow.when).toEqual({ notVisible: SHEET });
        const named = `${pad}Run flow when "${SHEET}" is not visible...`;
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
    return { passed: true, up, holds, holdsWhileUp, waits, output: `${lines.join("\n")}\n` };
  } catch (error) {
    if (!(error instanceof NotUp)) throw error;
    return {
      passed: false,
      up,
      holds,
      holdsWhileUp,
      waits,
      output: `${lines.join("\n")}\n${error.message}`,
    };
  }
}

describe("F-027: the check holds a bot's row until its sheet opens, as a person does", () => {
  const open = holdUntilShown(ROW, SHEET, LABEL);
  const report = (output: string) => tapsTaken(open, output, "Pip's sheet", "opened");

  it("F-027: a hold that opens the sheet is the only hold, and the report says hold 1", () => {
    const ran = run(open, 1);
    expect(ran).toMatchObject({ passed: true, up: true, holds: 1, holdsWhileUp: 0, waits: 1 });
    expect(report(ran.output)).toEqual({
      message: "Pip's sheet opened on hold 1",
      type: "notice",
    });
  });

  it("F-027: a hold that doesn't take is followed by another, each with a bounded wait", () => {
    const second = run(open, 2);
    expect(second).toMatchObject({ passed: true, up: true, holds: 2, holdsWhileUp: 0, waits: 2 });
    expect(report(second.output)).toEqual({
      message: "Pip's sheet opened on hold 2 of 3",
      type: "notice",
    });
    const third = run(open, 3);
    expect(third).toMatchObject({ passed: true, up: true, holds: 3, holdsWhileUp: 0, waits: 3 });
    expect(report(third.output)).toEqual({
      message: "Pip's sheet opened on hold 3 of 3",
      type: "notice",
    });
  });

  it("F-027: a sheet that never opens fails the steps after three holds", () => {
    expect(run(open, Infinity)).toMatchObject({
      passed: false,
      up: false,
      holds: 3,
      holdsWhileUp: 0,
      waits: 3,
    });
  });

  it("F-027: the row is never held again while the sheet is up, even when it comes up late", () => {
    for (const opensOn of [1, 2, 3])
      for (const late of [false, true])
        expect(run(open, opensOn, { late })).toMatchObject({ holds: opensOn, holdsWhileUp: 0 });
    expect(run(open, 1, { late: true })).toMatchObject({ passed: true, up: true, waits: 1 });
  });

  it("F-027: with one try it is the one hold and the check's own wait", () => {
    const once = holdUntilShown(ROW, SHEET, LABEL, { tries: 1, ms: 20_000 });
    expect(once).toEqual([
      { longPressOn: { ...ROW, label: `${LABEL} (1 of 1)` } },
      { extendedWaitUntil: { visible: SHEET, timeout: 20_000 } },
    ]);
  });

  it("F-027: output that doesn't tell which hold took gives a warning, not a guess", () => {
    const warning = {
      message: "Maestro's output didn't say which hold opened Pip's sheet",
      type: "warning",
    };
    const without = (opensOn: number, hold: number) =>
      run(open, opensOn).output.replace(`${LABEL} (${hold} of 3)... COMPLETED`, "");
    const unlabelled = `Long press on id: ${ROW.id}... COMPLETED\n`;
    for (const output of ["", unlabelled, without(2, 1), without(3, 2)])
      expect(report(output)).toEqual(warning);
  });

  it("F-027: several bots hidden in one flow report each bot's own hold count", () => {
    const otto = holdUntilShown({ id: "bot-otto" }, SHEET, "Hold Otto");
    const pip = holdUntilShown({ id: "bot-pip" }, SHEET, "Hold Pip");
    const juniper = holdUntilShown({ id: "bot-clawtrate-main-bot" }, SHEET, "Hold Juniper");
    const output = [
      run(otto, 1, { target: { id: "bot-otto" } }).output,
      run(pip, 2, { target: { id: "bot-pip" } }).output,
      run(juniper, 1, { target: { id: "bot-clawtrate-main-bot" } }).output,
    ].join("");
    expect(tapsTaken(otto, output, "Otto's sheet", "opened")).toEqual({
      message: "Otto's sheet opened on hold 1",
      type: "notice",
    });
    expect(tapsTaken(pip, output, "Pip's sheet", "opened")).toEqual({
      message: "Pip's sheet opened on hold 2 of 3",
      type: "notice",
    });
    expect(tapsTaken(juniper, output, "Juniper's sheet", "opened")).toEqual({
      message: "Juniper's sheet opened on hold 1",
      type: "notice",
    });
  });
});
