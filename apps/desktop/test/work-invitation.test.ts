import { describe, it, expect } from "vitest";
import { readWorkInvitation, workInvitation } from "@clawtrate/core";
import { engineLink, parseEngineLink } from "@clawtrate/engine-client";
import { givenSetupLink, pastedSetupCode } from "../src/main/other-computer-commands.ts";

const made = {
  kind: "made",
  host: "studio.example.net",
  code: "PICTURESONLYABCDEFGH",
  engineId: "12345678-1234-4567-8901-123456789abc",
  key: "A".repeat(43),
  expiresAt: 100,
} as const;

describe("work invitations", () => {
  it("#8679: Paste accepts either kind, but opening a link accepts only a device code", () => {
    const device = engineLink(made.host, made.code);
    const work = workInvitation(made)!;
    expect(work).not.toContain("://");
    expect(pastedSetupCode(" " + work + "\n")).toBe(work);
    expect(givenSetupLink(work)).toBeNull();
    expect(parseEngineLink(work)).toBeNull();
    expect(pastedSetupCode(device)).toBe(device);
    expect(readWorkInvitation(device)).toBeNull();
    expect(readWorkInvitation("clawtrate://enroll?" + work)).toBeNull();
    expect(pastedSetupCode(made.code)).toBeNull();
    expect(readWorkInvitation(work)).toEqual({
      host: made.host,
      code: made.code,
      engineId: made.engineId,
      via: "key",
      fingerprint: made.key,
    });
    expect(
      readWorkInvitation(workInvitation({ ...made, host: "Studio.local:4567", pin: made.key })),
    ).toMatchObject({ host: "Studio.local:4567", via: "pin", fingerprint: made.key });
  });
  it("#8679: a work invitation needs one complete destination, engine, key and one-use code", () => {
    const work = workInvitation(made)!;
    for (const host of [
      null,
      "127.0.0.1:4444",
      "localhost:443",
      "LOCALHOST:5555",
      "[::ffff:7f00:1]:5555",
      "[::1]:4444",
      "127.1",
      "studio:70000",
      "studio/other",
      "person@studio",
      "studio#key=x",
      "studio?code=x",
      "studio|other",
    ]) {
      expect(workInvitation({ ...made, host })).toBeNull();
    }
    expect(workInvitation({ ...made, pin: "Q".repeat(43) })).toBeNull();
    for (const bad of [
      work + "|extra",
      work + work,
      work.slice(0, -1),
      work.replace(made.engineId, "id"),
      work.replace(made.key, ""),
      work.replace("|key|", "|other|"),
      work.replace("-1|", "-2|"),
    ]) {
      expect(pastedSetupCode(bad)).toBeNull();
    }
  });
});
