import {
  deliverChatLink,
  initialState,
  type Bot,
  type BotHome,
  type ClawtrateState,
  type ServiceLinking,
  type Task,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { chatLinkTarget, connectionsAsked, LINK_WORDS } from "../src/chat-links.ts";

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
  if (
    delivery.status === "pair" ||
    delivery.status === "connections" ||
    delivery.status === "waiting"
  )
    throw new Error("not a chat link");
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
      refusal: LINK_WORDS.noTask("this computer"),
    });
    expect(target(link(STUDIO, "text=Hi&send=1"), homes)).toEqual({ refusal: LINK_WORDS.invalid });
  });
});

describe("#4187: what a link to Connections opens", () => {
  const CLOSED = { settingsOpen: false, shown: null };
  const OPEN = { settingsOpen: true, shown: null };
  /** An engine that offers Slack, with everything the window waits for read. */
  const on = (
    services: Partial<NonNullable<ClawtrateState["serviceLinks"]>> | null = {},
    change: { status?: "connected" | "reconnecting"; tasksRead?: boolean } = {},
  ): ClawtrateState => {
    const { status = "connected", tasksRead = true } = change;
    const read = { gatewayId: HERE, target: 1, connectedAt: 1 };
    const state: ClawtrateState = {
      ...initialState,
      connection: { ...initialState.connection, status, gatewayId: HERE },
      discovery: { ...initialState.discovery, tasksRead: tasksRead ? read : null },
    };
    return services === null
      ? state
      : {
          ...state,
          serviceLinks: {
            reviewed: 1,
            offered: ["slack"],
            reachable: true,
            links: [],
            cannotLink: [],
            linking: null,
            ...services,
          },
        };
  };
  const question = {
    step: "confirm",
    request: "r1",
    service: "slack",
    workspaceId: "T1",
    workspace: "Harbour Press",
    placeId: "D1",
    place: null,
    direct: true,
    audience: "private",
    chosenAt: null,
    laterIgnored: false,
  } satisfies ServiceLinking;
  const PAGE = { service: "slack" } as const;
  const BACK = { service: "slack", engine: HERE } as const;
  const LATE = { service: null } as const;

  it("#4187: a service's page, or the word that a way back came too late, and only its own way back is news there", () => {
    expect(connectionsAsked(PAGE, on(), CLOSED)).toEqual({ service: "slack", back: false });
    expect(connectionsAsked(LATE, on(), CLOSED)).toEqual({ service: null, back: false });
    expect(connectionsAsked(BACK, on(), CLOSED)).toEqual({ service: "slack", back: true });
    expect(connectionsAsked({ service: "discord" }, on(), CLOSED)).toBeNull();
    expect(connectionsAsked(BACK, on(), { settingsOpen: true, shown: "slack" })).toBeNull();
  });

  it("#4187: a link waits until the engine is there and its tasks are read", () => {
    for (const change of [{ status: "reconnecting" }, { tasksRead: false }] as const)
      expect(connectionsAsked(PAGE, on({}, change), CLOSED)).toBeUndefined();
  });

  it("#4187: the way back of a linking on another engine opens nothing here", () => {
    expect(connectionsAsked({ ...BACK, engine: STUDIO }, on(), CLOSED)).toBeNull();
  });

  it("#4187: a way back that came too late says nothing on an engine that offers neither service", () => {
    expect(connectionsAsked(LATE, on({ offered: [] }), CLOSED)).toBeNull();
    expect(connectionsAsked(LATE, on(null), CLOSED)).toBeNull();
  });

  it("#4187: while linking asks something in Settings, no link from outside opens Settings afresh", () => {
    for (const linking of [
      question,
      { step: "command", service: "slack", person: null },
      { step: "linking", service: "slack", botId: "pip" },
    ] satisfies ServiceLinking[]) {
      const state = on({ linking });
      for (const link of [PAGE, LATE]) {
        expect(connectionsAsked(link, state, OPEN), linking.step).toBeNull();
        // With Settings closed nothing is chosen yet, and the question is there to be shown.
        expect(connectionsAsked(link, state, CLOSED), linking.step).not.toBeNull();
      }
      expect(connectionsAsked(BACK, state, OPEN), linking.step).toMatchObject({ back: true });
    }
    // In the browser there is no question to lose.
    const waiting = on({ linking: { step: "browser", service: "slack" } });
    expect(connectionsAsked(LATE, waiting, OPEN)).toEqual({ service: null, back: false });
  });
});
