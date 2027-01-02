// Slack and Discord in Settings › Connections: which links show, and the words a link is named by.
import type {
  ClawtrateState,
  ServiceLink,
  ServiceLinking,
  ServiceLinksState,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { ownLinkAt } from "../src/connections/ServiceDialogs.tsx";
import { groupNeeds, serviceGroups, stepKey } from "../src/connections/ServiceLinks.tsx";
import {
  askUseMeans,
  cannotWords,
  endedNote,
  filesWords,
  goesLine,
  movedWords,
  needsWords,
  noBotsLine,
  placeName,
  placeTitle,
  placeTitleBeside,
  placeWords,
  placeWordsBeside,
  SERVICE_WORDS,
  troubleLine,
  whereWords,
} from "../src/connections/service-words.ts";

const link = (over: Partial<ServiceLink>): ServiceLink => ({
  id: "link-1",
  service: "slack",
  workspaceId: "T0HARBOUR",
  workspace: "Harbour Press",
  placeId: "D0HARBOUR",
  place: null,
  direct: true,
  audience: "private",
  botId: "otto",
  by: null,
  linkedAt: 0,
  use: "off",
  read: null,
  trouble: null,
  ...over,
});

const state = (over: Partial<ServiceLinksState>): ServiceLinksState => ({
  reviewed: 1,
  offered: ["slack", "discord"],
  reachable: true,
  links: [],
  cannotLink: [],
  linking: null,
  ...over,
});

type Bots = { id: string; name?: string; worksOn?: string }[];
/** The computers of an engine on "mill", with a bot's computer "studio-mac" and one more. */
const COMPUTERS = {
  connection: { computer: "mill" },
  workMachines: [
    { id: "m1", name: "studio-mac", connected: true, lastSeenAt: 0 },
    { id: "m2", name: "attic", connected: true, lastSeenAt: 0 },
  ],
} as unknown as Pick<ClawtrateState, "connection" | "workMachines">;
const none = (links: ServiceLinksState, bots: Bots) =>
  noBotsLine(
    links,
    bots.map((bot) => ({ name: bot.id, ...bot })),
    "slack",
    COMPUTERS,
  );

describe("#4187: Slack and Discord in Connections", () => {
  it("#5898: Ask my bot names both links that let a person ask in a channel", () => {
    expect(SERVICE_WORDS.askLine.slack).toContain(
      "Link the channel or your direct messages in that workspace first.",
    );
    expect(SERVICE_WORDS.askLine.discord).toContain(
      "Link the channel or your direct messages first.",
    );
  });

  it("#4187: shows links only for a service the engine offers, one row for each workspace", () => {
    expect(serviceGroups(undefined)).toEqual([]);
    const links = [
      link({ id: "a" }),
      link({
        id: "b",
        service: "discord",
        workspaceId: "880000000000000001",
        place: "#rota",
        direct: false,
      }),
      link({ id: "c", by: "Rae", botId: "quartermaster" }),
    ];
    const groups = serviceGroups(state({ links }));
    expect(groups.map((group) => [group.service, group.links.map((each) => each.id)])).toEqual([
      ["slack", ["a", "c"]],
      ["discord", ["b"]],
    ]);
    expect(serviceGroups(state({ links, offered: ["discord"] })).map((g) => g.service)).toEqual([
      "discord",
    ]);
    expect(serviceGroups(state({ links, offered: [] }))).toEqual([]);
  });

  it("#4187: names a link by its place, and the person's own conversation in Slack", () => {
    expect(placeTitle(link({}))).toBe("Your direct messages with Clawtrate");
    expect(placeTitle(link({ by: "Rae" }))).toBe("Rae's direct messages with Clawtrate");
    expect(placeTitle(link({ service: "discord", place: "#rota", direct: false }))).toBe("#rota");
    expect(placeTitle(link({ service: "discord" }))).toBe("Your direct messages with Clawtrate");
    expect(placeWords(link({}))).toBe("your Slack messages");
    expect(placeWords(link({}), true)).toBe("your Slack messages in Harbour Press");
    expect(placeWords(link({ workspace: null }), true)).toBe("your Slack messages");
    expect(placeWords(link({ service: "discord", place: "#rota", direct: false }))).toBe(
      "#rota in Discord",
    );
    expect(movedWords(link({}), [], "Otto", "Pip")).toBe(
      "Your Slack messages now go to Pip, not Otto.",
    );
    expect(
      movedWords(link({ service: "discord", place: "#rota", direct: false }), [], "Pip", "Otto"),
    ).toBe("#rota in Discord now goes to Otto, not Pip.");
  });

  it("#4187: a channel Slack gave no name for is named by when it was linked, with the day once that isn't today", () => {
    const linkedAt = new Date(2026, 11, 22, 22, 10).getTime();
    const tonight = new Date(2026, 11, 22, 23, 5).getTime();
    const channel = link({ direct: false, placeId: "C0DESK", linkedAt });
    // The clock's own space before AM or PM is a narrow one.
    const said = (words: string) => words.replace(/\s/gu, " ");
    expect(said(placeTitle(channel, tonight))).toBe("Channel you linked at 10:10 PM");
    expect(said(placeName(channel, tonight))).toBe("the channel you linked at 10:10 PM");
    expect(said(placeTitle({ ...channel, by: "Rae" }, tonight))).toBe(
      "Channel Rae linked at 10:10 PM",
    );
    const next = new Date(2026, 11, 23, 0, 1).getTime();
    expect(said(placeTitle(channel, next))).toBe("Channel you linked on Dec 22 at 10:10 PM");
    const later = new Date(2027, 0, 2, 9, 0).getTime();
    expect(said(placeTitle(channel, later))).toBe("Channel you linked on Dec 22, 2026 at 10:10 PM");
    // One linked a minute later is another by name, and a name Slack gave wins.
    expect(placeTitle({ ...channel, linkedAt: linkedAt + 60_000 }, tonight)).not.toBe(
      placeTitle(channel, tonight),
    );
    expect(placeTitle({ ...channel, place: "#desk" }, tonight)).toBe("#desk");
    expect(placeName({ ...channel, place: "#desk" }, tonight)).toBe("#desk");
    // Nobody linked a place still to be confirmed.
    expect(placeName({ place: null, direct: false })).toBe("a channel");
  });

  it('#4187: "You" linked a place from another computer only on the person\'s own link', () => {
    expect(troubleLine(link({ trouble: "moved" }), "Otto")).toBe(
      "You linked this place from another computer, so Otto no longer answers there.",
    );
  });

  it('#4187: another person\'s place linked from another computer is said without "you"', () => {
    expect(troubleLine(link({ trouble: "moved", by: "Rae" }), "Otto")).toBe(
      "This place was linked from another computer, so Otto no longer answers there.",
    );
    // Nor are they told to link it again.
    expect(troubleLine(link({ trouble: "ended", by: "Rae" }), "Otto")).toBe(
      "This link ended, so Otto no longer answers there.",
    );
  });

  it("#4187: a reason, an end or a step this app doesn't know is said plainly, and breaks nothing", () => {
    for (const made of ["resting", "toString"]) {
      const trouble = made as ServiceLink["trouble"];
      expect(troubleLine(link({ trouble }), "Otto")).toBe("Otto can't answer there right now.");
      const needs = groupNeeds(state({}), [link({ trouble })]);
      expect(needs && needsWords(needs)).toBe("Can't answer there");
      const ended = { step: "ended", service: "slack", why: made } as unknown as ServiceLinking;
      expect(endedNote(ended, "slack")).toBe(SERVICE_WORDS.endedOther);
    }
    expect(stepKey({ step: "resting", service: "slack" } as unknown as ServiceLinking)).toBeNull();
    expect(stepKey({ step: "browser", service: "slack" }, "l1")).toBe("browser:slack:l1");
  });

  it("#7307: an end this app doesn't know never says that nothing was linked, and says where to look", () => {
    const ended = { step: "ended", service: "discord", why: "resting" };
    expect(endedNote(ended as unknown as ServiceLinking, "discord")).toBe(
      "Clawtrate can't tell how this ended. Check whether the bot is listed here before you link it again.",
    );
  });

  it("#6414: only a link that took over from another computer and got no answer isn't said to have changed nothing", () => {
    const note = (why: "refused" | "unsure") =>
      endedNote({ step: "ended", service: "slack", why }, "slack");
    expect(note("refused")).toBe("Couldn't link. Nothing changed. You can try again.");
    expect(note("unsure")).toBe(
      "Couldn't link. The bot on your other computer may have stopped answering. Link this conversation again.",
    );
  });

  it("#5721: says that messages aren't saved or logged wherever it says how they travel", () => {
    const words = "It doesn't save or log them.";
    expect(SERVICE_WORDS.transit).toContain(words);
    expect(SERVICE_WORDS.readMeans("Otto", "#desk").join(" ")).toContain(words);
  });

  it("#4187: says how messages travel, and why linking ended with nothing changed", () => {
    expect(SERVICE_WORDS.transit).toBe(
      "Messages pass through Clawtrate's server on their way to your computer. It doesn't save or log them.",
    );
    expect(endedNote({ step: "ended", service: "slack", why: "admin" }, "slack")).toBe(
      "Not linked. Your Slack admin has to approve Clawtrate first.",
    );
    expect(endedNote({ step: "ended", service: "slack", why: "expired" }, "slack")).toBe(
      "The time ran out. Nothing was linked.",
    );
    expect(endedNote({ step: "ended", service: "slack", why: "cancelled" }, "discord")).toBeNull();
    expect(endedNote({ step: "browser", service: "slack" }, "slack")).toBeNull();
  });

  it("#4187: while a service's page is open in the browser, says what to press there by its own name", () => {
    expect(SERVICE_WORDS.waitBrowser).toEqual({
      slack: "Press Allow in your browser, then Go back to Clawtrate.",
      discord: "Press Authorize in your browser, then Go back to Clawtrate.",
    });
  });

  it("#5454: a row says its Slack workspace, or its places in Discord", () => {
    expect(whereWords([link({})])).toBe("Harbour Press");
    expect(whereWords([link({ workspace: null })])).toBe("A Slack workspace");
    const direct = link({ service: "discord", workspace: null });
    const channel = (place: string) => ({ ...direct, direct: false, place });
    expect(whereWords([direct])).toBe("Direct messages");
    expect(whereWords([channel("#rota")])).toBe("#rota");
    // A thread's name begins as its person wrote it.
    expect(whereWords([channel("late shift")])).toBe("late shift");
    expect(movedWords(channel("late shift"), [], "Pip", "Otto")).toBe(
      "late shift in Discord now goes to Otto, not Pip.",
    );
    expect(whereWords([{ ...channel("#rota"), place: null }])).toMatch(/^The channel you linked/);
    expect(whereWords([channel("#rota"), direct])).toBe("Direct messages and #rota");
    // Another person's are direct messages too.
    expect(whereWords([direct, { ...direct, by: "Rae" }])).toBe("Direct messages");
    expect(whereWords([channel("#rota"), channel("#rota"), direct])).toBe(
      "Direct messages and 2 more",
    );
    // Two of one name, by their servers where those are known.
    const general = (workspace: string) => ({
      ...channel("#general"),
      ...{ id: workspace, workspaceId: workspace, workspace },
    });
    expect(whereWords([general("Bandsite"), general("Test")])).toBe(
      "#general in Bandsite and #general in Test",
    );
  });

  it("#5454: of two places with one name each says when it was linked, and no other does", () => {
    const linkedAt = new Date(2026, 11, 22, 22, 10).getTime();
    const tonight = new Date(2026, 11, 22, 23, 5).getTime();
    const rota = link({ service: "discord", direct: false, place: "#rota", linkedAt });
    const other = { ...rota, id: "b" };
    const direct = link({ service: "discord", id: "c", linkedAt });
    /** What comes after the place's own title. */
    const said = (one: ServiceLink, all: ServiceLink[]) => {
      const [alone, beside] = [placeTitle(one, tonight), placeTitleBeside(one, all, tonight)];
      expect(beside.startsWith(alone)).toBe(true);
      return beside.slice(alone.length).replace(/\s/gu, " ");
    };
    expect(said(rota, [rota, other, direct])).toBe(", linked at 10:10 PM");
    expect(said(direct, [rota, other, direct])).toBe("");
    expect(said(rota, [rota, direct, { ...other, place: "#desk" }])).toBe("");
    // As with two accounts of theirs at Discord.
    expect(said(direct, [direct, { ...direct, id: "d" }])).toBe(", linked at 10:10 PM");
    // With no name its title has the time already.
    const unnamed = { ...rota, place: null };
    expect(said(unnamed, [unnamed, { ...unnamed, id: "b" }])).toBe("");
  });

  it("#5485: of two Discord channels with one name each says its server, or its time where that doesn't tell them apart", () => {
    const linkedAt = new Date(2026, 11, 22, 22, 10).getTime();
    const tonight = new Date(2026, 11, 22, 23, 5).getTime();
    const general = (
      id: string,
      workspace: string | null,
      workspaceId = `server-${id}`,
    ): ServiceLink =>
      link({
        ...{ service: "discord", direct: false, place: "#general" },
        ...{ id, workspace, workspaceId, linkedAt },
      });
    const [here, there] = [general("a", "Bandsite"), general("b", "Test")];
    const said = (one: ServiceLink, all: ServiceLink[]) => [
      placeTitleBeside(one, all, tonight).replace(/\s/gu, " "),
      placeWordsBeside(one, all, true, tonight).replace(/\s/gu, " "),
    ];
    expect(said(here, [here, there])).toEqual(["#general in Bandsite", "#general in Bandsite"]);
    expect(said(there, [here, there])).toEqual(["#general in Test", "#general in Test"]);
    // One alone stays as short as it was.
    const desk = { ...there, place: "#desk" };
    expect(said(here, [here, desk])).toEqual(["#general", "#general in Discord"]);
    const time = ["#general, linked at 10:10 PM", "#general in Discord, linked at 10:10 PM"];
    expect(said(here, [here, general("b", "Bandsite")])).toEqual(time);
    const unnamed = general("b", null);
    expect(said(unnamed, [here, unnamed])).toEqual(time);
    expect(said(here, [here, unnamed])[0]).toBe("#general in Bandsite");
    // Two in one server, also where its name came with only one of them, and a third elsewhere.
    const beside = general("c", null, here.workspaceId);
    expect(said(here, [here, beside, there])).toEqual(time);
    expect(said(there, [here, beside, there])[0]).toBe("#general in Test");
    expect(movedWords(there, [here, beside, there], "Pip", "Otto")).toBe(
      "#general in Test now goes to Otto, not Pip.",
    );
    expect(movedWords(here, [here, beside], "Pip", "Otto")).toBe(
      "#general in Discord now goes to Otto, not Pip.",
    );
    // A Slack page is one workspace's already.
    const slack = (id: string) => ({ ...general(id, "Harbour"), service: "slack" as const });
    expect(said(slack("a"), [slack("a"), slack("b")])[0]).toBe(time[0]);
  });

  it("#5454: Discord is one row, whichever server a link is in, and the person's messages are theirs", () => {
    const direct = link({ service: "discord", workspaceId: "@me", workspace: null });
    const rota = { ...direct, id: "b", workspaceId: "880000000000000001", direct: false };
    const other = { ...rota, id: "c", workspaceId: "880000000000000011" };
    const slack = link({ id: "d", workspaceId: "T0OTHER" });
    const groups = serviceGroups(state({ links: [direct, link({}), rota, other, slack] }));
    expect(groups.map(({ service, links }) => [service, links.length])).toEqual([
      ["discord", 3],
      ["slack", 1],
      ["slack", 1],
    ]);
    expect(placeWords(direct, true)).toBe("your Discord messages");
    expect(movedWords(direct, [direct, rota, other], "Otto", "Pip")).toBe(
      "Your Discord messages now go to Pip, not Otto.",
    );
  });

  it("#4187: says why no bot can be linked, and nothing while one can", () => {
    const bots = [{ id: "otto" }, { id: "marlow" }];
    const codex = { botId: "marlow", why: "codex" } as const;
    expect(none(state({ cannotLink: [codex] }), bots)).toBeNull();
    expect(none(state({ cannotLink: [codex] }), [{ id: "marlow" }])).toBe(
      "This works with Claude Code bots for now. Yours run on Codex. Make a bot on Claude Code, or choose a Claude Code subscription for one in Bot settings › Runs on.",
    );
    expect(none(state({ cannotLink: [codex, { botId: "otto", why: "other" }] }), bots)).toBe(
      "None of your bots can be linked right now.",
    );
    expect(none(state({}), [])).toBe("None of your bots can be linked right now.");
  });

  it("#9204: where no bot or not this one can be linked, says that Claude Code bots can for now", () => {
    const codex = state({ cannotLink: [{ botId: "marlow", why: "codex" }] });
    expect(none(codex, [{ id: "marlow" }])).toContain("works with Claude Code bots for now");
    expect(SERVICE_WORDS.cannot("Codex")).toContain("Only Claude Code bots can answer here");
  });

  it("#5851: names each agent that can't answer there, and none for another reason", () => {
    const [codex, kiro, copilot] = ["codex", "kiro", "copilot"].map((why) => ({ botId: why, why }));
    const line = (...cannotLink: { botId: string; why: string }[]) =>
      none(
        state({ cannotLink }),
        cannotLink.map(({ botId }) => ({ id: botId })),
      );
    expect(line(kiro!)).toContain("Yours run on Kiro. ");
    expect(line(kiro!, { botId: "otto", why: "kiro" }, codex!)).toContain(
      "Yours run on Kiro and Codex. ",
    );
    expect(line(codex!, kiro!, copilot!)).toContain(
      "Yours run on Codex, Kiro, and GitHub Copilot. ",
    );
    // A reason of a newer engine's isn't an agent's name.
    expect(line(kiro!, { botId: "otto", why: "resting" })).toBe(
      "None of your bots can be linked right now.",
    );
    const other = { botId: "pip", why: "other" };
    expect(none(state({ cannotLink: [other] }), [{ id: "pip" }, { id: "otto" }])).toBeNull();
    expect(SERVICE_WORDS.cannot("Kiro")).toBe(
      "Runs on Kiro. Only Claude Code bots can answer here for now.",
    );
    expect(SERVICE_WORDS.cannot(undefined)).toBe("Not available right now.");
  });

  it("#9523: says which computer keeps a bot from being linked, and on which one it could be", () => {
    const juniper = { id: "juniper", name: "Juniper", worksOn: "m1" };
    const pip = { id: "pip", name: "Pip", worksOn: "m2" };
    const other = (...ids: string[]) =>
      state({ cannotLink: ids.map((botId) => ({ botId, why: "other" })) });
    const only = "Only bots that work on mill can answer in Slack.";
    expect(none(other("juniper"), [juniper])).toBe(`Juniper works on studio-mac. ${only}`);
    expect(none(other("juniper", "pip"), [juniper, { ...pip, worksOn: "m1" }])).toBe(
      `Your bots work on studio-mac. ${only}`,
    );
    expect(none(other("juniper", "pip"), [juniper, pip])).toBe(
      `Your bots work on other computers. ${only}`,
    );
    expect(cannotWords(other("juniper"), juniper, COMPUTERS)).toBe(
      "Works on studio-mac. Only bots on mill can answer here.",
    );
    expect(cannotWords(other("juniper"), pip, COMPUTERS)).toBeUndefined();
    // A computer that isn't listed any more has no name here.
    expect(cannotWords(other("juniper"), { ...juniper, worksOn: "gone" }, COMPUTERS)).toBe(
      "Works on another computer. Only bots on mill can answer here.",
    );
  });

  it("#9523: a link whose bot can't answer there says why, and not that it goes to that bot", () => {
    const cannotLink = [
      { botId: "marlow", why: "codex" },
      { botId: "juniper", why: "other" },
    ];
    const links = state({ cannotLink });
    const juniper = { name: "Juniper", worksOn: "m1" };
    const row = (over: Partial<ServiceLink>, bot: { name: string; worksOn?: string }) =>
      goesLine(links, link(over), bot, COMPUTERS);
    expect(row({ botId: "otto" }, { name: "Otto" })).toBe("Goes to Otto.");
    expect(row({ botId: "otto", by: "Rae" }, { name: "Otto" })).toBe(
      "Goes to Otto. Only Rae can change it.",
    );
    expect(row({ botId: "marlow" }, { name: "Marlow" })).toBe(
      "Marlow runs on Codex. Only Claude Code bots can answer here for now.",
    );
    expect(row({ botId: "juniper", by: "Rae" }, juniper)).toBe(
      "Juniper works on studio-mac. Only bots on mill can answer here. Only Rae can change it.",
    );
    // The list says it too, of the person's own alone, after what else keeps a place from answering.
    const marlow = link({ botId: "marlow" });
    expect(groupNeeds(links, [marlow])).toBe("bot");
    expect(needsWords("bot")).toBe("A bot can't answer there");
    expect(groupNeeds(links, [link({ botId: "marlow", by: "Rae" })])).toBeNull();
    expect(groupNeeds(links, [marlow, link({ trouble: "place-gone" })])).toBe("place-gone");
  });

  it("#9523: a link whose bot only isn't ready, which can pass by itself, reads as ever", () => {
    const pip = link({ botId: "pip" });
    for (const why of ["other", "resting"]) {
      const links = state({ cannotLink: [{ botId: "pip", why }] });
      expect(goesLine(links, pip, { name: "Pip" }, COMPUTERS)).toBe("Goes to Pip.");
      expect(groupNeeds(links, [pip], [{ id: "pip" }])).toBeNull();
    }
    const away = state({ cannotLink: [{ botId: "pip", why: "other" }] });
    expect(groupNeeds(away, [pip], [{ id: "pip", worksOn: "m1" }])).toBe("bot");
  });

  it("#9523: while no bot can be reached, says which computer's connection to check", () => {
    expect(SERVICE_WORDS.unreachableLine("mill")).toBe(
      "Clawtrate's server and mill can't reach each other right now, so your bots can't answer. Check the internet connection on mill.",
    );
  });

  it("#9523: with bots kept from it by their agent and by their computer, says what a bot needs", () => {
    const juniper = { id: "juniper", worksOn: "m1" };
    const cannotLink = [
      { botId: "marlow", why: "codex" },
      { botId: "juniper", why: "other" },
    ];
    expect(none(state({ cannotLink }), [{ id: "marlow" }, juniper])).toBe(
      "Only Claude Code bots that work on mill can answer in Slack for now.",
    );
    // One here that only isn't ready yet: waiting can help.
    const resting = { botId: "otto", why: "other" };
    const bots = [{ id: "marlow" }, juniper, { id: "otto" }];
    expect(none(state({ cannotLink: [...cannotLink, resting] }), bots)).toBe(
      "None of your bots can be linked right now.",
    );
    const otto = { id: "otto", name: "Otto" };
    expect(cannotWords(state({ cannotLink: [resting] }), otto, COMPUTERS)).toBe(
      "Not available right now.",
    );
  });

  it("#4187: says why a bot can't use its tools there yet, and names Codex only for a bot on it", () => {
    expect(SERVICE_WORDS.useCodex).toBe("Not possible with Codex yet.");
    expect(SERVICE_WORDS.useUpdate).toBe(
      "Claude Code on this bot's computer needs an update first.",
    );
  });

  it("#4187: every end has its own sentence, and a button for what can be repaired, and never a code", () => {
    const repaired = ["app-removed", "sign-in-ended", "permission-missing"] as const;
    const said = [...repaired, "place-gone" as const].map((each) =>
      SERVICE_WORDS.trouble[each]("slack", "Otto"),
    );
    expect(said).toEqual([
      "Clawtrate was removed in Slack, so Otto no longer answers there.",
      "Clawtrate's sign-in to Slack ended, so Otto no longer answers there.",
      "Clawtrate is missing a permission in Slack, so Otto can't answer there.",
      "This place is gone in Slack, so Otto no longer answers there.",
    ]);
    expect(SERVICE_WORDS.trouble.moved("slack", "Otto")).toBe(
      "You linked this place from another computer, so Otto no longer answers there.",
    );
    expect(SERVICE_WORDS.trouble.ended("discord", "Otto")).toBe(
      "This link ended, so Otto no longer answers there. Link it again to go on.",
    );
    expect(SERVICE_WORDS.trouble.unrevoked("slack")).toBe(
      "Unlinked, but Slack didn't confirm that Clawtrate's sign-in there ended. Remove Clawtrate in Slack to be sure.",
    );
    expect(SERVICE_WORDS.repair.ended("discord")).toBe("Add to Discord");
    expect(repaired.map((each) => SERVICE_WORDS.repair[each]("slack"))).toEqual([
      "Add to Slack",
      "Sign in again",
      "Allow in Slack",
    ]);
  });

  it("#4187: a workspace's row says what the person's own links need, and nothing of another's", () => {
    const fine = [link({})];
    expect(groupNeeds(state({}), fine)).toBeNull();
    expect(groupNeeds(state({ reachable: false }), fine)).toBe("unreachable");
    const old = groupNeeds(state({ reachable: false, outdated: true }), fine);
    expect(old && needsWords(old)).toBe("Needs an update");
    // Once every link there has ended nothing is left to reach, so the row says what ended it.
    const over = link({ trouble: "sign-in-ended" });
    expect(groupNeeds(state({ reachable: false }), [over])).toBe("sign-in-ended");
    expect(groupNeeds(state({ reachable: false }), [over, link({})])).toBe("unreachable");
    // Slack answers in the person's own conversation again: the channel has only to be linked again.
    const channel = link({ direct: false, trouble: "sign-in-ended" });
    expect(groupNeeds(state({}), [link({ service: "slack", direct: true }), channel])).toBe(
      "ended",
    );
    expect(
      groupNeeds(state({}), [link({ service: "slack", direct: true, by: "Rae" }), channel]),
    ).toBe("sign-in-ended");
    // As in Discord, where a channel is linked again from there too.
    const rota = link({ service: "discord", direct: false, trouble: "app-removed" });
    expect(groupNeeds(state({}), [link({ service: "discord" }), rota])).toBe("ended");
    expect(groupNeeds(state({}), [rota])).toBe("app-removed");
    expect(groupNeeds(state({}), [link({}), link({ trouble: "place-gone" })])).toBe("place-gone");
    expect(groupNeeds(state({}), [link({ by: "Rae", trouble: "app-removed" })])).toBeNull();
    expect(groupNeeds(state({}), [link({ trouble: "cleanup" })])).toBeNull();
    expect(groupNeeds(state({}), [link({ trouble: "unrevoked" })])).toBe("unrevoked");
  });

  const at = { ...link({}), placeId: "D0HARBOUR" };
  it("#4187: a place with no bot left keeps its row while the engine keeps it, and an unlinked one is never taken over from", () => {
    for (const trouble of ["cleanup", "unrevoked", "moved", "ended"] as const) {
      const kept = state({ links: [link({ trouble })] });
      expect(serviceGroups(kept)).toHaveLength(1);
      expect(ownLinkAt(kept, at) !== undefined, trouble).toBe(
        trouble === "moved" || trouble === "ended",
      );
    }
    // Another person's link says no place, which is never the same place.
    const { placeId: _, ...theirs } = link({ by: "Rae" });
    expect(ownLinkAt(state({ links: [theirs] }), at)).toBeUndefined();
    expect(ownLinkAt(state({ links: [{ ...theirs, by: null }] }), at)).toBeUndefined();
  });

  it("#4187: the question before a switch goes on holds what it means, and Slack's own line only for Slack", () => {
    const { askUse, useLine, toolsMeans, askRead, readMeans, readMore } = SERVICE_WORDS;
    expect(useLine).toBe(
      "It asks on your own device before a change, a command, a web address or an email.",
    );
    expect(askUse("Otto", "discord")).toBe("Let Otto use its tools and accounts from Discord?");
    expect(toolsMeans("Otto", "discord")).toEqual([
      "The first use of a connected account in a request asks too.",
      "Once a chat there has run a command or read something another person wrote, Otto can't use your accounts in it. Start a new chat to use them again.",
      "Settings, other bots, saved logins and the computer's screen are never used from there.",
    ]);
    expect(toolsMeans("Otto", "slack")).toEqual([
      ...toolsMeans("Otto", "discord"),
      "Whoever runs your Slack workspace may be able to read this chat.",
    ]);
    expect(askUseMeans("Otto", "slack")).toEqual([
      "It asks on your own device before a change, a command, a web address or an email, and the first time a request uses a connected account.",
      ...toolsMeans("Otto", "slack").slice(1),
    ]);
    expect(askUseMeans("Otto", "discord")).toEqual(askUseMeans("Otto", "slack").slice(0, 3));
    expect(askRead("Otto", "#desk")).toBe("Let Otto read #desk?");
    expect(readMeans("Otto", "#desk")).toEqual([
      "Slack will ask to let Clawtrate view the messages in every public channel it was added to, and the names of public channels. Otto reads only #desk: its last messages, and only when you ask something that needs them.",
      "Messages pass through Clawtrate's server on their way to your computer. It doesn't save or log them.",
    ]);
    expect(readMore("Otto", "#desk")).toBe(
      "Once Otto has read #desk in a chat, it can't use your accounts there. Turning this off stops the reading at once. Slack keeps the permission until Clawtrate is removed there.",
    );
  });

  it("#4187: why Read channel is still off after a try is said, and never that nothing changed at Slack", () => {
    expect(SERVICE_WORDS.readEnded).toEqual({
      expired: "The time ran out, so it's still off.",
      admin: "Your Slack admin has to approve Clawtrate first.",
      refused: "Couldn't turn it on.",
      "other-account": "That was another Slack account, so it's still off.",
    });
  });

  it("#4187: a bot that only answers reads files, and one that may use its tools sends them too", () => {
    const only = {
      name: "Send files",
      line: "It reads the pictures and text files you attach yourself.",
    };
    expect(filesWords("slack", [])).toEqual(only);
    expect(filesWords("slack", [link({}), link({ use: null })])).toEqual(only);
    expect(filesWords("slack", [link({ use: "codex" })])).toEqual(only);
    const both = "Send and get files";
    expect(filesWords("slack", [link({ use: "on" })])).toEqual({
      name: both,
      line: "Up to 32 MB each, both ways.",
    });
    expect(filesWords("discord", [link({ use: "on" })]).line).toBe("Up to 20 MB each, both ways.");
    // In a channel it still only answers.
    expect(filesWords("slack", [link({ use: "on" }), link({ use: null })])).toEqual({
      name: both,
      line: "Up to 32 MB each, both ways, in your direct messages.",
    });
  });
});
