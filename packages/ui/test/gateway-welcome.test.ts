// The first launch of an install that connected to an OpenClaw gateway: the welcome block with its
// way back, and the gateway's machine first among where the bots live, ready to press.
import type { ClawtrateBridge, FoundMachine, GatewayBefore } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { gatewayMachine, MachinesList } from "../src/setup/WhereBotsLive.tsx";
import {
  ENGINE_MERGE_DAY,
  WAY_BACK_VERSION,
  wayBackLink,
  wayBackUntil,
} from "../src/setup/way-back.ts";

const bridge = {
  send: () => Promise.resolve(),
  invoke: () => new Promise(() => {}),
  getState: () => ({ connection: {}, bots: [] }),
  subscribe: () => () => {},
} as unknown as ClawtrateBridge;

const machine = (name: string, windows = false): FoundMachine => ({
  name,
  names: [name],
  from: ["tailscale"],
  windows,
  online: null,
});
const FOUND = [machine("studio"), machine("devbox"), machine("gamebox", true)];

/** Panel 1's rows, each as its name, line and button, in order; and the welcome's title. */
function list(before: GatewayBefore | undefined, found: readonly FoundMachine[] = FOUND) {
  const html = renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(MachinesList, {
        here: "this Mac",
        inApp: true,
        found,
        before,
        onUse: () => {},
        onAdd: () => {},
        onThisMac: () => {},
        onAnother: () => {},
        onSetupCode: () => {},
        onSkip: () => {},
      }),
    }),
  ).replaceAll("&#x27;", "'");
  const rows = [...html.matchAll(/<li class="fr-agent"[^>]*>([\s\S]*?)<\/li>/g)].map(([, row]) =>
    row!
      .replace(/<button[^>]*data-variant="primary"[^>]*>([^<]*)/g, "[$1]")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
  const title = /<h2[^>]*>([^<]*)<\/h2>/.exec(html)?.[1];
  return { html, rows, title };
}

describe("the way back", () => {
  it("is two weeks from the merge, as a month and day in the person's locale", () => {
    expect(ENGINE_MERGE_DAY).toBe("2026-12-11");
    expect(wayBackUntil("en-US")).toBe("December 25");
    expect(wayBackUntil("de-DE")).toBe("25. Dezember");
  });

  it("links to the version's release page", () => {
    expect(wayBackLink("0.1.1-beta.20261209.1")).toBe(
      "https://github.com/sidebandstudio/clawtrate/releases/tag/v0.1.1-beta.20261209.1",
    );
  });

  it('ends the welcome\'s "i" with its sentence and Download ‹version›', () => {
    const { html, title } = list({ at: "here" });
    expect(title).toBe("Clawtrate now runs your bots itself");
    expect(html).not.toContain("the old way");
    // Balanced, its "i" kept with the last word; the ordinary lead has neither.
    expect(html).toMatch(
      /<p class="fr-tipped">Bring your bots over with their chats\. Your OpenClaw stays as it <span class="fr-keep">is\.<button/,
    );
    const ordinary = list(undefined).html;
    expect(ordinary).not.toContain("fr-tipped");
    expect(ordinary).not.toContain("fr-keep");
    expect(html).toContain(
      `Clawtrate ${WAY_BACK_VERSION} still connects to an OpenClaw gateway, and stays available until ${wayBackUntil()}.`,
    );
    expect(html).toContain(
      `<a class="fr-link" href="${wayBackLink()}" target="_blank" rel="noreferrer noopener">Download ${WAY_BACK_VERSION}</a>`,
    );
  });
});

it("#5255 #6640: the page where a computer is chosen says bots run on a plan or free models, and when they work", () => {
  const { html, rows } = list(undefined);
  expect(html).toContain(
    "Your bots work on a computer you choose, with your own plan or free models.",
  );
  expect(rows.join("\n")).toContain("Bots work while Clawtrate is open and this Mac is awake.");
});

describe("the gateway's machine", () => {
  it("is matched by its name, or its address's first label", () => {
    expect(gatewayMachine("devbox.tailnet.example", FOUND)?.name).toBe("devbox");
    expect(gatewayMachine("Studio", FOUND)?.name).toBe("studio");
    expect(gatewayMachine("2001:db8::7", FOUND)).toBeNull();
    expect(gatewayMachine("homelab.local", FOUND)).toBeNull();
  });

  it("takes the machine with the host's own name before one that only shares its first label", () => {
    // The settings' "attic" leads elsewhere; the tailnet's attic, offline, is the gateway's.
    const alias: FoundMachine = {
      ...machine("attic"),
      names: ["attic", "203.0.113.20"],
      from: ["ssh"],
    };
    const device: FoundMachine = {
      ...machine("attic.tailnet.example"),
      names: ["attic.tailnet.example", "198.51.100.2"],
      online: false,
    };
    expect(gatewayMachine("attic.tailnet.example", [alias, device])).toBe(device);
    // At one name, a machine Tailscale lists comes before one only the settings name.
    const named: FoundMachine = {
      ...machine("loft"),
      names: ["loft", "198.51.100.5"],
      from: ["ssh"],
    };
    const listed: FoundMachine = { ...machine("attic"), names: ["attic", "198.51.100.5"] };
    expect(gatewayMachine("198.51.100.5", [named, listed])).toBe(listed);
  });

  it("on this Mac: This Mac first, the one main button", () => {
    const { rows } = list({ at: "here" });
    expect(rows[0]).toBe("This Mac Your OpenClaw gateway is here. [Use this Mac]");
    expect(rows.join("\n").match(/\[/g)).toHaveLength(1);
  });

  it("on a machine found: that machine first, by its name, the one main button", () => {
    const { rows } = list({ at: "host", host: "devbox.tailnet.example" });
    expect(rows[0]).toBe("devbox Your OpenClaw gateway is here. [Use devbox]");
    expect(rows.filter((row) => row.startsWith("devbox"))).toHaveLength(1);
    expect(rows[2]).toBe(
      "This Mac Bots work while Clawtrate is open and this Mac is awake. Use this Mac",
    );
    expect(rows.join("\n").match(/\[/g)).toHaveLength(1);
  });

  it("not found: still first, named by the address's host", () => {
    const { rows } = list({ at: "host", host: "2001:db8::7" });
    expect(rows[0]).toBe("2001:db8::7 Your OpenClaw gateway is here. [Use 2001:db8::7]");
  });

  it("on Windows: its row as it is, and This Mac first, the one main button", () => {
    const { rows } = list({ at: "host", host: "gamebox" });
    expect(rows[0]).toBe(
      "This Mac Bots work while Clawtrate is open and this Mac is awake. [Use this Mac]",
    );
    expect(rows.join("\n").match(/\[/g)).toHaveLength(1);
    expect(rows).toContain(
      "gamebox Needs a setup code from Clawtrate on that computer. Connect with a code",
    );
    expect(rows.join("\n")).not.toContain("gateway is here");
  });

  it("is matched by any of its machine's names, and is that machine's one row", () => {
    const attic: FoundMachine = {
      name: "attic",
      names: ["attic", "loft", "attic.tailnet-example.ts.net", "198.51.100.2"],
      from: ["ssh", "tailscale"],
      windows: false,
      online: true,
    };
    const found = [machine("studio"), attic];
    for (const host of ["loft", "attic.tailnet-example.ts.net", "198.51.100.2", "Loft.lan"]) {
      expect(gatewayMachine(host, found), host).toBe(attic);
      const { rows } = list({ at: "host", host }, found);
      expect(rows[0], host).toBe("attic Your OpenClaw gateway is here. [Use attic]");
      expect(
        rows.filter((row) => /attic|loft/.test(row)),
        host,
      ).toHaveLength(1);
    }
  });

  it("an install that never connected to one: the ordinary welcome", () => {
    const { rows, title } = list(undefined);
    expect(title).toBe("Welcome to Clawtrate");
    expect(rows[0]).toMatch(/^studio /);
    expect(rows.join("\n")).not.toContain("[");
  });
});

describe("a machine's line", () => {
  it("#8835: each Windows computer's button has its name, for a screen reader", () => {
    const { html } = list(undefined, [machine("gamebox", true), machine("garden-pc", true)]);
    const names = [...html.matchAll(/aria-label="([^"]*)"[^>]*>Connect with a code</g)];
    expect(names.map(([, name]) => name)).toEqual([
      "Connect with a code to gamebox",
      "Connect with a code to garden-pc",
    ]);
  });

  it("offline: Not online right now., its button kept; Windows: its own line", () => {
    const offline = (name: string, windows = false): FoundMachine => ({
      ...machine(name, windows),
      online: false,
    });
    const { rows } = list(undefined, [
      machine("studio"),
      offline("old-mini"),
      offline("garden-pc", true),
    ]);
    expect(rows).toContain("old-mini Not online right now. Use old-mini");
    expect(rows).toContain(
      "garden-pc Needs a setup code from Clawtrate on that computer. Connect with a code",
    );
    expect(rows).toContain("studio Found on your Tailscale Use studio");
  });
});
