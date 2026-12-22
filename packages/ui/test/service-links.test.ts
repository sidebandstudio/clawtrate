// Slack and Discord in Settings › Connections: which links show, and the words a link is named by.
import type { ServiceLink, ServiceLinksState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { groupNeeds, serviceGroups } from "../src/connections/ServiceLinks.tsx";
import {
  endedNote,
  movedWords,
  placeTitle,
  placeWords,
  SERVICE_WORDS,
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

  it("#4187: every end has its own sentence and one button that repairs it, and never a code", () => {
    const troubles = ["app-removed", "sign-in-ended", "permission-missing", "place-gone"] as const;
    const said = troubles.map((each) => SERVICE_WORDS.trouble[each]("slack", "Otto"));
    expect(said).toEqual([
      "Clawtrate was removed in Slack, so Otto no longer answers there.",
      "Clawtrate's sign-in to Slack ended, so Otto no longer answers there.",
      "Clawtrate is missing a permission in Slack, so Otto can't answer there.",
      "This place is gone in Slack, so Otto no longer answers there.",
    ]);
    expect(troubles.map((each) => SERVICE_WORDS.repair[each]("slack"))).toEqual([
      "Add to Slack",
      "Sign in again",
      "Allow in Slack",
      "Remove",
    ]);
  });

  it("#4187: a workspace's row says what the person's own links need, and nothing of another's", () => {
    const fine = [link({})];
    expect(groupNeeds(state({}), fine)).toBeNull();
    expect(groupNeeds(state({ reachable: false }), fine)).toBe("unreachable");
    expect(groupNeeds(state({}), [link({}), link({ trouble: "place-gone" })])).toBe("place-gone");
    expect(groupNeeds(state({}), [link({ by: "Rae", trouble: "app-removed" })])).toBeNull();
    expect(groupNeeds(state({}), [link({ trouble: "cleanup" })])).toBeNull();
  });

  it("#4187: says how large a file each service takes", () => {
    expect(SERVICE_WORDS.filesLine("slack")).toBe("Up to 32 MB each, both ways.");
    expect(SERVICE_WORDS.filesLine("discord")).toBe("Up to 20 MB each, both ways.");
  });
});
