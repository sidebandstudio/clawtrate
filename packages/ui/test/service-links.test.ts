// Slack and Discord in Settings › Connections: which links show, and the words a link is named by.
import type { ServiceLink, ServiceLinksState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { ownLinkAt } from "../src/connections/ServiceDialogs.tsx";
import { groupNeeds, serviceGroups } from "../src/connections/ServiceLinks.tsx";
import {
  askUseMeans,
  endedNote,
  movedWords,
  noBotsLine,
  placeTitle,
  placeWords,
  SERVICE_WORDS,
  workspaceTitle,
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

describe("#4187: Slack and Discord in Connections", () => {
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
    expect(placeTitle(link({ service: "discord" }))).toBe("A direct message");
    expect(placeWords(link({}))).toBe("your Slack messages");
    expect(placeWords(link({}), true)).toBe("your Slack messages in Harbour Press");
    expect(placeWords(link({ workspace: null }), true)).toBe("your Slack messages");
    expect(placeWords(link({ service: "discord", place: "#rota", direct: false }))).toBe(
      "#rota in Discord",
    );
    expect(movedWords(link({}), "Otto", "Pip")).toBe(
      "Your Slack messages now go to Pip, not Otto.",
    );
    expect(
      movedWords(link({ service: "discord", place: "#rota", direct: false }), "Pip", "Otto"),
    ).toBe("#rota in Discord now goes to Otto, not Pip.");
  });

  it("#4187: says how messages travel, and why linking ended with nothing changed", () => {
    expect(SERVICE_WORDS.transit).toBe(
      "Messages pass through Clawtrate's server on their way to your computer. It doesn't keep or log them.",
    );
    expect(endedNote({ step: "ended", service: "slack", why: "admin" }, "slack")).toBe(
      "Not linked. Your Slack admin has to approve Clawtrate first.",
    );
    expect(endedNote({ step: "ended", service: "slack", why: "cancelled" }, "discord")).toBeNull();
    expect(endedNote({ step: "browser", service: "slack" }, "slack")).toBeNull();
  });

  it("#4187: names the place a page is for, and calls Discord's direct messages no server", () => {
    expect(workspaceTitle(link({}))).toBe("Harbour Press");
    expect(workspaceTitle(link({ workspace: null }))).toBe("A Slack workspace");
    expect(workspaceTitle(link({ service: "discord", workspace: null }))).toBe(
      "Direct messages in Discord",
    );
    expect(workspaceTitle(link({ service: "discord", workspace: null, direct: false }))).toBe(
      "A Discord server",
    );
  });

  it("#4187: says why no bot can be linked, and nothing while one can", () => {
    const bots = [{ id: "otto" }, { id: "marlow" }];
    const codex = { botId: "marlow", why: "codex" } as const;
    expect(noBotsLine(state({ cannotLink: [codex] }), bots)).toBeNull();
    expect(noBotsLine(state({ cannotLink: [codex] }), [{ id: "marlow" }])).toBe(
      "Your bots run on Codex. Not available here yet.",
    );
    expect(noBotsLine(state({ cannotLink: [codex, { botId: "otto", why: "other" }] }), bots)).toBe(
      "None of your bots can be linked right now.",
    );
    expect(noBotsLine(state({}), [])).toBe("None of your bots can be linked right now.");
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
    const { askUse, useLine, useMeans, askRead, readMeans } = SERVICE_WORDS;
    expect(useLine).toBe(
      "It asks on your own device before a change, a command, a web address or an email.",
    );
    expect(askUse("Otto", "discord")).toBe("Let Otto use its tools and accounts from Discord?");
    expect(useMeans.discord).toEqual([
      "The first use of a connected account in a request asks too.",
      "After a command, a web page, a forwarded message or someone else's file, accounts stay closed for the rest of that chat.",
      "Settings, other bots, saved logins and the computer's screen are never used from there.",
    ]);
    expect(useMeans.slack).toEqual([
      ...useMeans.discord,
      "Whoever runs your Slack workspace may be able to read this chat.",
    ]);
    expect(askUseMeans("slack")).toEqual([
      "It asks on your own device before a change, a command, a web address or an email, and the first time a request uses a connected account.",
      ...useMeans.slack.slice(1),
    ]);
    expect(askUseMeans("discord")).toEqual(askUseMeans("slack").slice(0, 3));
    expect(askRead("Otto", "#desk")).toBe("Let Otto read #desk?");
    expect(readMeans("#desk")).toHaveLength(2);
  });

  it("#4187: says how large a file each service takes", () => {
    expect(SERVICE_WORDS.filesLine("slack")).toBe("Up to 32 MB each, both ways.");
    expect(SERVICE_WORDS.filesLine("discord")).toBe("Up to 20 MB each, both ways.");
  });
});
