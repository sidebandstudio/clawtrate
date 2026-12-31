// A held team routine's page in one window while another window changes who its lead may reach, on a
// real engine: the page offers what the engine allows now, without being opened again.
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import { act, bridgeFor, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const HOUR = 3_600_000;

it("#6658: a teammate given back to its lead in another window brings Resume to the open page, which then resumes it", async () => {
  const { address, clock } = await engine([]);
  // The page goes by this computer's time.
  clock.step(Date.now() - clock.now());
  const [here, there] = [await peer(address), await peer(address)];
  const lead = await bot(here, "Pip");
  const helper = await bot(here, "Moss");
  const { teamId } = await here.apply({
    type: "createBotTeam",
    team: {
      ...{ name: "Garden", goal: "", example: "", leadBotId: lead, route: "open" },
      members: [lead, helper].map((botId) => ({ botId, role: "" })),
    },
    stamp: stamp(here.client),
  });
  const { key: taskId } = await here.apply({
    ...{ type: "openBotTeamChat", teamId, stamp: stamp(here.client) },
  });
  const { made } = await here.client.command("checkin.create", {
    ...{ botId: lead, name: "Beds", text: "Check the beds.", target: "one-task", taskId },
    schedule: { kind: "every", ms: HOUR, anchor: clock.now() + HOUR },
    ...{ purpose: "brief", reads: [{ kind: "tasks" }], deliver: { chat: true, phone: false } },
  });
  const id = made[0]!;
  const listed = (who: Peer) =>
    who.client.state.routines.routines.find((routine) => routine.id === id);
  await until(there.client, (state) => state.bots.some((each) => each.id === helper));
  const reach = (closedTo: string[] | null) =>
    there.apply({ type: "setBotClosedTo", botId: helper, closedTo, stamp: stamp(there.client) });
  await reach([lead]);
  clock.advance(HOUR + 1);
  await until(here.client, () => listed(here)?.pausedReason === "team");

  const Page = () =>
    createElement(RoutinesView, {
      state: useClawtrateState(),
      nav: { ...ROUTINES_HOME, routine: id },
      ...{ owner: here.client.state.connection.gatewayId, narrow: false, phone: false },
      ...{ onNav: () => {}, onClose: () => {}, onOpenTask: () => {} },
      reading: { shown: true, kept: new Set<string>(), read: () => {} },
    });
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, { bridge: bridgeFor(here), children: createElement(Page) }),
    );
  });
  const buttons = () =>
    tree.root
      .findAll((node) => node.props["data-testid"] === "routine-state")
      .flatMap((section) => section.findAll(({ type }) => type === "button"));
  const shows = (labels: string[]) =>
    vi.waitFor(async () => {
      await act(async () => {});
      expect(buttons().map(textOf)).toEqual(labels);
    });
  await shows(["Review changes"]);

  await reach(null);
  await shows(["Resume schedule", "Run once now", "Open original chat"]);
  // Offered, never done by itself.
  expect(listed(here)).toMatchObject({ enabled: false, pausedReason: "team" });
  // Taken away again, it goes again.
  await reach([lead]);
  await shows(["Review changes"]);
  await reach(null);
  await shows(["Resume schedule", "Run once now", "Open original chat"]);

  await act(async () => (buttons()[0]!.props.onClick as () => void)());
  await until(there.client, () => listed(there)?.enabled === true);
  expect(listed(there)!.nextRunAt).toBeGreaterThan(clock.now());
});
