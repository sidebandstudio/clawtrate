import { deliverChatLink, type Bot, type BotHome, type Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { chatLinkTarget, LINK_WORDS } from "../src/chat-links.ts";

const HERE = "11111111-1111-4111-8111-111111111111";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const TASK = "33333333-3333-4333-8333-333333333333";

const bot = (id: string) => ({ id, name: id }) as Bot;
const task = (key: string, botId: string, isMain = false) =>
  ({ key, botId, title: key, isMain }) as Task;
const home = (id: string, gatewayId: string, change: Partial<BotHome> = {}): BotHome => ({
  id,
  name: id === "here" ? "This Mac" : "Studio",
  current: id === "here",
  connected: true,
  gatewayId,
  bots: [bot("otto")],
  tasksByBot: { otto: [task(`${id}-main`, "otto", true), task(TASK, "otto")] },
  ...change,
});

/** The target of a link, among these machines, as the sidebar looks it up. */
function target(raw: string, homes: BotHome[] | undefined, gatewayId: string | null = HERE) {
  const delivery = deliverChatLink(1, raw);
  if (delivery.status === "pair") throw new Error("not a chat link");
  const single = home("here", HERE);
  return chatLinkTarget(
    delivery,
    homes,
    gatewayId,
    (on) => (on ?? single).bots,
    (each) => (homes?.find((on) => on.bots.includes(each)) ?? single).tasksByBot[each.id] ?? [],
  );
}
const link = (gateway: string, rest: string) =>
  `clawtrate://chat?bot=otto&gateway=${gateway}&${rest}`;

describe("Where a chat link leads", () => {
  const homes = [home("here", HERE), home("studio", STUDIO)];

  it("F-248: a link opens the task it names on the machine whose engine id it carries", () => {
    const found = target(link(STUDIO, `task=${TASK}&text=Hi`), homes);
    expect(found).toMatchObject({
      bot: homes[1]!.bots[0],
      task: { key: TASK },
      link: { text: "Hi" },
    });
    expect(
      target(link(HERE, `task=${TASK}&text=Hi`), homes),
      "the same task id on another machine is that machine's",
    ).toMatchObject({ bot: homes[0]!.bots[0] });
    expect(target(link(STUDIO, "text=Hi"), homes), "no task: the main conversation").toMatchObject({
      task: { key: "studio-main", isMain: true },
    });
    expect(target(link(HERE, `task=${TASK}&text=Hi`), undefined), "one machine").toMatchObject({
      task: { key: TASK },
    });
  });

  it("F-248: a link says why it opens nothing: not paired, not connected, bot or task gone, invalid", () => {
    const other = "44444444-4444-4444-8444-444444444444";
    expect(target(link(other, "text=Hi"), homes)).toEqual({ refusal: LINK_WORDS.notPaired });
    expect(target(link(STUDIO, "text=Hi"), undefined)).toEqual({ refusal: LINK_WORDS.notPaired });
    expect(
      target(link(STUDIO, "text=Hi"), [homes[0]!, home("studio", STUDIO, { connected: false })]),
    ).toEqual({ refusal: LINK_WORDS.offline("Studio") });
    expect(target(`clawtrate://chat?bot=pip&gateway=${STUDIO}&text=Hi`, homes)).toEqual({
      refusal: LINK_WORDS.noBot("Studio"),
    });
    expect(target(link(STUDIO, `task=${other}&text=Hi`), homes)).toEqual({
      refusal: LINK_WORDS.noTask("Studio"),
    });
    expect(target(link(HERE, `task=${other}&text=Hi`), undefined)).toEqual({
      refusal: LINK_WORDS.noTask("this machine"),
    });
    expect(target(link(STUDIO, "text=Hi&send=1"), homes)).toEqual({ refusal: LINK_WORDS.invalid });
  });
});
