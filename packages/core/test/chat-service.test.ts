import { describe, expect, it } from "vitest";
import { chatDirectAddress, chatEngineId, chatPlaceAddress } from "../src/index.ts";

describe("an engine's id at the channel service", () => {
  it("#4187: is the SHA-256 of its raw public key", () => {
    // The bytes 0 to 31, and 32 bytes of 255.
    expect(chatEngineId("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")).toBe(
      "Yw3NKWbEM2aRElRIu7JbT_QSpJxzLbLIq8G4WBvXEN0",
    );
    expect(chatEngineId("__________________________________________8")).toBe(
      "r5YTdg9yY1-9tEpaCmPDnxKvMPlQpu5clxvhiOicQFE",
    );
  });

  it("#4187: is nothing for anything but a raw key", () => {
    for (const key of ["", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}=`, "+".repeat(43)])
      expect(chatEngineId(key)).toBeNull();
  });
});

describe("the address of a person's own conversation with the app", () => {
  const at = { service: "slack", workspaceId: "T0HARBOUR", appId: "A0CLAWTRATE" } as const;

  it("#4187: leads to it in Slack by the app's id and the workspace's", () => {
    expect(chatDirectAddress(at)).toBe(
      "https://slack.com/app_redirect?app=A0CLAWTRATE&team=T0HARBOUR",
    );
  });

  it("#5450: is the app's profile in Discord, or without an id of Discord's the person's own messages", () => {
    const at = { service: "discord", workspaceId: "@me" } as const;
    expect(chatDirectAddress({ ...at, appId: "900000000000000001" })).toBe(
      "https://discord.com/users/900000000000000001",
    );
    for (const appId of [undefined, "", "@me", "A0CLAWTRATE", "9000000000000001/../1", "1\n"])
      expect(chatDirectAddress({ ...at, appId }), appId).toBe("https://discord.com/channels/@me");
  });

  it("#4187: is none in Slack without the app's id, or for an id that isn't Slack's", () => {
    const { appId: _, ...without } = at;
    expect(chatDirectAddress(without)).toBeNull();
    for (const appId of ["", "A", "T0HARBOUR", "a0clawtrate", "A0&team=T1", "../A0", "A0CLAW\n"])
      expect(chatDirectAddress({ ...at, appId }), appId).toBeNull();
    for (const workspaceId of ["", "@me", "T0/..", "T0&app=A1"])
      expect(chatDirectAddress({ ...at, workspaceId }), workspaceId).toBeNull();
    expect(chatDirectAddress({ ...at, service: "resting" as "slack" })).toBeNull();
  });
});

describe("a linked channel's address", () => {
  const slack = {
    service: "slack",
    workspaceId: "T0HARBOUR",
    placeId: "C0DESK",
    direct: false,
  } as const;
  const discord = {
    service: "discord",
    workspaceId: "880000000000000001",
    placeId: "880000000000000002",
    direct: false,
  } as const;

  it("#4187: leads to the channel at its own service, by the link's ids", () => {
    expect(chatPlaceAddress(slack)).toBe(
      "https://slack.com/app_redirect?team=T0HARBOUR&channel=C0DESK",
    );
    expect(chatPlaceAddress(discord)).toBe(
      "https://discord.com/channels/880000000000000001/880000000000000002",
    );
  });

  it("#4187: is none for the person's own conversation, another person's link or an id that isn't the service's", () => {
    expect(chatPlaceAddress({ ...slack, placeId: "U0ANA", direct: true })).toBeNull();
    expect(
      chatPlaceAddress({
        ...discord,
        workspaceId: "@me",
        placeId: "880000000000000003",
        direct: true,
      }),
    ).toBeNull();
    const { placeId: _, ...theirs } = slack;
    expect(chatPlaceAddress(theirs)).toBeNull();
    for (const placeId of ["", "C0&team=T1", "../C0DESK", "c0desk", "C0DESK\n"])
      expect(chatPlaceAddress({ ...slack, placeId }), placeId).toBeNull();
    for (const workspaceId of ["@me", "1/2", "880000000000000001/..", "T0HARBOUR"])
      expect(chatPlaceAddress({ ...discord, workspaceId }), workspaceId).toBeNull();
    expect(chatPlaceAddress({ ...slack, service: "resting" as "slack" })).toBeNull();
  });
});
