// Connect a phone for a person who doesn't have the app yet: TestFlight's QR in the setup code's
// place, and the way back; and what a phone that joined over Wi-Fi is told. Every code is made up.
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  PhoneCodeSheet,
  TESTFLIGHT,
  type JoinedPhone,
  type PhoneCodeLeads,
} from "../src/PhoneCodeSheet.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const WIFI: PhoneCodeLeads = { kind: "wifi", computer: "homelab" };
const LIFE = 5 * 60_000;
const newCode = vi.fn();

const sheet = (
  id: string,
  more: {
    joined?: JoinedPhone;
    making?: boolean;
    tailscale?: boolean;
    leads?: PhoneCodeLeads;
    marksOn?: string;
  } = {},
  expiresAtMs = Date.now() + LIFE,
) =>
  createElement(PhoneCodeSheet, {
    code: { link: id, qr: id, leads: more.leads ?? WIFI, expiresAtMs, marksOn: more.marksOn },
    machine: "this Mac",
    joined: more.joined ?? null,
    making: more.making ?? false,
    ...(more.tailscale !== undefined && { tailscale: more.tailscale }),
    onNewCode: newCode,
    onRemove: async () => "removed" as const,
    onClose: () => {},
  });

async function open(element: unknown) {
  newCode.mockClear();
  let tree!: Renderer;
  await act(async () => {
    tree = create(element);
  });
  const all = (type: string) => tree.root.findAll((node) => node.type === type);
  return {
    to: (next: unknown) => act(async () => tree.update(next)),
    codes: () => all("svg").flatMap((node) => (node.props["aria-label"] as string) ?? []),
    buttons: () => all("button").map((node) => textOf(node)),
    words: () => ["p", "span"].flatMap((type) => all(type).map((node) => textOf(node))).join("\n"),
    press: (label: string) =>
      act(async () => {
        const [button] = all("button").filter((node) => textOf(node) === label);
        (button!.props.onClick as () => void)();
      }),
    link: () => all("a").map((node) => node.props.href),
  };
}

const SETUP = "QR code of the setup code";
const DOWNLOAD = "QR code for Clawtrate on TestFlight";

it("#5255: under the code a person gets the app, and only one QR code shows at a time", async () => {
  const shown = await open(sheet("code-1"));
  expect(shown.codes()).toEqual([SETUP]);
  expect(shown.words()).toContain("Don't have the app? Get it on TestFlight");
  expect(shown.link()).toEqual([TESTFLIGHT]);
  await shown.press("Show TestFlight code");
  expect(shown.codes()).toEqual([DOWNLOAD]);
  expect(shown.words()).toContain("Scan with your iPhone camera to open TestFlight.");
  // #5714: TestFlight is an app of its own, and comes first.
  expect(shown.words()).toContain(
    "First install TestFlight, Apple's app for early versions. Then Clawtrate.",
  );
  expect(shown.words()).not.toContain("Scan this with Clawtrate on your iPhone");
  // Its code leads there, so the row is the way back alone.
  expect(shown.words()).toContain("Have the app now?");
  expect(shown.words()).not.toContain("Don't have the app?");
  expect(shown.link()).toEqual([]);
  expect(shown.buttons()).not.toContain("Copy code");
  expect(shown.buttons()).not.toContain("Make a new code");
  await shown.press("Show setup code");
  expect(shown.codes()).toEqual([SETUP]);
  expect(newCode).not.toHaveBeenCalled();
});

it("#5255: a code that ran out while TestFlight's showed is made anew on the way back, once", async () => {
  const ends = Date.now() + LIFE;
  const shown = await open(sheet("code-1", {}, ends));
  await shown.press("Show TestFlight code");
  await act(async () => {
    vi.advanceTimersByTime(LIFE);
  });
  // Nobody who is installing the app is told of the code.
  expect(shown.codes()).toEqual([DOWNLOAD]);
  expect(shown.words()).not.toContain("This code has expired.");
  await shown.press("Show setup code");
  expect(newCode).toHaveBeenCalledTimes(1);
  await shown.to(sheet("code-1", { making: true }, ends));
  expect(shown.buttons()).toContain("Making a code…");
  await shown.to(sheet("code-2"));
  expect(shown.codes()).toEqual([SETUP]);
  expect(newCode).toHaveBeenCalledTimes(1);
});

it("#5255: a phone that joins while TestFlight's code shows is said to be connected", async () => {
  const shown = await open(sheet("code-1"));
  await shown.press("Show TestFlight code");
  await shown.to(sheet("code-1", { joined: { deviceId: "device-1", name: "iPhone" } }));
  expect(shown.words()).toContain("iPhone is connected");
  expect(shown.codes()).toEqual([]);
  expect(shown.words()).not.toContain("TestFlight");
});

it.each([
  [
    "Wi-Fi, with Tailscale offered",
    WIFI,
    true,
    "Away from this Wi-Fi it can't reach this Mac. With Tailscale it can.",
  ],
  ["Wi-Fi alone", WIFI, false, "Away from this Wi-Fi it can't reach this Mac."],
  ["Tailscale", { kind: "tailscale", host: "homelab.example.com" } as const, true, null],
])(
  "#5255: a phone that joined over %s is told where it reaches this Mac",
  async (_, leads, tailscale, line) => {
    const joined = { deviceId: "device-1", name: "iPhone" };
    const shown = await open(sheet("code-1", { joined, leads, tailscale }));
    expect(shown.words()).toContain("It can do everything in Clawtrate on this Mac.");
    if (line === null) expect(shown.words()).not.toContain("Away from");
    else expect(shown.words()).toContain(line);
    if (!tailscale) expect(shown.words()).not.toContain("With Tailscale");
  },
);

it("#5255: a phone that joined over Wi-Fi and waits for its mark is told both", async () => {
  const joined = { deviceId: "device-1", name: "iPhone" };
  const shown = await open(sheet("code-1", { joined, marksOn: "homelab" }));
  expect(shown.words()).toContain("tap Mark as yours.");
  expect(shown.words()).toContain("Away from this Wi-Fi it can't reach this Mac.");
  expect(shown.words()).not.toContain("It can do everything");
});
