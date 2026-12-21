// All OpenClaw settings (docs/design/gateway-settings.md section 5): a control offered only for a
// switch, a closed choice or a number that can hold no secret, that no other part of Clawtrate
// writes, outside `gateway`, `hooks` and `plugins`, and the check a value meets before it is sent.
// The settings here are made up, in the shape the list keeps.

import { describe, expect, it } from "vitest";
import {
  changeRefusal,
  offered,
  rangeWords,
  rowOf,
  settingControl,
  settingProblem,
  type SchemaSetting,
} from "../src/gateway-schema.ts";
import {
  CANT_CHANGE_HERE,
  closedHere,
  fitsControl,
  SECRET_REFUSED,
} from "../src/gateway-settings.ts";

const setting = (path: string, more: Partial<SchemaSetting>): SchemaSetting => ({
  path,
  label: null,
  help: null,
  group: path.split(".")[0]!,
  kind: "listed",
  check: {},
  secret: false,
  owner: null,
  ...more,
});
const NUMBERS = {
  "media.maxMb": setting("media.maxMb", {
    kind: "number",
    check: { integer: true, min: 1, max: 500 },
  }),
  "media.ratio": setting("media.ratio", {
    kind: "number",
    check: { min: 0, minExclusive: true, max: 1, maxExclusive: true },
  }),
  "media.step": setting("media.step", {
    kind: "number",
    check: { integer: true, min: 0, multipleOf: 5 },
  }),
  "media.any": setting("media.any", { kind: "number" }),
};
const at = (path: keyof typeof NUMBERS) => NUMBERS[path];
const SWITCH = setting("browser.profile", { kind: "switch" });
const CHOICE = setting("browser.mode", {
  kind: "choice",
  check: { choices: ["loopback", "lan", "tailnet"] },
});
const NUMBER = setting("agents.defaults.timeoutSeconds", {
  kind: "number",
  check: { integer: true, min: 1 },
});

describe("F-623: All OpenClaw settings: the schema's settings and their kinds", () => {
  it("a number outside the subtrees is offered, with the schema's own bounds and its range in words", () => {
    for (const each of Object.values(NUMBERS)) {
      expect(offered(each), each.path).toBe(true);
      expect(changeRefusal(each), each.path).toBeNull();
    }
    expect(rangeWords(at("media.maxMb").check)).toBe("1 to 500");
    expect(rangeWords(at("media.ratio").check)).toBe("more than 0 and less than 1");
    expect(rangeWords(at("media.step").check)).toBe("at least 0, in steps of 5");
    expect(rangeWords(at("media.any").check)).toBeNull();
    expect(settingControl(at("media.maxMb"))).toEqual({
      kind: "number",
      integer: true,
      min: 1,
      max: 500,
    });
    expect(rowOf(at("media.maxMb"), { value: 25, set: true }, "hot")).toMatchObject({
      value: 25,
      offered: true,
    });
  });

  it("a number that isn't one the setting takes is refused before anything is sent: not a number, a fraction, each bound, an unsafe integer, a text or a boolean", () => {
    const fits = (path: keyof typeof NUMBERS, value: unknown) =>
      fitsControl(settingControl(at(path))!, value);
    expect(settingProblem(at("media.maxMb"), 25)).toBeNull();
    expect(settingProblem(at("media.maxMb"), Number.NaN)).toBe(
      "Use a number. Nothing was changed.",
    );
    expect(settingProblem(at("media.maxMb"), 2.5)).toBe("Use a whole number. Nothing was changed.");
    expect(settingProblem(at("media.maxMb"), 0)).toBe(
      "Use a number from 1 to 500. Nothing was changed.",
    );
    expect(settingProblem(at("media.maxMb"), 501)).toBe(
      "Use a number from 1 to 500. Nothing was changed.",
    );
    expect(settingProblem(at("media.ratio"), 0)).toBe(
      "Use a number that is more than 0 and less than 1. Nothing was changed.",
    );
    expect(settingProblem(at("media.step"), 7)).toBe(
      "Use a number that is at least 0, in steps of 5. Nothing was changed.",
    );
    expect(settingProblem(at("media.any"), 2 ** 60)).toBe(
      "Use a smaller number. Nothing was changed.",
    );
    expect(settingProblem(at("media.maxMb"), "25")).toBe("Use a number. Nothing was changed.");
    expect(settingProblem(at("media.maxMb"), true)).toBe("Use a number. Nothing was changed.");
    for (const [path, value, ok] of [
      ["media.ratio", 0.5, true],
      ["media.ratio", 1, false],
      ["media.step", 10, true],
      ["media.step", 11, false],
      ["media.any", -3.25, true],
      ["media.any", Number.MAX_SAFE_INTEGER + 2, false],
      ["media.any", Number.POSITIVE_INFINITY, false],
      ["media.any", "3", false],
    ] as const)
      expect(fits(path, value), `${path} ${String(value)}`).toBe(ok);
  });

  it("a closed choice outside the subtrees is offered and takes only its own values", () => {
    expect(offered(CHOICE)).toBe(true);
    expect(changeRefusal(CHOICE)).toBeNull();
    expect(settingProblem(CHOICE, "lan")).toBeNull();
    expect(settingProblem(CHOICE, "everywhere")).toBe(
      "Choose one of the offered values. Nothing was changed.",
    );
    expect(settingProblem(CHOICE, true)).toBe(
      "Choose one of the offered values. Nothing was changed.",
    );
    expect(settingProblem(SWITCH, "yes")).toBe("Choose on or off. Nothing was changed.");
    expect(settingProblem(SWITCH, true)).toBeNull();
  });

  it("C. a made-up switch, choice or number under gateway, hooks or plugins, on no list, is offered nothing", () => {
    for (const path of [
      "gateway.futureListener.enabled",
      "hooks.futureRelay.enabled",
      "plugins.entries.acme.config.futureSwitch",
    ])
      for (const made of [
        { ...SWITCH, path },
        { ...CHOICE, path: `${path}Mode` },
        { ...NUMBER, path: `${path}Count` },
      ]) {
        expect(closedHere(made.path), made.path).toBe(true);
        expect(offered(made), made.path).toBe(false);
        expect(changeRefusal(made), made.path).toBe(CANT_CHANGE_HERE);
        expect(settingProblem(made, true), made.path).toBe(
          "This setting can't be changed here. Nothing was changed.",
        );
      }
    for (const path of ["gateway", "hooks", "plugins", "gateway.bind", "mcp.apps.enabled"])
      expect(closedHere(path), path).toBe(true);
    for (const path of [
      "gateways.enabled",
      "discovery.mdns.mode",
      "browser.profile",
      "mcp.servers",
    ])
      expect(closedHere(path), path).toBe(false);
  });

  it("a setting that can hold a secret, another part writes, or that is a text is never offered", () => {
    expect(changeRefusal({ ...SWITCH, secret: true })).toBe(SECRET_REFUSED);
    expect(changeRefusal({ ...NUMBER, owner: "Default model" })).toBe(
      "This setting is changed in Default model.",
    );
    expect(changeRefusal(setting("messages.ackReaction", { kind: "text" }))).toBe(CANT_CHANGE_HERE);
    expect(
      changeRefusal({ ...SWITCH, path: "plugins.entries.codex.config.computerUse.enabled" }),
    ).toBe(CANT_CHANGE_HERE);
    expect(changeRefusal(null)).toBe("OpenClaw doesn't list that setting. Nothing was changed.");
  });
});
