// An open skill page of a bot while another device changes that skill, on a real in-process engine.
import { gatewayStamp, type BridgeCommand } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, onTestFinished } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { SkillPage } from "../src/bots/BotSkills.tsx";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
const nothing = () => {};

it("#9389: an open skill page follows what a phone saves, and keeps what is typed here", async () => {
  const { address, clock } = await engine([]);
  const [me, phone] = [await peer(address), await peer(address)];
  const botId = await bot(me, "Ada");
  await until(phone.client, () => phone.client.bot(botId));
  const stamp = () => gatewayStamp(phone.client.state.connection);
  const skill = { botId, name: "tides", description: "Read the tides" };
  const apply = (command: object) =>
    act(async () => void (await phone.apply({ ...command, stamp: stamp() } as BridgeCommand)));
  await apply({ type: "addBotSkill", ...skill, text: "Use the old table." });
  const settle = async () => {
    for (let n = 0; n < 3; n++)
      await act(async () => {
        clock.advance(1_000);
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      });
  };
  await settle();

  function Page() {
    const { connection, bots } = useClawtrateState();
    const filesRev = bots.find(({ id }) => id === botId)?.filesRev;
    return createElement(SkillPage, {
      ...{
        botId,
        connection,
        filesRev,
        name: "Ada",
        agent: "Codex",
        skill: "tides",
        unused: false,
      },
      ...{ admin: true, announce: nothing, onBack: nothing, onRemoved: nothing },
    });
  }
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, { bridge: bridgeFor(me), children: createElement(Page) }),
    );
  });
  onTestFinished(() => act(() => tree.unmount()));
  const field = () => tree.root.findAll(({ type }) => type === "textarea")[0];
  const shown = () => (field()?.props.value as string | undefined)?.trim();
  await waitUntil(() => shown() !== undefined, "the skill");
  expect(shown()).toBe("Use the old table.");

  const save = async (text: string) => {
    const read = { type: "readBotSkill", botId, name: "tides" } as const;
    const { hash } = (await phone.apply(read)) as { hash: string };
    await apply({ type: "saveBotSkill", ...skill, text, hash });
    await settle();
  };
  await save("Use the new table.");
  expect(shown()).toBe("Use the new table.");

  const type = field()!.props.onChange as (event: object) => void;
  await act(async () => type({ target: { value: "My own words." } }));
  await save("Use the newest table.");
  expect(shown()).toBe("My own words.");
});
