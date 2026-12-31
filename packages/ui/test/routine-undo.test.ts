// Undo for a routine's pause and resume: each is said in the view's notice, as Settle is, with
// Undo, which puts the routine back as it was. The trackpad's "return" is given only once the host
// says it was put back, never for a refusal. A delete's Undo says why it couldn't, in plain words.
// Made-up routines.

import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type Routine,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { describe, expect, it, onTestFinished } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { hapticsFrom, type HapticKind } from "../src/haptics.ts";
import type { RailNotice } from "../src/RailActions.tsx";
import {
  routineEntries,
  useRoutineActions,
  type RoutineActions,
} from "../src/routines/Actions.tsx";
import { deletesAtOnce } from "../src/routines/runnable.ts";
import { restoreNote } from "../src/routines/refusals.ts";
import { ROUTINE_SAID, UNDO } from "../src/routines/words.ts";

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): unknown; act(work: () => void | Promise<void>): Promise<void> };
const tides = {
  id: "tides",
  botId: "otto",
  name: "Tide check",
  enabled: true,
} as Routine;

/** The routine actions over a host that answers each command with `answer`. */
async function actionsWith(answer: (command: BridgeCommand) => unknown) {
  const sent: BridgeCommand[] = [];
  const said: string[] = [];
  const notices: RailNotice[] = [];
  const felt: HapticKind[] = [];
  onTestFinished(hapticsFrom((kind) => felt.push(kind)));
  let actions!: RoutineActions;
  function Probe() {
    actions = useRoutineActions(
      (text) => said.push(text),
      [tides],
      1,
      { gatewayId: "engine-1", target: 1, connectedAt: 1 },
      (notice) => notices.push(notice),
    );
    return null;
  }
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      return answer(command);
    },
  } as unknown as ClawtrateBridge;
  await act(
    () => void create(createElement(BridgeProvider, { bridge, children: createElement(Probe) })),
  );
  return { actions: () => actions, sent, said, notices, felt };
}

const saved = (command: BridgeCommand) => ({ status: "saved", routine: { ...tides, command } });

describe("a pause or resume, with Undo", () => {
  it.each([true, false])(
    "#7495: when another device already set enabled to %s there is no Undo",
    async (enabled) => {
      const view = await actionsWith(() => ({
        status: "saved",
        routine: { ...tides, enabled },
        change: null,
      }));
      await act(
        async () =>
          void (await view.actions().setEnabled({ ...tides, enabled: !enabled }, enabled)),
      );
      expect(view.notices).toHaveLength(1);
      expect(view.notices[0]!.action).toBeUndefined();
      expect(view.notices[0]!.text).toContain(enabled ? "already on" : "already paused");
    },
  );

  it("a pause is said in the notice with Undo; Undo resumes it, and only then is it felt as put back", async () => {
    const view = await actionsWith(saved);
    await act(async () => void (await view.actions().setEnabled(tides, false)));
    expect(view.notices).toEqual([
      expect.objectContaining({
        tone: "info",
        text: "Paused “Tide check” for otto",
        action: expect.anything(),
      }),
    ]);
    expect(view.notices[0]!.action!.label).toBe(UNDO);
    expect(view.felt).toEqual(["align"]);
    await act(async () => {
      view.notices[0]!.action!.onSelect();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.sent.map((each) => [each.type, "enabled" in each ? each.enabled : null])).toEqual([
      ["setRoutineEnabled", false],
      ["setRoutineEnabled", true],
    ]);
    expect(view.felt).toEqual(["align", "return"]);
    expect(view.said).toEqual(["Put back “Tide check” for otto"]);
    // Undo makes no notice of its own.
    expect(view.notices).toHaveLength(1);
  });

  it("Undo of a resume puts back a routine that came over with its bot as it was", async () => {
    const view = await actionsWith(saved);
    const brought = { ...tides, enabled: false, pausedReason: "imported" as const };
    await act(async () => void (await view.actions().setEnabled(brought, true)));
    expect(view.notices[0]!.text).toBe("Resumed “Tide check” for otto");
    await act(async () => {
      view.notices[0]!.action!.onSelect();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.sent[1]).toMatchObject({
      type: "setRoutineEnabled",
      enabled: false,
      pausedReason: "imported",
    });
    // A person's own pause and resume send no reason.
    expect(view.sent[0]).not.toHaveProperty("pausedReason");
  });

  it("an Undo the host refuses is not felt as put back, and says why in the notice", async () => {
    let refuse = false;
    const view = await actionsWith((command) =>
      refuse ? { status: "refused", error: "That routine does not exist." } : saved(command),
    );
    await act(async () => void (await view.actions().setEnabled(tides, false)));
    refuse = true;
    await act(async () => {
      view.notices[0]!.action!.onSelect();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.felt).toEqual(["align"]);
    expect(view.said).toEqual([]);
    // Said in the notice, which shows in every tab, not under a row Calendar or History lacks.
    expect(view.notices.at(-1)).toMatchObject({
      tone: "danger",
      text: "Couldn't resume “Tide check” for otto: That routine does not exist.",
    });
    expect(view.actions().notes.tides ?? null).toBeNull();
  });
});

describe("a delete's Undo that didn't put it back", () => {
  it("says why in plain words; put back, it says nothing here", () => {
    expect(restoreNote("Tide check", "otto", { status: "restored" })).toBeNull();
    expect(restoreNote("Tide check", "otto", { status: "unsupported" })).toBe(
      "This engine can't bring back “Tide check” for otto.",
    );
    expect(restoreNote("Tide check", "otto", { status: "gone" })).toBe(
      "Couldn't put back “Tide check” for otto: it's gone for good.",
    );
    expect(restoreNote("Tide check", "otto", { status: "refused", error: "No." })).toBe(
      "Couldn't put back “Tide check” for otto: No.",
    );
  });

  it("the notice's words follow Settle's, with curly quotes", () => {
    expect(ROUTINE_SAID.deleted("Tide check", "otto")).toBe("Deleted “Tide check” for otto");
    expect(ROUTINE_SAID.putBack("Tide check", "otto")).toBe("Put back “Tide check” for otto");
  });
});

describe("Delete, by what the engine said it keeps", () => {
  const entries = (removesNow: boolean) =>
    routineEntries(
      tides,
      { pending: {}, notes: {}, runs: {} } as unknown as RoutineActions,
      { edit: () => {}, remove: () => {}, removesNow },
      () => {},
      ["delete"],
    ).map((entry) => (entry.kind === "item" ? entry.label : entry.kind));

  it("goes at once, with no confirmation, only on an engine that keeps a deleted routine", () => {
    expect(deletesAtOnce({ routineRestore: true })).toBe(true);
    expect(entries(true)).toEqual(["Delete"]);
  });

  it("asks first on an engine from before and on a gateway, as it always did", () => {
    expect(deletesAtOnce({ routineRestore: false })).toBe(false);
    expect(deletesAtOnce({})).toBe(false);
    expect(entries(false)).toEqual(["Delete…"]);
  });
});
