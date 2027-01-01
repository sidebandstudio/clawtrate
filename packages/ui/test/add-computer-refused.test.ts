// Add a computer over SSH when nothing begins: a name too long for any ssh name is said beside the
// field and stays there, and any other refusal says so with Try again, never that setup carries on.
import {
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  initialState,
  type MachineRun,
  MAX_SSH_NAME_CHARS,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import * as clipboard from "../src/clipboard.ts";

type Node = {
  type: unknown;
  props: Record<string, unknown> & {
    onClick(): void;
    onChange(event: { target: { value: string } }): void;
    onKeyDown(event: { key: string; repeat: boolean }): void;
  };
  children: (Node | string)[];
  findAll(match: (node: Node) => boolean): Node[];
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { root: Node; update(element: unknown): void; unmount(): void };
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
const { MACHINE_WORDS: W } = await import("../src/setup/machine-words.ts");
const { WhereBotsLive } = await import("../src/setup/WhereBotsLive.tsx");

let tree: ReturnType<typeof create> | undefined;
beforeEach(() => vi.stubGlobal("document", { activeElement: null, querySelector: () => null }));
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
  vi.unstubAllGlobals();
});

/** Settings' Add a computer, on a host that answers each Add as `answer` says. */
async function opened(answer: (name: string) => Promise<unknown>) {
  const state = {
    ...initialState,
    connection: { ...initialState.connection, engine: true, machine: { kept: null, run: null } },
  } as ClawtrateState;
  const added: string[] = [];
  const invoke = async (command: BridgeCommand) => {
    if (command.type === "machinesFound") return [];
    if (command.type !== "machineAdd") return undefined;
    added.push(command.name);
    return answer(command.name);
  };
  const bridge = {
    ...{ getState: () => state, subscribe: () => () => {}, info: { kind: "desktop" } },
    ...{ invoke, send: invoke },
  } as unknown as ClawtrateBridge;
  const page = (run: MachineRun | null) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(WhereBotsLive, {
        ...{ here: "this Mac", run, adding: true, onClose: () => {} },
      }),
    });
  await act(async () => void (tree = create(page(null))));
  const { root } = tree!;
  const words = (node: Node | string): string =>
    typeof node === "string" ? node : node.children.map(words).join("");
  const button = (name: string) =>
    root.findAll((node) => node.type === "button" && words(node) === name)[0];
  const field = () => root.findAll((node) => node.type === "input")[0];
  return {
    added,
    button,
    field,
    /** All the page says. */
    says: () => words(root),
    type: (value: string) => act(() => field()!.props.onChange({ target: { value } })),
    press: (name: string) => act(async () => button(name)!.props.onClick()),
    enter: () => act(async () => field()!.props.onKeyDown({ key: "Enter", repeat: false })),
    /** The host says how far a setup has come. */
    runs: (run: MachineRun) => act(async () => tree!.update(page(run))),
  };
}
const RUNNING: MachineRun = { name: "homelab", step: "connected", status: "running", results: {} };
const STARTED = async () => ({ state: "started" });

it("#8738: Copy uses the public line and Check again resumes setup once with the same name", async () => {
  const page = await opened(STARTED);
  await page.type("homelab");
  await page.press(W.add);
  await page.runs(RUNNING);
  const identity = {
    line: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",
    file: "studio.pub",
  };
  const reach = { state: "sign-in-failed", why: "keys-only", user: "maria", identity };
  await page.runs({ ...RUNNING, status: "stopped", results: { reach } });
  expect(page.says()).toContain("Public key file: studio.pub");
  expect(page.says()).not.toContain(identity.line);
  expect(page.says()).toContain("in maria's home folder on homelab");
  expect(page.button("Check name and user")).toBeDefined();
  const copy = vi.spyOn(clipboard, "copyText").mockResolvedValue("copied");
  try {
    await page.press("Copy this Mac's key");
    expect(copy.mock.calls.map(([line]) => line)).toEqual([identity.line]);
  } finally {
    copy.mockRestore();
  }
  expect(page.added).toEqual(["homelab"]);
  await page.press("Check again");
  expect(page.added).toEqual(["homelab", "homelab"]);
  await page.runs({ ...RUNNING, step: "installing" });
  expect(page.says()).toContain("Installing Clawtrate on homelab");
  expect(page.button("Copy this Mac's key")).toBeUndefined();
});

it("#7112: a name too long for ssh is said beside the field, stays there whole, and starts nothing", async () => {
  // The bridge would refuse it, as a set-up link pasted there.
  const page = await opened(() => Promise.reject(new Error("That isn't a machine's name.")));
  const link = `clawtrate://pair?host=${"a".repeat(MAX_SSH_NAME_CHARS)}`;
  await page.type(link);
  await page.press(W.add);
  await page.enter();
  expect(page.says()).not.toContain(W.leave);
  expect(page.says()).toContain(W.badName);
  expect(page.field()!.props).toMatchObject({ value: link, "aria-invalid": true });
  expect(page.button(W.add)!.props["aria-disabled"]).toBe(true);
  expect(page.added).toEqual([]);

  // Corrected, it says no more of it. The longest name there can be is a name.
  for (const name of ["b".repeat(MAX_SSH_NAME_CHARS), "homelab"]) {
    await page.type(name);
    expect(page.says()).not.toContain(W.badName);
    expect(page.button(W.add)!.props["aria-disabled"]).toBeUndefined();
  }
});

it.each<[string, () => Promise<unknown>]>([
  ["with an error", () => Promise.reject(new Error("Not available."))],
  ["with an answer", async () => ({ state: "stopped" })],
])(
  "#7112: an Add refused %s before it begins says so, and Try again adds that computer",
  async (_, refused) => {
    let answer = refused;
    const page = await opened(() => answer());
    await page.type("homelab");
    await page.press(W.add);
    expect(page.says()).not.toContain(W.leave);
    expect(page.says()).toContain(W.couldntSetUp("homelab"));

    // Refused again, it says so again.
    await page.press(W.tryAgain);
    expect(page.says()).toContain(W.couldntSetUp("homelab"));

    answer = STARTED;
    await page.press(W.tryAgain);
    expect(page.added).toEqual(["homelab", "homelab", "homelab"]);
    await page.runs(RUNNING);
    expect(page.says()).toContain(W.leave);
    expect(page.says()).not.toContain(W.couldntSetUp("homelab"));
  },
);

it("#7112: an Add that began goes on as before, also when its answer is lost", async () => {
  const lost = Promise.withResolvers<unknown>();
  const page = await opened(() => lost.promise);
  await page.type("homelab");
  await page.press(W.add);
  await page.runs(RUNNING);
  await act(async () => lost.reject(new Error("The window was reloaded.")));
  expect(page.says()).toContain(W.leave);
  expect(page.says()).not.toContain(W.couldntSetUp("homelab"));
  // How it ends is what its own run says.
  await page.runs({ ...RUNNING, status: "stopped", results: { reach: { state: "unreachable" } } });
  expect(page.says()).toContain(W.unreachable("homelab"));
});
