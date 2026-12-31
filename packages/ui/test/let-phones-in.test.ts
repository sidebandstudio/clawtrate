// Let devices in, on this Mac's page: what it asks for, and what helps once that didn't work.
// Mounted, on a made-up bridge.
import {
  initialState,
  type BackgroundEngineAnswer,
  type BridgeCommand,
  type ClawtrateBridge,
  type ConnectionState,
  type LetInWay,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { onClick?: () => void };
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});

const { BridgeProvider } = await import("../src/bridge.tsx");
const { LetPhonesIn } = await import("../src/setup/LetPhonesIn.tsx");

const engine = { state: "open", app: "on" } as const;
const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  engine: true,
  scopes: ["read", "operate", "manage"],
  backgroundEngine: engine,
  gatewayId: "engine-1",
};

let shown: Renderer;
let asked: BridgeCommand[];
/** The card for `way`; each press is answered by the next of `answers`, or never. */
async function open(
  way: LetInWay,
  answers: (BackgroundEngineAnswer | { kind: "looked"; available: boolean })[],
  wifiOff = true,
  openers: Partial<Pick<ClawtrateBridge, "openTailscaleCertificates" | "openTailscaleApp">> = {},
) {
  asked = [];
  const state = { ...initialState, connection };
  const bridge = {
    ...openers,
    getState: () => state,
    subscribe: () => () => {},
    invoke: (command: BridgeCommand) => {
      asked.push(command);
      const answer = answers.shift();
      return answer === undefined ? new Promise(() => {}) : Promise.resolve(answer);
    },
  } as unknown as ClawtrateBridge;
  const card = createElement(LetPhonesIn, { engine, way, wifiOff, onClickCapture() {} });
  await act(async () => {
    shown = create(createElement(BridgeProvider, { bridge, children: card }));
  });
}
afterEach(async () => {
  await act(() => shown.unmount());
  vi.unstubAllGlobals();
});

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const text = () => textOf(shown.root);
const labels = () =>
  shown.root
    .findAll((node) => node.type === "button" && node.props["aria-label"] === undefined)
    .map(textOf);
/** Presses the last button that reads `label`: in the question while it is open. */
const press = (label: string) =>
  act(async () => {
    const found = shown.root.findAll((node) => node.type === "button" && textOf(node) === label);
    found.at(-1)!.props.onClick!();
  });
const alerts = () => shown.root.findAll((node) => node.props.role === "alert").map(textOf);

const drawn = { state: "open", app: "on" };
const letIn = (way: LetInWay) => ({ type: "backgroundEngineLetIn", drawn, way });
const newKey = { type: "backgroundEngineNewKey", drawn };
const closed = { kind: "not-let-in", tailscale: "not-running" } as const;
const lost = { kind: "not-let-in", wifi: { kind: "no-key", why: "gone" } } as const;
const unreadable = { kind: "not-let-in", wifi: { kind: "no-key", why: "unreadable" } } as const;

describe("letting devices in, on this Mac's page", () => {
  it("#4124: after Tailscale didn't work, Use Wi-Fi instead lets phones in over the Wi-Fi with that press", async () => {
    await open("tailscale", [closed]);
    expect(labels()).toEqual(["Let devices in"]);
    await press("Let devices in");
    expect(alerts()).toEqual(["Tailscale isn't running on this Mac."]);
    expect(labels()).toEqual(["Try again", "Use Wi-Fi instead"]);
    await press("Use Wi-Fi instead");
    expect(asked).toEqual([letIn("tailscale"), letIn("wifi")]);
    expect(labels()).toEqual(["Letting devices in…"]);
    expect(text()).toContain("on the same Wi-Fi as this Mac.");
    // Another press meanwhile asks for nothing more.
    await press("Letting devices in…");
    expect(asked).toHaveLength(2);
  });

  it("#4124: when the Wi-Fi doesn't work either, the page says why for the Wi-Fi, and Try again asks for it", async () => {
    const taken = { kind: "not-let-in", wifi: { kind: "port-taken", port: 4791 } } as const;
    await open("tailscale", [closed, taken]);
    await press("Let devices in");
    await press("Use Wi-Fi instead");
    expect(alerts()).toEqual([
      "Another program on this Mac is in the way (port 4791). Quit it, or restart this Mac, then press Try again.",
    ]);
    expect(labels()).toEqual(["Try again"]);
    await press("Try again");
    expect(asked.slice(1)).toEqual([letIn("wifi"), letIn("wifi")]);
  });

  it("#4124: a Wi-Fi that is on already isn't offered instead of Tailscale", async () => {
    await open("tailscale", [closed], false);
    await press("Let devices in");
    expect(labels()).toEqual(["Try again"]);
  });

  it("#4124: with its key lost, the page asks before it makes a new one, then lets phones in without another press", async () => {
    await open("wifi", [lost, { kind: "done" }]);
    await press("Let devices in");
    expect(alerts()).toEqual([
      "This Mac lost the key your devices check. To let devices in, make a new key.",
    ]);
    expect(labels()).toEqual(["Try again", "Make a new key"]);
    await press("Make a new key");
    expect(text()).toContain("Make a new key?");
    expect(text()).toContain(
      "Devices that check the old key stop connecting. Each needs a new setup code.",
    );
    expect(asked).toEqual([letIn("wifi")]);
    await press("Make a new key");
    expect(asked).toEqual([letIn("wifi"), newKey, letIn("wifi")]);
    expect(text()).not.toContain("Make a new key?");
    expect(labels()).toEqual(["Letting devices in…"]);
  });

  it("#4124: a key that can't be read keeps Try again, with Make a new key beside it", async () => {
    await open("wifi", [unreadable, { kind: "done" }]);
    await press("Let devices in");
    expect(alerts()).toEqual([
      "Clawtrate can't read the key your devices check. Restart this Mac, then press Try again.",
    ]);
    expect(labels()).toEqual(["Try again", "Make a new key"]);
    await press("Try again");
    expect(asked).toEqual([letIn("wifi"), letIn("wifi")]);
  });

  it("#5752: Try again that finds the key unreadable still says that it tried, and one that is gone doesn't", async () => {
    await open("wifi", [unreadable, unreadable, lost, lost]);
    await press("Let devices in");
    await press("Try again");
    expect(alerts()).toEqual([
      "Tried again, with the same result. Clawtrate can't read the key your devices check. Restart this Mac, then press Try again.",
    ]);
    expect(labels()).toEqual(["Try again", "Make a new key"]);
    for (const _ of [1, 2]) {
      await press("Try again");
      expect(alerts()).toEqual([
        "This Mac lost the key your devices check. To let devices in, make a new key.",
      ]);
    }
  });

  it("#4124: a new key that couldn't be made says why and what to do next, with no command, and Cancel leaves the page as it was", async () => {
    await open("wifi", [
      lost,
      { kind: "failed" },
      { kind: "old-key" },
      { kind: "busy", message: "Wait." },
    ]);
    await press("Let devices in");
    await press("Make a new key");
    const page = "This Mac lost the key your devices check. To let devices in, make a new key.";
    const line =
      "Clawtrate isn't allowed to move the old key. An administrator of this Mac has to move the folder “lan” out of the folder “.clawtrate-engine” in your home folder. Then press Try again.";
    for (const [label, words] of [
      ["Make a new key", "Couldn't make a new key. Press Try again."],
      ["Try again", line],
      ["Try again", "Wait."],
    ] as const) {
      await press(label);
      expect(alerts()).toEqual([page, words]);
      expect(shown.root.findAll((node) => node.type === "code")).toEqual([]);
    }
    await press("Cancel");
    expect(alerts()).toEqual([page]);
    expect(asked).toEqual([letIn("wifi"), newKey, newKey, newKey]);
  });

  it("#4124: opened again, the page says nothing of the press that failed before", async () => {
    await open("tailscale", [closed]);
    await press("Let devices in");
    expect(alerts()).toHaveLength(1);
    await act(() => shown.unmount());
    await open("tailscale", []);
    expect(alerts()).toEqual([]);
    expect(labels()).toEqual(["Let devices in"]);
  });
});

it.each(["not-running", "not-signed-in", "no-https"] as const)(
  "#8792: Let devices in opens the right Tailscale control for %s and returning never turns sharing on",
  async (tailscale) => {
    const browser = new EventTarget();
    vi.stubGlobal("window", browser);
    const app = vi.fn(async () => true);
    const certificates = vi.fn(async () => true);
    await open(
      "tailscale",
      [
        { kind: "not-let-in", tailscale },
        { kind: "looked", available: false },
        { kind: "looked", available: true },
      ],
      true,
      { openTailscaleApp: app, openTailscaleCertificates: certificates },
    );
    await press("Let devices in");
    expect(labels()).toEqual(["Try again", "Open Tailscale", "Use Wi-Fi instead"]);
    await press("Open Tailscale");
    expect(app).toHaveBeenCalledTimes(tailscale === "no-https" ? 0 : 1);
    expect(certificates).toHaveBeenCalledTimes(tailscale === "no-https" ? 1 : 0);
    const back = () =>
      act(async () => {
        browser.dispatchEvent(new Event("focus"));
      });
    await back();
    expect(labels()).toContain("Open Tailscale");
    await back();
    expect(labels()).toEqual(["Let devices in"]);
    await back();
    const look = { type: "phoneTailscaleLook", engineId: "engine-1" };
    expect(asked).toEqual([letIn("tailscale"), look, look]);
  },
);
