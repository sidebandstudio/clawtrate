// The first-run page's install, mounted: the step the engine's record names, what it says once an
// install goes on, why one failed or stalled, and Try again, which asks the engine once a press.
// Synthetic rows and answers stand in for the engine; nothing is installed.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONNECTION_CHANGED,
  type AgentInstallEnd,
  type ClawtrateBridge,
  type EngineAgent,
  type HelloStamp,
} from "@clawtrate/core";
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
vi.mock("../src/bridge.tsx", async () => {
  const { initialState } = await import("@clawtrate/core");
  return {
    useBridge: () => bridge,
    shallowEqual: Object.is,
    useClawtrateSelector: (select: (state: typeof initialState) => unknown) => select(initialState),
  };
});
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
async function mount(
  first = row(),
  {
    computer = "Fixture",
    look = () => Promise.resolve(),
    fromNewBot = false,
    more = {},
  }: {
    computer?: string;
    look?: () => Promise<void>;
    fromNewBot?: boolean;
    more?: Partial<Parameters<typeof FirstRun>[0]>;
  } = {},
) {
  const answers: ((end: AgentInstallEnd) => void)[] = [];
  const calls: string[] = [];
  const stamps: (HelloStamp | undefined)[] = [];
  const failures: ((error: Error) => void)[] = [];
  let connection = { gatewayId: "engine-a", target: 1, hello: 1 };
  bridge = {
    getState: () => ({ connection }),
    invoke: ({ type, stamp }: { type: string; stamp?: HelloStamp }) => {
      calls.push(type);
      if (type === "refreshAccounts") return look();
      stamps.push(stamp);
      return new Promise((resolve, reject) => {
        answers.push(resolve as never);
        failures.push(reject);
      });
    },
  } as unknown as ClawtrateBridge;
  function Page({ agent }: { agent: EngineAgent }) {
    const refusal = useState(false);
    return createElement(FirstRun, {
      key: connection.target,
      refusal,
      fromNewBot,
      opened: fromNewBot ? agent.agent : null,
      stamp: connection,
      hello: connection.hello,
      agents: [agent],
      accounts: [],
      computer,
      onClose: () => {},
      onStart: () => {},
      ...more,
    });
  }
  const view = (agent: EngineAgent) => createElement(Page, { agent });
  await act(() => {
    tree = create(view(first));
  });
  const buttons = () => tree!.root.findAllByType("button");
  return {
    calls,
    stamps,
    move: () =>
      act(() => {
        connection = { gatewayId: "engine-b", target: 2, hello: 3 };
        tree!.update(view(first));
      }),
    refuse: () => act(async () => failures[0]!(new Error(CONNECTION_CHANGED))),
    give: (change: Partial<EngineAgent> = {}) => act(() => tree!.update(view(row(change)))),
    answer: (index: number, end: AgentInstallEnd) => act(async () => answers[index]!(end)),
    press: (words: string) =>
      act(() => (buttons().find((each) => text(each) === words)!.props.onClick as () => void)()),
    /** The words of the whole page. */
    words: () => text(tree!.root),
    offers: (words: string) => buttons().some((each) => text(each) === words),
    /** The install step's title and its line. */
    says: () => {
      const [step] = tree!.root.findAllByProps({ className: "fr-step", "data-at": "now" });
      return step!.findAllByType("p").map(text);
    },
  };
}

describe("#8657: Check again on a Windows computer", () => {
  const NPM = "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1";
  const openCode = { agent: "opencode", canInstall: false, installCommand: NPM } as const;
  const AGAIN = "If you just installed it, quit Clawtrate and open it again.";

  it.each([
    ["this PC", AGAIN],
    ["STUDIO-PC", "If you just installed it, quit Clawtrate on STUDIO-PC and open it again."],
    // One whose name isn't known.
    [
      "this computer",
      "If you just installed it, quit Clawtrate on your computer and open it again.",
    ],
  ])(
    "#8657: that finds nothing on %s says which Clawtrate to open again",
    async (computer, said) => {
      const page = await mount(row(openCode), { computer });
      await page.press(W.moreAgents);
      expect(page.words()).not.toContain("If you just installed it");
      await page.press(W.checkAgain);
      expect(page.words()).toContain(said);
      await page.give({ ...openCode, state: "looking" });
      expect(page.words()).not.toContain("If you just installed it");
      // Found, then gone again: only another press says it.
      await page.give({ ...openCode, state: "ready" });
      await page.give(openCode);
      expect(page.words()).not.toContain("If you just installed it");
    },
  );

  it("#8657: that couldn't be answered says nothing of it, and neither does one on a Mac", async () => {
    const page = await mount(row(openCode), {
      computer: "this PC",
      look: () => Promise.reject(new Error("away")),
    });
    await page.press(W.moreAgents);
    await page.press(W.checkAgain);
    expect(page.words()).not.toContain("If you just installed it");
    await act(() => tree!.unmount());
    const curl = { ...openCode, installCommand: "curl -fsSL https://opencode.ai/install | bash" };
    const mac = await mount(row(curl), { computer: "this Mac" });
    await mac.press(W.moreAgents);
    await mac.press(W.checkAgain);
    expect(mac.words()).not.toContain("If you just installed it");
  });

  it("#8657: says so for one that Clawtrate installs there too", async () => {
    const installCommand = "irm https://claude.ai/install.ps1 | iex";
    const claude = row({ agent: "claude", installCommand, installUnfinished: true });
    const page = await mount(claude, { computer: "this PC" });
    await page.press(W.setUp);
    await page.answer(0, { result: "failed", reason: "installer-failed" });
    expect(page.words()).not.toContain(AGAIN);
    await page.press(W.checkAgain);
    expect(page.words()).toContain(AGAIN);
  });
});

describe("#8992: Check again under a copy too old on a Windows computer", () => {
  const STILL =
    "Clawtrate still finds the old copy first. Update it the way you installed it, or remove it.";
  const old: Partial<EngineAgent> = {
    ...{ agent: "claude", state: "ready", programNeeds: "runs", canInstall: false },
    installCommand: "irm https://claude.ai/install.ps1 | iex",
  };

  it.each([
    ["the command", { updateCommand: "winget upgrade Anthropic.ClaudeCode" }],
    ["no command", {}],
  ])("#8992: with %s, that found the same copy says the old one comes first", async (_, more) => {
    let answered = () => {};
    const look = new Promise<void>((resolve) => (answered = resolve));
    const page = await mount(row({ ...old, ...more }), { computer: "this PC", look: () => look });
    expect(page.words()).not.toContain(STILL);
    await page.press(W.checkAgain);
    // As the engine does it: the row says it looks until the look is over.
    await page.give({ ...old, ...more, state: "looking" });
    await act(async () => answered());
    expect(page.words()).not.toContain(STILL);
    await page.give({ ...old, ...more, sameCopy: true });
    expect(page.words()).toContain(STILL);
    // Another copy, too old as well: nothing of it.
    await page.give({ ...old, ...more });
    expect(page.words()).not.toContain(STILL);
    // The same one again, found by a look nobody asked for here.
    await page.give({ ...old, ...more, sameCopy: true });
    expect(page.words()).not.toContain(STILL);
  });

  it("#8992: nobody pressed it, or it couldn't be answered: nothing of an old copy", async () => {
    const page = await mount(row({ ...old, sameCopy: true }), {
      computer: "this PC",
      look: () => Promise.reject(new Error("away")),
    });
    expect(page.words()).not.toContain(STILL);
    await page.press(W.checkAgain);
    expect(page.words()).not.toContain(STILL);
  });
});

const MAKERS = "With OpenAI's own installer. It keeps going if you leave this page.";
const LONG = "This can take a few minutes. It keeps going if you leave this page.";

describe("an install on the first-run page", () => {
  it("#7948: Set up explains a refused press and retries on the computer now shown", async () => {
    const page = await mount();
    await page.press(W.setUp);
    await page.move();
    await page.refuse();
    expect(text(tree!.root)).toContain(CONNECTION_CHANGED);
    await page.press(W.setUp);
    expect(text(tree!.root)).not.toContain(CONNECTION_CHANGED);
    expect(page.stamps).toEqual([
      { gatewayId: "engine-a", target: 1, hello: 1 },
      { gatewayId: "engine-b", target: 2, hello: 3 },
    ]);
    await page.answer(1, { result: "installed" });
  });

  it("#7948: New bot explains a refused install on the selected program’s page", async () => {
    const page = await mount(row(), { fromNewBot: true });
    await page.press("Install");
    await page.move();
    await page.refuse();
    expect(text(tree!.root)).toContain(CONNECTION_CHANGED);
    await page.press("Install");
    expect(text(tree!.root)).not.toContain(CONNECTION_CHANGED);
    expect(page.stamps[1]).toEqual({ gatewayId: "engine-b", target: 2, hello: 3 });
    await page.answer(1, { result: "installed" });
  });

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

  it("#9555: a download that didn't finish says to check that computer's internet connection, and the installer's own errors don't", async () => {
    for (const computer of ["this Mac", "studio"]) {
      const page = await mount(row(), { computer });
      await page.press(W.setUp);
      await page.answer(0, { result: "failed", reason: "download-failed" });
      expect(page.says().slice(0, 2)).toEqual([
        "Codex didn't finish installing.",
        `The download didn't finish. Check the internet connection on ${computer}.`,
      ]);
      for (const [at, reason] of (["installer-failed", "cannot-start"] as const).entries()) {
        await page.press(W.tryAgain);
        await page.answer(at + 1, { result: "failed", reason, during: "download" });
        expect(page.says()[0]).toBe("Codex didn't finish installing.");
        expect(page.says()[1]).not.toContain("internet");
      }
      await act(() => tree!.unmount());
    }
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

describe("#8989: Check again under a program that doesn't start", () => {
  const STILL =
    "Clawtrate still finds the old copy first. Update it the way you installed it, or remove it.";
  const command = "irm https://claude.ai/install.ps1 | iex";
  const broken: Partial<EngineAgent> = {
    ...{ agent: "claude", state: "unchecked", doesntStart: true, canInstall: false },
    installCommand: command,
  };
  const same: Partial<EngineAgent> = { ...broken, sameCopy: true };

  it("#8989: that found the same copy says the old one comes first, and one that found another copy or no answer doesn't", async () => {
    const page = await mount(row(same), { computer: "this PC" });
    // Not before anybody pressed.
    expect(page.words()).not.toContain(STILL);
    await page.press(W.checkAgain);
    expect(page.words()).toContain(STILL);
    await page.give(broken);
    expect(page.words()).toContain("Claude Code is installed, but it doesn't start.");
    expect(page.words()).not.toContain(STILL);
    await act(() => tree!.unmount());
    const away = await mount(row(same), {
      computer: "this PC",
      look: () => Promise.reject(new Error("away")),
    });
    await away.press(W.checkAgain);
    expect(away.words()).not.toContain(STILL);
  });

  it("#8989: a copy that can't be started says so too, in place of opening Clawtrate again", async () => {
    const { doesntStart: _, ...there } = same;
    const refused = { ...there, state: "not-found", launcherRefused: true } as const;
    const page = await mount(row(refused), { computer: "this PC" });
    await page.press(W.checkAgain);
    expect(page.words()).toContain(STILL);
    expect(page.words()).not.toContain("quit Clawtrate");
    // Another copy that can't be started, in its place, isn't the old one.
    const { sameCopy: _same, ...other } = refused;
    await page.give(other);
    expect(page.words()).not.toContain(STILL);
  });

  it("#8989: Sign in under a failed run says it doesn't start, with its command, and Check again checks that run's plan", async () => {
    // As the run's card has it: its own look begins with the press, before the row says one runs.
    const checkAgain = vi.fn(() => void (repair.status = "looking"));
    const repair = {
      account: { id: "claude:claude", provider: "claude", subscription: "claude" } as never,
      ...{ status: "unchecked" as "unchecked" | "looking", answered: true },
      ...{ checkAgain, note: () => {}, current: () => true, canStop: () => true },
    };
    // Found for the first time, as the page opened.
    const page = await mount(row(broken), { computer: "this PC", more: { repair } });
    expect(page.words()).toContain("Claude Code is installed, but it doesn't start.");
    expect(page.words()).toContain(command);
    expect(page.words()).not.toContain(STILL);
    await page.press(W.checkAgain);
    expect(checkAgain).toHaveBeenCalledOnce();
    expect(page.calls).toEqual([]);
    await page.give({ ...broken, state: "looking" });
    repair.status = "unchecked";
    await page.give(same);
    expect(page.words()).toContain(STILL);
    // The next check fails: the row is as the look before left it, and this one found nothing.
    repair.answered = false;
    await page.give(same);
    expect(page.words()).not.toContain(STILL);
    repair.answered = true;
    await page.give(broken);
    expect(page.words()).not.toContain(STILL);
  });

  it("#8989: a check that failed takes away the words to open Clawtrate again, which the one before it brought", async () => {
    const { doesntStart: _, ...there } = broken;
    let away = false;
    const page = await mount(row({ ...there, state: "not-found" }), {
      computer: "this PC",
      look: () => (away ? Promise.reject(new Error("away")) : Promise.resolve()),
    });
    for (away of [true, false, true]) {
      await page.press(W.checkAgain);
      expect(page.words().includes("quit Clawtrate and open it again")).toBe(!away);
    }
  });
});

describe("Set up both on the first-run page", () => {
  /** The page opened with a row for each of these, or its rows as the engine gives them next. */
  const rows = (...agents: EngineAgent[]) =>
    act(() =>
      tree!.update(
        createElement(FirstRun, {
          key: "both",
          agents,
          accounts: [],
          computer: "Fixture",
          onClose: () => {},
          onStart: () => {},
        }),
      ),
    );

  it("#7983: Set up both shows both downloads, then opens the remaining sign-in", async () => {
    const claude = row({ agent: "claude" });
    const page = await mount();
    await rows(claude, row());
    await page.press(W.setUpBoth);
    expect(page.calls).toEqual(["installAgent", "installAgent"]);
    expect(text(tree!.root)).toContain("Checking Codex…");
    expect(page.offers(W.setUp)).toBe(false);
    await rows(
      { ...claude, installing: true },
      row({ installStep: "download", installSize: "187 MB" }),
    );
    expect(text(tree!.root)).toContain("Installing Claude Code…");
    expect(text(tree!.root)).toContain("Downloading Codex (187 MB)…");
    expect(page.offers(W.setUp)).toBe(false);
    await rows({ ...claude, state: "ready" }, row({ state: "not-signed-in" }));
    expect(page.says()[0]).toBe(W.signIn);
    expect(page.calls).toHaveLength(2);
  });

  it("#7983: reopening Welcome shows both running installers without offering Set up again", async () => {
    const page = await mount();
    await rows(
      row({ agent: "claude", installStep: "fetch" }),
      row({ installing: true, installStep: "download" }),
    );
    expect(text(tree!.root)).toContain("Downloading Codex…");
    expect(page.offers(W.setUp)).toBe(false);
    expect(page.offers(W.setUpBoth)).toBe(false);
    expect(page.calls).toEqual([]);
  });
});
