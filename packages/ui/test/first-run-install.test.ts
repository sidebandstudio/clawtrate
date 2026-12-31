// The first-run page's install, mounted: the step the engine's record names, what it says once an
// install goes on, why one failed or stalled, and Try again, which asks the engine once a press.
// Synthetic rows and answers stand in for the engine; nothing is installed.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentInstallEnd, ClawtrateBridge, EngineAgent } from "@clawtrate/core";
import { FIRST_RUN_WORDS as W } from "../src/setup/first-run-words.ts";

type Instance = {
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAllByType(type: string): Instance[];
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ children }: { children: React.ReactNode }) =>
      react.createElement("dialog", null, children),
  };
});
vi.mock("../src/setup/Welcome.tsx", () => ({ Welcome: () => null }));
vi.mock("../src/AgentLogo.tsx", () => ({ AgentLogo: () => null }));
vi.mock("../src/Avatar.tsx", () => ({ Creature: () => null }));
vi.stubGlobal("document", { activeElement: null });
const { FirstRun } = await import("../src/setup/FirstRun.tsx");

const row = (change: Partial<EngineAgent> = {}): EngineAgent => ({
  agent: "codex",
  state: "not-found",
  canInstall: true,
  canSignIn: true,
  installCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
  ...change,
});

const text = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");

let tree: Renderer | undefined;
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
});

/** The page with one agent row; each install is answered when the test says. */
async function mount(first = row(), fromNewBot = false) {
  const answers: ((end: AgentInstallEnd) => void)[] = [];
  const calls: string[] = [];
  bridge = {
    getState: () => ({ connection: { hello: 1 } }),
    invoke: ({ type }: { type: string }) => {
      calls.push(type);
      if (type === "refreshAccounts") return Promise.resolve();
      return new Promise((resolve) => answers.push(resolve as never));
    },
  } as unknown as ClawtrateBridge;
  const view = (agent: EngineAgent) =>
    createElement(FirstRun, {
      agents: [agent],
      accounts: [],
      computer: "Fixture",
      ...(fromNewBot && { fromNewBot, opened: agent.agent }),
      onClose: () => {},
      onStart: () => {},
    });
  await act(() => {
    tree = create(view(first));
  });
  const buttons = () => tree!.root.findAllByType("button");
  return {
    calls,
    give: (change: Partial<EngineAgent> = {}) => act(() => tree!.update(view(row(change)))),
    answer: (index: number, end: AgentInstallEnd) => act(async () => answers[index]!(end)),
    press: (words: string) =>
      act(() => (buttons().find((each) => text(each) === words)!.props.onClick as () => void)()),
    offers: (words: string) => buttons().some((each) => text(each) === words),
    /** The install step's title and its line. */
    says: () => {
      const [step] = tree!.root.findAllByProps({ className: "fr-step", "data-at": "now" });
      return step!.findAllByType("p").map(text);
    },
  };
}

const MAKERS = "With OpenAI's own installer. It keeps going if you leave this page. Show command";
const ON_WINDOWS =
  "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex";
const LONG = "This can take a few minutes. It keeps going if you leave this page. Show command";

describe("an install on the first-run page", () => {
  for (const [agent, name] of [
    ["claude", "Claude Code"],
    ["codex", "Codex"],
  ] as const) {
    it(`#7222: when the check after installing ${name} times out, Check again brings back sign-in`, async () => {
      const page = await mount(row({ agent }));
      await page.press(W.setUp);
      await page.give({ agent, installStep: "check" });
      await page.give({
        agent,
        state: "unchecked",
        checkFailed: "timed-out",
        canInstall: false,
        canSignIn: false,
      });
      await page.answer(0, { result: "installed" });
      expect(text(tree!.root)).toContain(`Couldn't check ${name}.`);
      expect(text(tree!.root)).not.toMatch(/Installed|Sign in inside|Step 2 of 2/);
      expect(page.offers(W.signIn)).toBe(false);
      await page.press(W.checkAgain);
      expect(page.calls).toEqual(["installAgent", "refreshAccounts"]);
      await page.give({ agent, state: "looking" });
      expect(page.offers(W.checkAgain)).toBe(false);
      await page.give({ agent, state: "not-signed-in" });
      expect(page.says()[0]).toBe(W.signIn);
      expect(page.offers(W.signIn)).toBe(true);
      await page.press(W.signIn);
      expect(page.calls).toEqual(["installAgent", "refreshAccounts", "signInAgent"]);
    });
  }

  it("#6602: names each step the engine gives, with the download's size only when it is known", async () => {
    const page = await mount();
    await page.press(W.setUp);
    expect(page.says()).toEqual(["Checking Codex…"]);
    const steps: [Partial<EngineAgent>, string][] = [
      [{ installStep: "fetch" }, "Getting OpenAI's installer…"],
      // Its installer has named no step, or the engine is from before them.
      [{ installing: true }, "Installing Codex…"],
      [{ installing: true, installStep: "download" }, "Downloading Codex…"],
      [
        { installing: true, installStep: "download", installSize: "187 MB" },
        "Downloading Codex (187 MB)…",
      ],
      [{ installing: true, installStep: "place" }, "Putting Codex in place…"],
      [{ installStep: "check" }, "Checking Codex…"],
    ];
    for (const [change, title] of steps) {
      await page.give(change);
      expect(page.says()).toEqual([title, MAKERS]);
    }
    expect(page.calls).toEqual(["installAgent"]);
  });

  it("#6602: says that it can take a few minutes only once the engine says it goes on", async () => {
    const page = await mount();
    await page.press(W.setUp);
    await page.give({ installing: true });
    expect(page.says()).toEqual(["Installing Codex…", MAKERS]);
    await page.give({ installing: true, installSlow: true });
    expect(page.says()).toEqual(["Installing Codex…", LONG]);
    await page.give({ installing: true, installSlow: true, installStep: "download" });
    expect(page.says()).toEqual(["Downloading Codex…", LONG]);
  });

  it("#6602: a page opened again, or on another device, shows the step and offers no second install", async () => {
    for (const installStep of ["fetch", "download", "check"] as const) {
      const page = await mount(row({ installStep, installing: installStep === "download" }));
      expect(page.offers(W.setUp)).toBe(false);
      expect(page.says()[0]).toBe(W.installStep[installStep]("Codex", "OpenAI"));
      expect(page.calls).toEqual([]);
      await act(() => tree!.unmount());
    }
  });

  it("#5731: on Windows, New bot's Install says whose installer it downloads and runs, and from where, before the press", async () => {
    const page = await mount(row({ installCommand: ON_WINDOWS }), true);
    expect(page.says().join(" ")).toContain(
      "Install downloads and runs OpenAI's own installer from https://chatgpt.com/codex/install.ps1. It adds Codex's folder to your PATH, so codex works in a terminal.",
    );
    expect(page.calls).toEqual([]);
    await page.press("Install");
    expect(page.calls).toEqual(["installAgent"]);
    // Elsewhere nothing is added.
    await act(() => tree!.unmount());
    const mac = await mount(row({ installCommand: "curl install.sh | sh" }), true);
    expect(mac.says().join(" ")).not.toContain("downloads and runs");
  });

  it("#5731: on Windows, an install that goes on says that quitting stops it, and one that stopped part-way what may be left", async () => {
    const page = await mount(row({ installCommand: ON_WINDOWS }));
    await page.press(W.setUp);
    const give = (change: Partial<EngineAgent>) =>
      page.give({ installCommand: ON_WINDOWS, ...change });
    await give({ installing: true });
    const stops = "if you leave this page, but stops if you quit Clawtrate on Fixture.";
    expect(page.says()[1]).toContain(stops);
    await give({ installing: true, installSlow: true });
    expect(page.says()[1]).toContain(`This can take a few minutes. It keeps going ${stops}`);
    await give({});
    const left = " Files it had downloaded may still be on Fixture.";
    for (const [index, [reason, says]] of (
      [
        ["installer-failed", `Its installer stopped with an error.${left}`],
        ["too-long", `It took too long, so Clawtrate stopped it.${left}`],
        ["cannot-start", "The installer couldn't be started."],
      ] as const
    ).entries()) {
      await page.answer(index, { result: "failed", reason });
      expect(page.says()[1]).toBe(says);
      await page.press(W.tryAgain);
    }
  });

  it("#6602: a failed install says where it stopped, and Try again asks once", async () => {
    const page = await mount();
    await page.press(W.setUp);
    await page.give({ installing: true, installStep: "download" });
    await page.give();
    await page.answer(0, { result: "failed", reason: "installer-failed", during: "download" });
    expect(page.says().slice(0, 2)).toEqual([
      "Codex didn't finish installing.",
      "Its installer stopped with an error while downloading.",
    ]);
    await page.press(W.tryAgain);
    expect(page.offers(W.tryAgain)).toBe(false);
    expect(page.calls).toEqual(["installAgent", "installAgent"]);
    // The next one named no step: nothing is left of the one before.
    await page.answer(1, { result: "failed", reason: "installer-failed" });
    expect(page.says()[1]).toBe("Its installer stopped with an error.");
    await page.press(W.tryAgain);
    await page.answer(2, { result: "failed", reason: "installer-failed", during: "place" });
    expect(page.says()[1]).toBe("Its installer stopped with an error while putting it in place.");
  });

  it("#6602: a stalled install says what it waits on, with Try again, and goes on by itself once it is there", async () => {
    const page = await mount();
    await page.press(W.setUp);
    await page.answer(0, { result: "failed", reason: "timed-out", during: "download" });
    expect(page.says()).toEqual([
      "Installing is taking longer than usual.",
      "The download hasn't finished yet. It may finish by itself.",
    ]);
    expect(page.offers(W.checkAgain)).toBe(false);
    await page.press(W.tryAgain);
    // The first one still runs: the engine starts no other.
    await page.answer(1, { result: "failed", reason: "busy" });
    expect(page.says().slice(0, 2)).toEqual([
      "Codex is being installed already.",
      "Try again in a few minutes.",
    ]);
    expect(page.calls).toEqual(["installAgent", "installAgent"]);
    await page.give({ state: "not-signed-in" });
    expect(page.offers(W.tryAgain)).toBe(false);
    expect(page.offers(W.signIn)).toBe(true);
  });

  it("#6602: a stalled install that then ends without its program no longer says that it runs", async () => {
    const page = await mount();
    await page.press(W.setUp);
    await page.answer(0, { result: "failed", reason: "timed-out", during: "download" });
    expect(page.says()[0]).toBe("Installing is taking longer than usual.");
    await page.give({ installUnfinished: true });
    expect(page.says().slice(0, 2)).toEqual([
      "Codex didn't finish installing.",
      "Its last install was cut off.",
    ]);
    await page.press(W.tryAgain);
    expect(page.calls).toEqual(["installAgent", "installAgent"]);
  });

  it("#6602: a stalled install says the step it is at only when its installer named one", () => {
    expect(W.slowLine("place")).toBe("It's still being put in place. It may finish by itself.");
    expect(W.slowLine()).toBe("Its installer is still running. It may finish by itself.");
  });
});
