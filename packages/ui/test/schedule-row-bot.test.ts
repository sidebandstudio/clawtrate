// Two bots' routines of one name: each control, question and notice says whose it is.
import type { BridgeCommand } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import type { RailNotice } from "../src/RailActions.tsx";
import { DeleteRoutine, useRoutineActions, type RoutineActions } from "../src/routines/Actions.tsx";
import { restoreNote } from "../src/routines/refusals.ts";
import { ROUTINE_SAID } from "../src/routines/words.ts";
import { bridgeOf, daily, html, list, livesInNewYork, stateOf } from "./schedule-harness.ts";

// The server renderer can't draw a portal: draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): unknown; act(work: () => void | Promise<void>): Promise<void> };

livesInNewYork();

describe("two bots' routines of the same name", () => {
  const twins = [daily(), daily({ id: "r2", botId: "pip" })];

  it("#6707: each row's switch and menu name its bot", () => {
    const { labels } = list(twins);
    for (const bot of ["Otto", "Pip"]) {
      expect(labels).toContain(`Daily report, ${bot}, runs on schedule`);
      expect(labels).toContain(`More for Daily report, ${bot}`);
    }
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("#6707: Run now under a row names its bot", () => {
    const off = twins.map((each) => ({
      ...each,
      ...{ enabled: false, nextRunAt: null, notRun: "run-limit" as const },
    }));
    expect(list(off).labels).toEqual(
      expect.arrayContaining(["Run Daily report now for Otto", "Run Daily report now for Pip"]),
    );
  });

  it("#6707: Pause and its Undo change only the chosen one, and each notice names its bot", async () => {
    const sent: BridgeCommand[] = [];
    const said: string[] = [];
    const notices: RailNotice[] = [];
    let actions!: RoutineActions;
    function Probe() {
      actions = useRoutineActions(
        (text) => said.push(text),
        twins,
        1,
        { gatewayId: "engine-1", target: 1, connectedAt: 1 },
        (notice) => notices.push(notice),
      );
      return null;
    }
    const bridge = bridgeOf(stateOf(twins), (command) => {
      sent.push(command);
      return command.type === "runRoutineNow"
        ? { status: "started" }
        : { status: "saved", routine: twins[1], change: "c1" };
    });
    await act(
      () => void create(createElement(BridgeProvider, { bridge, children: createElement(Probe) })),
    );
    await act(async () => void (await actions.setEnabled(twins[1]!, false)));
    expect(notices[0]!.text).toBe("Paused “Daily report” for Pip");
    await act(async () => {
      notices[0]!.action!.onSelect();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(said).toEqual(["Put back “Daily report” for Pip"]);
    await act(async () => void (await actions.runNow(twins[0]!)));
    expect(said.at(-1)).toBe("Queued Daily report for Otto");
    expect(sent.map((each) => "id" in each && each.id)).toEqual(["r2", "r2", "r1"]);
  });

  it("#6707: Delete asks about, says and puts back the one of that bot", () => {
    expect(ROUTINE_SAID.deleted("Daily report", "Pip")).toBe("Deleted “Daily report” for Pip");
    expect(ROUTINE_SAID.putBack("Daily report", "Pip")).toBe("Put back “Daily report” for Pip");
    expect(restoreNote("Daily report", "Pip", { status: "gone" })).toBe(
      "Couldn't put back “Daily report” for Pip: it's gone for good.",
    );
    // A dialog notes what had focus as it opens.
    vi.stubGlobal("document", { activeElement: null });
    const asks = html(
      stateOf(twins),
      createElement(DeleteRoutine, {
        ...{ routine: twins[1]!, listedOn: 1, onCancel: () => {}, onDeleted: () => {} },
        shown: { gatewayId: "engine-1", target: 1, connectedAt: 1 },
      }),
    );
    vi.unstubAllGlobals();
    expect(asks).toContain("Delete Daily report for Pip?");
  });
});
