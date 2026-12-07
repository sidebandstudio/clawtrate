// How F-557's Simulator check opens the picture viewer (#1106): a tap on the picture, and another
// only while the viewer isn't up, as a person taps again when a tap doesn't take. A tap there with
// the viewer up lands on its backdrop and closes it. On the Simulator the first tap almost always
// opens it, so the taps after it are proven here, against a stand-in for the Maestro commands the
// steps use, and so are the run's report of which tap opened it and the failure's message.

import { describe, expect, it } from "vitest";
import {
  presentationLines,
  tapsTaken,
  tapUntilShown,
  viewerFailure,
  type Step,
} from "../simulator/harness.ts";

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
    const thrown = await viewerFailure(ran.error, open, () => "");
    expect(thrown.cause).toBe(ran.error);
    expect(thrown.message.split("\n").slice(-3)).toEqual([
      "Taps on the picture: 3 of 3",
      "The app's lines about presentation since the first tap:",
      "(no presentation lines)",
    ]);
    expect(thrown.message).toContain(
      `Assert that id: ${VIEWER.id} is visible... FAILED\nTaps on the picture: 3 of 3`,
    );
  });

  it("F-557: the picture is never tapped while the viewer is up, even when it comes up late", () => {
    for (const opensOn of [1, 2, 3])
      for (const late of [false, true])
        expect(run(open, opensOn, { late })).toMatchObject({ taps: opensOn, tapsWhileUp: 0 });
    // Up late after the first tap: the taps after it are skipped, and the viewer stays up.
    expect(run(open, 1, { late: true })).toMatchObject({ passed: true, up: true, waits: 1 });
  });
});

describe("F-557: what explains a viewer that didn't open", () => {
  const open = tapUntilShown(PICTURE, VIEWER, LABEL);
  const at = "2026-11-28 10:00:00.123 Df Clawtrate[4021:7f1a] [com.apple.UIKit:ViewController]";
  const VC = "<RCTModalHostViewController: 0x10a8b2c00>";
  const ROOT = "<UIViewController: 0x10a812e00>";
  const PRESENTING = `Attempt to present ${VC} on ${ROOT} (from ${ROOT}) while a presentation is in progress.`;
  const ALREADY = `Attempt to present ${VC} on ${ROOT} (from ${ROOT}) which is already presenting <UIActivityViewController: 0x10b0f3a00>.`;
  const failed = () => run(open, Infinity).error!;

  it("F-557: keeps only UIKit's records about presenting a screen, and nothing that could hold a path or a token", () => {
    const log = [
      `${at} ${PRESENTING}`,
      `${at} ${ALREADY}`,
      `Warning: Attempt to dismiss from view controller ${ROOT} while a presentation or dismiss is in progress!`,
      `${at} Attempt to present <private> on <private> whose view is not in the window hierarchy.`,
      `${at} Presenting view controllers on detached view controllers is discouraged ${VC}.`,
      // Lines about presentation that hold anything else, and lines about something else.
      `${at} Attempt to present ${VC} on ${ROOT} from /private/var/mobile/Containers/Data`,
      `${at} Attempt to present ${VC} on ${ROOT} for agent:pip:main`,
      `${at} Attempt to present ${VC} on ${ROOT} with Bearer tok-4f1c9a`,
      `${at} Attempt to present <RCTModalHostViewController: /tmp/x> on ${ROOT}.`,
      `${at} Attempt to present ${VC} on ${ROOT} at https://gateway.example/?mediaTicket=abc`,
      `${at} Attempt to present ${VC} on ${ROOT} ${"which is already presenting ".repeat(20)}`,
      `${at} [core] a presentation is in progress for agent:pip:main`,
      `${at} [picture] reason=too-slow`,
    ].join("\n");
    expect(presentationLines(log)).toEqual([
      PRESENTING,
      ALREADY,
      `Warning: Attempt to dismiss from view controller ${ROOT} while a presentation or dismiss is in progress!`,
      "Attempt to present <private> on <private> whose view is not in the window hierarchy.",
      `Presenting view controllers on detached view controllers is discouraged ${VC}.`,
    ]);
    expect(presentationLines("")).toEqual([]);
  });

  it("F-557: the failure holds Maestro's failure, the tap count and the app's lines about presentation", async () => {
    const maestro = failed();
    const thrown = await viewerFailure(maestro, open, () => `${at} ${PRESENTING}\n${at} [core] up`);
    expect(thrown.cause).toBe(maestro);
    expect(thrown.message).toBe(
      [
        maestro.message,
        "Taps on the picture: 3 of 3",
        "The app's lines about presentation since the first tap:",
        PRESENTING,
      ].join("\n"),
    );
  });

  it("F-557: at most ten lines about presentation are held, and how many more there were", async () => {
    const log = Array.from({ length: 13 }, () => `${at} ${PRESENTING}`).join("\n");
    const thrown = await viewerFailure(failed(), open, () => log);
    const lines = thrown.message.split("\n");
    expect(lines.filter((line) => line === PRESENTING)).toHaveLength(10);
    expect(lines.at(-1)).toBe("(and 3 more)");
  });

  it(
    "F-557: an app log that can't be read, or doesn't answer, is noted, and Maestro's failure and the count stand",
    { timeout: 2_000 },
    async () => {
      for (const [log, note] of [
        [
          () => {
            throw new Error("log show: /private/var/mobile");
          },
          "(the app's log couldn't be read: it threw)",
        ],
        [() => new Promise<never>(() => {}), "(the app's log couldn't be read: it timed out)"],
      ] as const) {
        const maestro = failed();
        const thrown = await viewerFailure(maestro, open, log, 50);
        expect(thrown.message.split("\n").slice(-3)).toEqual([
          "Taps on the picture: 3 of 3",
          "The app's lines about presentation since the first tap:",
          note,
        ]);
        expect(thrown.message).not.toContain("/private/var/mobile");
      }
    },
  );

  it("F-557: output that doesn't tell how many taps ran says so, not a guess", async () => {
    const thrown = await viewerFailure(new Error("Steps failed"), open, () => "");
    expect(thrown.message.split("\n")[1]).toBe("Taps on the picture: Maestro's output didn't say");
  });
});
