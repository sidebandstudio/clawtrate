// The first-run page's sign-in, mounted: how it ended is the engine's record, told apart from an
// earlier sign-in's by the mark its start gave (`id`, the row's `lastSignInId`), whatever order the
// page gets the row's states and the start's answer in. Synthetic rows and answers stand in for the
// engine; they claim nothing about how often an agent does this. On another computer (paired) the
// code goes and the failure and Try again show; here (local) the wait ends and Sign in is offered.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement, StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentSignInStart,
  ClawtrateBridge,
  EngineAgent,
  GatewayAccount,
} from "@clawtrate/core";
import { FIRST_RUN_WORDS as W } from "../src/setup/first-run-words.ts";

type Instance = {
  props: Record<string, unknown>;
  children: unknown[];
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
vi.mock("../src/copied.tsx", async () => {
  const react = await import("react");
  return {
    useCopied: () => ({
      copied: false,
      copy: async (text: string) => void copied.push(text),
      said: { words: copyFails && copied.length > 0 ? "Couldn't copy." : "" },
    }),
    CopyFace: ({ children }: { children: unknown }) => children,
    CopySaid: ({ said }: { said: { words: string } }) =>
      react.createElement("copy-said", null, said.words),
  };
});
vi.mock("../src/CommandText.tsx", async () => {
  const react = await import("react");
  return { CommandText: () => react.createElement("span") };
});
/** What a Copy took. */
let copied: string[] = [];
/** Whether the computer refuses each copy. */
let copyFails = false;
/** Pages the sign-in opened. */
let opened: string[] = [];
vi.stubGlobal("window", { open: (url: string) => void opened.push(url) });
vi.stubGlobal("document", { activeElement: null });
const { FirstRun, SubscriptionSignIn } = await import("../src/setup/FirstRun.tsx");

const row = (change: Partial<EngineAgent> = {}): EngineAgent => ({
  agent: "codex",
  state: "not-signed-in",
  canInstall: false,
  canSignIn: true,
  installCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
  lastSignInId: null,
  ...change,
});

/** Codex's own, on its Plus plan, and a named one, Work, as the app lists them. */
const ACCOUNTS = [
  { id: "codex:codex", provider: "codex", label: "Default", plan: "plus", subscription: "codex" },
  { id: "codex:w", provider: "codex", label: "Work", subscription: "w" },
] as unknown as GatewayAccount[];

/**
 * The page, one Codex row, on another computer (`away`) or here. Each start is answered when the
 * test says; each stop is counted; the bridge's state is the row last given to the page, or the
 * one the host has before the page does. With `named`, that subscription's own card in place of it.
 */
function mount(
  away: boolean,
  first: EngineAgent,
  strict = false,
  named?: GatewayAccount,
  signInAttempts = true,
) {
  let latest = first;
  let hello = 1;
  /** The computer the page is on. Another remounts it, as the app's own key does. */
  let place = { gatewayId: "one", target: 1 };
  let connected = true;
  /** The named subscription as the app has it now. */
  let own = named;
  /** As the connection says it: the engine's id is not known while it is away. */
  const stamp = () => ({ ...place, gatewayId: connected ? place.gatewayId : null });
  const answers: ((answer: AgentSignInStart) => void)[] = [];
  const refusals: ((refused: Error) => void)[] = [];
  const calls: string[] = [];
  const codes: Record<string, unknown>[] = [];
  const stopped: Record<string, unknown>[] = [];
  let codeTaken = true;
  /** Stops held until the test lets each go, while `holding`. */
  let holding = false;
  const stops: (() => void)[] = [];
  const unsent: (() => void)[] = [];
  bridge = {
    getState: () => ({
      engineAgents: [latest],
      accounts: { accounts: ACCOUNTS.map((each) => (own?.id === each.id ? own : each)) },
      connection: { clientId: "viewer", signInAttempts, ...stamp() },
    }),
    invoke: (command: { type: string }) => {
      calls.push(command.type);
      if (command.type === "signInAgent")
        return new Promise<AgentSignInStart>((resolve, reject) => {
          answers.push(resolve);
          refusals.push(reject);
        });
      if (command.type === "sendAgentSignInCode") {
        codes.push(command);
        return codeTaken ? Promise.resolve(undefined) : Promise.reject(new Error("No code waited"));
      }
      if (command.type === "stopAgentSignIn") stopped.push(command);
      if (command.type === "stopAgentSignIn" && holding)
        return new Promise<undefined>((resolve, reject) => {
          stops.push(() => resolve(undefined));
          unsent.push(() => reject(new Error("Not connected")));
        });
      return Promise.resolve(undefined);
    },
  } as unknown as ClawtrateBridge;
  const view = () => {
    if (own !== undefined)
      return createElement(SubscriptionSignIn, {
        key: place.target,
        row: latest,
        account: own,
        computer: "Fixture",
        away,
        hello,
      });
    const page = createElement(FirstRun, {
      key: place.target,
      stamp: stamp(),
      agents: [latest],
      accounts: [],
      computer: "Fixture",
      away,
      hello,
      onClose: () => {},
      onStart: () => {},
    } as never);
    return strict ? createElement(StrictMode, null, page) : page;
  };
  let tree: Renderer | undefined;
  const page = {
    calls,
    codes,
    stopped,
    /** From now, a code finds nothing that waits for it. */
    refuseCodes() {
      codeTaken = false;
    },
    /** The host says itself whether the system opened a page. */
    opensBy(openPage: (url: string) => Promise<boolean>) {
      bridge.openPage = openPage;
    },
    /** Types `code` where it is asked for, and submits `times` times at once. */
    async paste(code: string, times = 1) {
      await act(() => {
        const [field] = tree!.root.findAllByType("input");
        (field!.props.onChange as (event: unknown) => void)({ target: { value: code } });
      });
      const [form] = tree!.root.findAllByType("form");
      const submit = form!.props.onSubmit as (event: unknown) => void;
      await act(async () => {
        for (let n = 0; n < times; n += 1) submit({ preventDefault() {} });
      });
    },
    /** Whether a code is asked for. */
    asksCode: () => tree!.root.findAllByType("form").length > 0,
    /** The person opens or closes Other ways. */
    async otherWays(open: boolean) {
      const [ways] = tree!.root.findAllByType("details");
      await act(() =>
        (ways!.props.onToggle as (event: unknown) => void)({ currentTarget: { open } }),
      );
    },
    /** What is said as an alert. */
    alerts: () => tree!.root.findAllByProps({ role: "alert" }).map(spoken),
    /** What the page's Copy link says of its last press. */
    copyLinkSays: () =>
      tree!.root
        .findAllByProps({ className: "fr-page-again" })
        .flatMap((again) => again.findAllByType("copy-said").map(spoken)),
    /** Every button of the open step, by its words. */
    every: () =>
      tree!.root
        .findAllByType("button")
        .map(spoken)
        .filter((each) => each !== W.start && each !== W.skip),
    async open() {
      await act(() => {
        tree = create(view());
      });
    },
    /** A row the page is given now. */
    async give(next: EngineAgent) {
      latest = next;
      await act(() => tree!.update(view()));
    },
    /** The named subscription's own sign-in, as the page is given it now. */
    async giveOwn(change: Partial<GatewayAccount>, gone: ("ownSigningIn" | "ownLookedAt")[] = []) {
      own = { ...own!, ...change };
      for (const field of gone) delete own[field];
      await act(() => tree!.update(view()));
    },
    /** A row the host has, before the page is given it (snapshots coalesced). */
    hold(next: EngineAgent) {
      latest = next;
    },
    /** From now, each stop is held until `releaseStop`. */
    holdStops() {
      holding = true;
    },
    async releaseStop(index: number) {
      await act(async () => stops[index]!());
    },
    /** The stop `index` gets no answer: the connection went, or the engine refused it. */
    async loseStop(index: number) {
      await act(async () => unsent[index]!());
    },
    /** The connection goes, or is back. */
    async connection(there: boolean) {
      connected = there;
      await act(() => tree!.update(view()));
    },
    /** The page is on another computer now, whose row is `next`. Each change is a new target. */
    async goTo(computer: string, next: EngineAgent) {
      place = { gatewayId: computer, target: place.target + 1 };
      latest = next;
      await act(() => tree!.update(view()));
    },
    /** What the open step says of itself, as a screen reader hears it. */
    status() {
      const [said] = tree!.root.findAllByProps({ role: "status" });
      return said?.children.filter((each) => typeof each === "string").join("");
    },
    has(words: string) {
      return tree!.root.findAllByType("button").some((each) => each.children.includes(words));
    },
    /** The code shown, if any. */
    codeShown() {
      // The code as the step gives it to be drawn (`CommandText` stands in empty here).
      const [code] = (
        tree!.root as unknown as {
          findAll(test: (node: Instance) => boolean): Instance[];
        }
      ).findAll((node) => typeof node.props.command === "string");
      return code === undefined ? null : String(code.props.command);
    },
    pasteField() {
      return tree!.root
        .findAllByType("input")
        .find((each) => each.props["aria-label"] === W.pasteCode)?.props;
    },
    async reconnect() {
      hello += 1;
      await act(() => tree!.update(view()));
    },
    async answer(index: number, answer: AgentSignInStart) {
      await act(async () => answers[index]!(answer));
    },
    /** The engine refuses the start `index`, in its words. */
    async refuse(index: number, words: string) {
      await act(async () => refusals[index]!(new Error(words)));
    },
    async press(words: string) {
      const button = tree!.root.findAllByType("button").find((each) => spoken(each) === words);
      expect(button, words).toBeDefined();
      const click = button!.props.onClick as () => void;
      // A Cancel here also waits for its stop's answer, where that is there at once.
      if (!away && words === W.cancel) await act(async () => click());
      else await act(click);
    },
    /** Whether the button `words` is drawn disabled. */
    disabled(words: string) {
      const button = tree!.root
        .findAllByType("button")
        .find((each) => each.children.includes(words));
      return button?.props.disabled === true;
    },
    seen() {
      const buttons = tree!.root.findAllByType("button").map((each) => each.children.join(""));
      const texts = tree!.root
        .findAllByProps({ className: "fr-title" })
        .map((each) => each.children.join(""));
      return {
        code: tree!.root.findAllByType("code").length > 0,
        waiting: tree!.root.findAllByProps({ role: "status" }).length > 0,
        failed: texts.includes(W.signInDidnt),
        retry: buttons.includes(away ? W.tryAgain : W.signIn),
      };
    },
    /** Every line of the page. */
    texts() {
      return tree!.root
        .findAllByType("p")
        .map((each) => each.children.filter((part) => typeof part === "string").join(""));
    },
    /** The page's buttons, in order, but the row's own and those of the page's foot. */
    buttons() {
      const words = [W.cancel, W.copy, W.signIn, W.tryAgain, W.checkAgain] as string[];
      return tree!.root
        .findAllByType("button")
        .map((each) => words.find((word) => spoken(each).includes(word)))
        .filter((each) => each !== undefined);
    },
    /** Those that lead. */
    leads() {
      return tree!.root
        .findAllByType("button")
        .filter((each) => each.props["data-variant"] === "primary" && !each.props.disabled)
        .map(spoken);
    },
    /** The failed step's line, under its title. */
    failedLine() {
      const [step] = (
        tree!.root as unknown as { findAll(test: (node: Instance) => boolean): Instance[] }
      ).findAll((node) => node.props.title === W.signInDidnt);
      return step?.props.line;
    },
    async leave() {
      await act(() => tree!.unmount());
      tree = undefined;
    },
  };
  return page;
}
/** All the words in it. */
const spoken = (node: Instance | string): string =>
  typeof node === "string"
    ? node
    : node.children.map((child) => spoken(child as Instance | string)).join("");
const pages: { leave(): Promise<void> }[] = [];
afterEach(async () => {
  for (const page of pages.splice(0)) await page.leave().catch(() => {});
  opened = [];
  copied = [];
  copyFails = false;
});

/** A start's answer: on another computer, a device code; here, started. */
const started = (away: boolean, id?: string, code = "SYNTHETIC-CODE"): AgentSignInStart =>
  away
    ? {
        result: "started",
        ...(id === undefined ? {} : { id }),
        way: "device",
        url: "https://example.invalid/device",
        code,
        expiresAt: Date.now() + 120_000,
      }
    : { result: "started", ...(id === undefined ? {} : { id }) };

/** Claude's answer from another computer: its page, opened here, where its code is pasted back. */
const pasted = (id: string): AgentSignInStart => ({
  result: "started",
  id,
  way: "paste",
  url: "https://example.invalid/paste",
  expiresAt: Date.now() + 120_000,
});
const count = (calls: string[], kind: string) => calls.filter((call) => call === kind).length;

const FAILED = { away: "failed", here: "not-finished" } as const;

it("#8412: Welcome reopens a local sign-in at its waiting step with Cancel", async () => {
  const page = mount(false, row({ signingIn: true, signingInId: "mine" }));
  pages.push(page);
  await page.open();
  expect(page.status()).toBe(W.waitingFor("Codex"));
  expect(page.has(W.signIn)).toBe(false);
  await page.press(W.cancel);
  expect(page.calls).toEqual(["stopAgentSignIn"]);
});

it("#8025: cancelling a named plan’s device code or paste step lets you sign in again in place", async () => {
  for (const agent of ["codex", "claude"] as const) {
    const page = mount(true, row({ agent }), false, {
      ...ACCOUNTS[1]!,
      id: agent + ":w",
      provider: agent,
      ownSignIn: "not-signed-in",
    });
    pages.push(page);
    await page.open();
    const begin = agent === "codex" ? W.signIn : W.openSignInPage;
    await page.press(begin);
    await page.answer(0, agent === "codex" ? started(true, "one") : pasted("one"));
    if (agent === "claude") {
      await act(() =>
        (page.pasteField()!.onChange as (event: unknown) => void)({
          target: { value: "old-code" },
        }),
      );
      expect(page.pasteField()?.value).toBe("old-code");
    } else expect(page.codeShown()).toBe("SYNTHETIC-CODE");
    page.holdStops();
    await page.press(W.cancel);
    expect(page.codeShown()).toBeNull();
    expect(page.pasteField()).toBeUndefined();
    expect(page.disabled(begin)).toBe(true);
    await page.releaseStop(0);
    await page.reconnect();
    expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn"]);
    expect(page.disabled(begin)).toBe(false);
    await page.press(begin);
    await page.answer(1, agent === "codex" ? started(true, "two", "NEW-CODE") : pasted("two"));
    if (agent === "claude") expect(page.pasteField()?.value).toBe("");
    else expect(page.codeShown()).toBe("NEW-CODE");
    expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn", "signInAgent"]);
  }
});

it("#5929: Cancel stays cancelled when a look remounts the step, until the next press", async () => {
  const copilot = row({ agent: "copilot", canSignIn: false, signsInBy: "page" });
  const page = mount(true, copilot, true);
  pages.push(page);
  await page.open();
  await page.press(W.signIn);
  await page.answer(0, started(true, "first"));
  await page.press(W.cancel);
  await page.reconnect();
  await page.give({ ...copilot, state: "looking" });
  await page.give(copilot);
  expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn"]);
  await page.press(W.signIn);
  await page.answer(1, started(true, "second"));
  expect(page.codeShown()).toBe("SYNTHETIC-CODE");
});

it("#5929: an older engine gets no automatic replacement on reconnect", async () => {
  const page = mount(
    true,
    row({ agent: "copilot", canSignIn: false, signsInBy: "page" }),
    false,
    undefined,
    false,
  );
  pages.push(page);
  await page.open();
  await page.press(W.signIn);
  await page.answer(0, started(true, "first"));
  await page.reconnect();
  expect(page.codeShown()).toBeNull();
  expect(page.calls).toEqual(["signInAgent"]);
  await page.press(W.signIn);
  expect(page.calls).toEqual(["signInAgent", "signInAgent"]);
});

// How the page gets the row's states against the start's answer.
const ORDERS = {
  /** Running, then the end, each given after the answer: as today. */
  observed: "observed",
  /** Only the end reaches the page: running was coalesced with it. */
  coalesced: "coalesced",
  /** Running and the end both come before the answer, in order. */
  bothBefore: "bothBefore",
  /** Running before the answer, the end after it. */
  runningBefore: "runningBefore",
  /** Running and the end both before the answer, the end held by the host, unseen by the page. */
  endHeld: "endHeld",
} as const;

for (const away of [true, false]) {
  const way = away ? "on another computer" : "here";
  const end = away ? FAILED.away : FAILED.here;
  describe(`a failed sign-in ${way}`, () => {
    for (const order of Object.values(ORDERS)) {
      for (const before of [null, end] as const) {
        it(`ends shown as this attempt's (${order}, earlier end ${before ?? "none"})`, async () => {
          const prior = row({
            lastSignIn: before,
            lastSignInId: before === null ? null : "attempt-1",
          });
          const page = mount(away, prior);
          pages.push(page);
          await page.open();
          await page.press(W.signIn);
          const running = row({ ...prior, signingIn: true });
          const ended = row({ lastSignIn: end, lastSignInId: "attempt-2" });
          if (order === "bothBefore") {
            await page.give(running);
            await page.give(ended);
          } else if (order === "runningBefore") await page.give(running);
          else if (order === "endHeld") page.hold(ended);
          await page.answer(0, started(away, "attempt-2"));
          if (order === "observed") {
            await page.give(running);
            await page.give(ended);
          } else if (order === "coalesced" || order === "runningBefore" || order === "endHeld")
            await page.give(ended);
          expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
          expect(page.calls.filter((call) => call === "signInAgent")).toHaveLength(1);
        });
      }
    }

    it("an earlier failure is not this attempt's: a new sign-in that finishes shows no failure", async () => {
      const prior = row({ lastSignIn: end, lastSignInId: "attempt-1" });
      const page = mount(away, prior);
      pages.push(page);
      await page.open();
      await page.press(W.signIn);
      await page.answer(0, started(away, "attempt-2"));
      // Still the earlier failure in the row: this one runs on.
      expect(page.seen().failed).toBe(false);
      expect(page.seen().waiting).toBe(true);
      // Finished: the engine looks again and finds it signed in.
      await page.give(row({ lastSignIn: "finished", lastSignInId: "attempt-2", state: "ready" }));
      expect(page.seen().code).toBe(false);
      expect(page.seen().failed).toBe(false);
    });

    it("#4127: a sign-in refused while another of the agent's is open says whose, in the engine's words", async () => {
      const page = mount(away, row());
      pages.push(page);
      await page.open();
      await page.press(W.signIn);
      const line = "Codex is already signing in for Work. Finish that first.";
      await page.answer(0, { result: "failed", reason: "signing-in", line });
      expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
      expect(page.failedLine()).toBe(line);
      // Only while it is why: the next one's failure, with no words of the engine's, is its own.
      await page.press(away ? W.tryAgain : W.signIn);
      await page.answer(1, { result: "failed", reason: "could-not-start" });
      expect(page.failedLine()).toBe(W.signInDidntOpens("ChatGPT account"));
    });

    it("#4119: a sign-in refused while another of the agent's is open names that one as Settings does", async () => {
      const page = mount(away, row());
      pages.push(page);
      await page.open();
      await page.press(W.signIn);
      const line = "Codex is already signing in. Finish that first.";
      await page.answer(0, { result: "failed", reason: "signing-in", line, subscription: "codex" });
      expect(page.failedLine()).toBe("Codex is already signing in. Finish that first.");
      // One the app doesn't list: the engine's own words.
      await page.press(away ? W.tryAgain : W.signIn);
      await page.answer(1, { result: "failed", reason: "signing-in", line, subscription: "gone" });
      expect(page.failedLine()).toBe(line);
    });

    it("#4119: a named subscription's failed sign-in never points inside the program, which signs in the agent's own", async () => {
      const work = { ...ACCOUNTS[1]!, ownSignIn: "not-signed-in" } as GatewayAccount;
      const page = mount(away, row(), false, work);
      pages.push(page);
      await page.open();
      await page.press(W.signIn);
      await page.answer(0, { result: "failed", reason: "could-not-start" });
      expect(page.failedLine()).toBe(
        "Try again. If you did finish in the browser, press Check again.",
      );
      // The engine's own sentence for it still comes first.
      await page.press(W.tryAgain);
      const line = "Codex is already signing in for Side. Finish that first.";
      await page.answer(1, { result: "failed", reason: "signing-in", line });
      expect(page.failedLine()).toBe(line);
    });

    it("#4119: a start the engine refused says the refusal's words", async () => {
      const page = mount(away, row());
      pages.push(page);
      await page.open();
      await page.press(W.signIn);
      const words = "Work's folder has moved or changed.";
      await page.refuse(0, words);
      expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
      expect(page.failedLine()).toBe(words);
    });

    it("two failures alike, the second's running coalesced: the second is shown as its own", async () => {
      const page = mount(away, row());
      pages.push(page);
      await page.open();
      await page.press(W.signIn);
      await page.answer(0, started(away, "attempt-1"));
      await page.give(row({ lastSignIn: end, lastSignInId: "attempt-1" }));
      expect(page.seen().failed).toBe(true);
      await page.press(away ? W.tryAgain : W.signIn);
      await page.answer(1, started(away, "attempt-2"));
      expect(page.seen().failed).toBe(false);
      // The same end, again: only its mark differs.
      await page.give(row({ lastSignIn: end, lastSignInId: "attempt-2" }));
      expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
      expect(page.calls.filter((call) => call === "signInAgent")).toHaveLength(2);
    });
  });
}

describe("a sign-in by a code that is cancelled", () => {
  const kiro: Partial<EngineAgent> = {
    agent: "kiro",
    canSignIn: false,
    signsInBy: "code",
    signInAccounts: ["google", "github", "builder-id"],
  };
  const copilot: Partial<EngineAgent> = { agent: "copilot", canSignIn: false, signsInBy: "page" };
  for (const [name, change, again] of [
    ["Kiro", kiro, "GitHub"],
    ["GitHub Copilot", copilot, W.signIn],
  ] as const)
    it(`#5467: ${name}'s goes back to its start once it is stopped; the next has its own code, whatever comes of the first`, async () => {
      const page = mount(true, row(change));
      pages.push(page);
      page.holdStops();
      await page.open();
      await page.press(W.signIn);
      if (name === "Kiro") await page.press("Google");
      await page.answer(0, started(true, "attempt-1", "FIRST-CODE"));
      await page.give(row({ ...change, signingIn: true }));
      expect(page.codeShown()).toBe("FIRST-CODE");

      await page.press(W.cancel);
      expect(page.seen()).toMatchObject({ code: false, waiting: false, failed: false });
      expect(count(page.calls, "stopAgentSignIn")).toBe(1);
      // No other starts before the first is stopped.
      expect(page.disabled(again)).toBe(true);
      await page.releaseStop(0);
      expect(page.disabled(again)).toBe(false);

      await page.press(again);
      await page.answer(1, started(true, "attempt-2", "SECOND-CODE"));
      expect(page.codeShown()).toBe("SECOND-CODE");
      for (const lastSignIn of ["not-finished", "finished"] as const)
        await page.give(row({ ...change, signingIn: true, lastSignIn, lastSignInId: "attempt-1" }));
      expect(page.codeShown()).toBe("SECOND-CODE");
      expect(page.seen().failed).toBe(false);
      expect(count(page.calls, "signInAgent")).toBe(2);
      expect(count(page.calls, "stopAgentSignIn")).toBe(1);
    });
});

describe("a sign-in on another computer, around its answer", () => {
  it("finishes with nothing seen running: the code goes, no failure", async () => {
    const page = mount(true, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(true, "attempt-1"));
    expect(page.seen().code).toBe(true);
    await page.give(row({ lastSignIn: "finished", lastSignInId: "attempt-1", state: "ready" }));
    expect(page.seen().code).toBe(false);
    expect(page.seen().failed).toBe(false);
  });

  it("ended before its answer came: its page is never opened and its code never shown", async () => {
    const page = mount(true, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    page.hold(row({ lastSignIn: "failed", lastSignInId: "attempt-1" }));
    await page.answer(0, started(true, "attempt-1"));
    expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
    expect(opened).toEqual([]);
  });

  it("a reconnect mid-way: the earlier start's late answer and its end are not the new attempt's", async () => {
    const page = mount(true, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(true, "attempt-1"));
    await page.reconnect();
    // The new start is asked once the stop is done; its answer, then the first's end.
    await act(async () => {});
    expect(page.calls.filter((call) => call === "signInAgent")).toHaveLength(2);
    await page.answer(1, started(true, "attempt-2"));
    const stops = page.calls.filter((call) => call === "stopAgentSignIn").length;
    await page.give(row({ lastSignIn: "not-finished", lastSignInId: "attempt-1" }));
    expect(page.seen()).toEqual({ code: true, waiting: true, failed: false, retry: false });
    expect(page.calls.filter((call) => call === "stopAgentSignIn")).toHaveLength(stops);
  });

  it("leaving mid-way stops the sign-in once", async () => {
    const page = mount(true, row());
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(true, "attempt-1"));
    await page.leave();
    await act(async () => {});
    expect(page.calls.filter((call) => call === "stopAgentSignIn")).toHaveLength(1);
  });
});

describe("a sign-in here whose Cancel the engine doesn't confirm", () => {
  /** Codex's sign-in, cancelled with the stop held; started and shown running where `running`. */
  const cancelled = async (running: boolean) => {
    const page = mount(false, row({ lookedAt: 1 }));
    pages.push(page);
    page.holdStops();
    await page.open();
    await page.press(W.signIn);
    if (running) {
      await page.answer(0, started(false, "mine"));
      await page.give(row({ lookedAt: 1, signingIn: true }));
    }
    await page.press(W.cancel);
    expect(page.status()).toBe(W.stoppingSignIn);
    expect(page.disabled(W.cancel)).toBe(true);
    expect(page.has(W.signIn)).toBe(false);
    return page;
  };
  const ended = row({ lookedAt: 1, lastSignIn: "not-finished", lastSignInId: "mine" });

  it("#6516: a stop with no answer is said, and no new start is offered until that sign-in's own end", async () => {
    const page = await cancelled(true);
    await page.loseStop(0);
    expect(page.status()).toBe("Sign-in may still be running.");
    expect(page.has(W.checkAgain)).toBe(true);
    expect(page.disabled(W.cancel)).toBe(false);
    expect(page.has(W.signIn)).toBe(false);
    // An earlier sign-in's end is not this one's.
    await page.give(row({ lookedAt: 1, lastSignIn: "not-finished", lastSignInId: "earlier" }));
    expect(page.has(W.signIn)).toBe(false);
    await page.give(ended);
    expect(page.status()).toBeUndefined();
    expect(page.seen()).toMatchObject({ failed: true, retry: true });
    expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn"]);
  });

  it("#6516: cancelled before the engine shows it running, Sign in never comes back meanwhile", async () => {
    const page = await cancelled(false);
    await page.loseStop(0);
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.answer(0, started(false, "mine"));
    expect(page.has(W.signIn)).toBe(false);
    await page.give(row({ lookedAt: 1, signingIn: true }));
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.give(ended);
    expect(page.has(W.signIn)).toBe(true);
    expect(count(page.calls, "signInAgent")).toBe(1);
  });

  it("#6516: cancelled, a start answered as already running offers no other until that one ends", async () => {
    const page = await cancelled(false);
    await page.loseStop(0);
    await page.answer(0, { result: "already", id: "mine" });
    expect(page.status()).toBe(W.stopUnconfirmed);
    expect(page.has(W.signIn)).toBe(false);
    await page.give(ended);
    expect(page.has(W.signIn)).toBe(true);
    expect(count(page.calls, "signInAgent")).toBe(1);
  });

  it("#6516: a stop the engine answers is confirmed, and Sign in starts only on a press", async () => {
    const page = await cancelled(false);
    await page.releaseStop(0);
    expect(page.status()).toBeUndefined();
    expect(page.has(W.signIn)).toBe(true);
    expect(count(page.calls, "signInAgent")).toBe(1);
    await page.press(W.signIn);
    // The cancelled start's late answer is nothing to the new one.
    await page.answer(0, { result: "failed", reason: "could-not-start" });
    expect(page.seen()).toMatchObject({ waiting: true, failed: false });
    expect(count(page.calls, "signInAgent")).toBe(2);
  });

  it("#6516: Cancel again asks once more, and its answer confirms the stop", async () => {
    const page = await cancelled(false);
    await page.loseStop(0);
    await page.press(W.cancel);
    expect(page.status()).toBe(W.stoppingSignIn);
    await page.press(W.cancel);
    expect(count(page.calls, "stopAgentSignIn")).toBe(2);
    await page.releaseStop(1);
    expect(page.has(W.signIn)).toBe(true);
    expect(count(page.calls, "signInAgent")).toBe(1);
  });

  it("#6516: Check again believes only a look that ended after the press with no sign-in running", async () => {
    const page = await cancelled(true);
    await page.loseStop(0);
    // A look of its own accord proves nothing: it can have begun before the sign-in.
    await page.give(row({ lookedAt: 2 }));
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.press(W.checkAgain);
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.give(row({ lookedAt: 3, signingIn: true }));
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.give(row({ lookedAt: 4 }));
    expect(page.status()).toBeUndefined();
    expect(page.has(W.signIn)).toBe(true);
    expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn", "refreshAccounts"]);
  });

  it("#6858: in setup too, a look that went isn't one that ended", async () => {
    const page = await cancelled(true);
    await page.loseStop(0);
    await page.press(W.checkAgain);
    await page.give(row({ state: "unchecked", lookedAt: null }));
    await page.give(row({ lookedAt: null }));
    expect(page.status()).toBe(W.stopUnconfirmed);
    expect(page.has(W.signIn)).toBe(false);
    await page.give(row({ lookedAt: 5 }));
    expect(page.has(W.signIn)).toBe(true);
    expect(count(page.calls, "signInAgent")).toBe(1);
  });

  it("#6516: a sign-in that finishes after Cancel is Ready, with nothing said of the stop", async () => {
    const page = await cancelled(true);
    await page.loseStop(0);
    await page.give(row({ state: "ready", lastSignIn: "finished", lastSignInId: "mine" }));
    expect(page.status()).toBe(W.ready);
    expect(page.has(W.cancel)).toBe(false);
    // Signed out again later, the old Cancel is not brought back.
    await page.give(row({ lastSignIn: "finished", lastSignInId: "mine" }));
    expect(page.has(W.signIn)).toBe(true);
  });

  it("#6516: left with Back and opened again, the page still says so and starts nothing", async () => {
    const page = await cancelled(false);
    await page.leave();
    await page.loseStop(0);
    await page.open();
    // Its row, closed, opens the step in place of a new start.
    expect(page.has(W.signIn)).toBe(false);
    await page.press(W.setUp);
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.answer(0, started(false, "mine"));
    await page.give(ended);
    expect(page.has(W.signIn)).toBe(true);
    expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn"]);
  });

  it("#6516: on another computer nothing of it shows, and back on the first it still does", async () => {
    const page = await cancelled(false);
    await page.goTo("two", row());
    expect(page.has(W.signIn)).toBe(true);
    await page.press(W.signIn);
    await page.answer(1, started(false, "theirs"));
    // The first computer's stop and start, answered now, change nothing here.
    await page.loseStop(0);
    await page.answer(0, started(false, "mine"));
    expect(page.status()).toBe(W.waitingFor("Codex"));
    await page.goTo("one", row({ lookedAt: 1, signingIn: true }));
    await page.press(W.setUp);
    expect(page.status()).toBe(W.stopUnconfirmed);
    expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn", "signInAgent"]);
  });

  it("#6516: with the connection gone, Cancel says it couldn't confirm, also once it is back", async () => {
    const page = mount(false, row({ lookedAt: 1 }));
    pages.push(page);
    page.holdStops();
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(false, "mine"));
    await page.give(row({ lookedAt: 1, signingIn: true }));
    await page.connection(false);
    await page.press(W.cancel);
    await page.loseStop(0);
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.connection(true);
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.press(W.cancel);
    await page.releaseStop(1);
    await page.give(row({ lookedAt: 1, lastSignIn: "not-finished", lastSignInId: "mine" }));
    expect(page.seen()).toMatchObject({ failed: true, retry: true });
  });

  it("#6516: a late refusal of the stop says nothing over a new sign-in", async () => {
    const page = await cancelled(true);
    await page.give(ended);
    await page.press(W.signIn);
    await page.loseStop(0);
    await page.answer(1, started(false, "second"));
    expect(page.status()).toBe(W.waitingFor("Codex"));
  });
});

describe("a named subscription's sign-in here whose Cancel the engine doesn't confirm", () => {
  const work = ACCOUNTS[1]!;
  /** Work's sign-in in Settings, cancelled before the engine shows it running; the stop is held. */
  const cancelled = async () => {
    const page = mount(false, row({ lookedAt: 1 }), false, { ...work, ownLookedAt: 1 });
    pages.push(page);
    page.holdStops();
    await page.open();
    await page.press(W.signIn);
    await page.press(W.cancel);
    return page;
  };
  const ended = { ownLastSignIn: "not-finished", ownLastSignInId: "mine" } as const;

  it("#6858: a named subscription's stop with no answer is said, and no new start is offered until that sign-in's own end", async () => {
    const page = await cancelled();
    expect(page.status()).toBe(W.stoppingSignIn);
    expect(page.disabled(W.cancel)).toBe(true);
    await page.loseStop(0);
    expect(page.status()).toBe("Sign-in may still be running.");
    expect(page.has(W.checkAgain)).toBe(true);
    expect(page.has(W.signIn)).toBe(false);
    await page.answer(0, started(false, "mine"));
    await page.giveOwn({ ownSigningIn: true });
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.giveOwn(ended, ["ownSigningIn"]);
    expect(page.status()).toBeUndefined();
    expect(page.has(W.tryAgain)).toBe(true);
    expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn"]);
  });

  it("#6858: a named subscription's stop the engine answers is confirmed, and Cancel can ask once more", async () => {
    const page = await cancelled();
    await page.loseStop(0);
    await page.press(W.cancel);
    expect(page.status()).toBe(W.stoppingSignIn);
    await page.releaseStop(1);
    expect(page.has(W.signIn)).toBe(true);
    expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn", "stopAgentSignIn"]);
  });

  it("#6858: Check again on a named subscription believes its own look, never one of the agent's own plan", async () => {
    const page = await cancelled();
    await page.answer(0, started(false, "mine"));
    await page.loseStop(0);
    await page.press(W.checkAgain);
    // The agent's own plan was looked at again, and is signed in: that says nothing of Work.
    await page.give(row({ lookedAt: 2, state: "ready" }));
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.giveOwn({ ownLookedAt: 2, ownSigningIn: true });
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.giveOwn({ ownLookedAt: 3 }, ["ownSigningIn"]);
    expect(page.has(W.signIn)).toBe(true);
    expect(count(page.calls, "signInAgent")).toBe(1);
  });

  it("#6858: a look that went, as when the engine starts again, isn't one that ended", async () => {
    const page = await cancelled();
    await page.answer(0, started(false, "mine"));
    await page.loseStop(0);
    await page.press(W.checkAgain);
    await page.giveOwn({ ownSignIn: "unchecked" }, ["ownLookedAt"]);
    expect(page.status()).toBe(W.stopUnconfirmed);
    expect(page.has(W.signIn)).toBe(false);
    await page.giveOwn({ ownSignIn: "not-signed-in", ownLookedAt: 15 });
    expect(page.has(W.signIn)).toBe(true);
    expect(count(page.calls, "signInAgent")).toBe(1);
  });

  it("#6858: one seen running whose record went isn't over until the engine says how it ended", async () => {
    const page = mount(false, row(), false, { ...work, ownLookedAt: 1 });
    pages.push(page);
    page.holdStops();
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(false, "mine"));
    await page.giveOwn({ ownSigningIn: true });
    await page.press(W.cancel);
    await page.loseStop(0);
    await page.giveOwn({ ownSignIn: "unchecked" }, ["ownSigningIn", "ownLookedAt"]);
    expect(page.status()).toBe(W.stopUnconfirmed);
    expect(page.has(W.signIn)).toBe(false);
    await page.giveOwn({ ...ended, ownSignIn: "not-signed-in" });
    expect(page.has(W.tryAgain)).toBe(true);
  });

  it("#6858: from an engine that gives no ids, one seen running is over once a look has none running, not as its record goes", async () => {
    const page = mount(false, row(), false, { ...work, ownLookedAt: 11 }, false);
    pages.push(page);
    page.holdStops();
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(false));
    await page.giveOwn({ ownSigningIn: true });
    await page.press(W.cancel);
    await page.loseStop(0);
    await page.giveOwn({ ownSignIn: "unchecked" }, ["ownSigningIn", "ownLookedAt"]);
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.giveOwn({ ownSignIn: "not-signed-in", ownLookedAt: 12 });
    expect(page.has(W.signIn)).toBe(true);
  });

  it("#6858: left and opened again it still says so, and another subscription or computer shows nothing of it", async () => {
    const page = await cancelled();
    await page.loseStop(0);
    await page.leave();
    await page.open();
    expect(page.status()).toBe(W.stopUnconfirmed);
    // The same agent's other named subscription.
    await page.giveOwn({ id: "codex:v", label: "Home", subscription: "v" });
    expect(page.has(W.signIn)).toBe(true);
    await page.giveOwn({ id: "codex:w", label: "Work", subscription: "w" });
    expect(page.status()).toBe(W.stopUnconfirmed);
    await page.goTo("two", row());
    expect(page.has(W.signIn)).toBe(true);
    await page.goTo("one", row());
    expect(page.status()).toBe(W.stopUnconfirmed);
  });
});

describe("a sign-in here, pressed again", () => {
  it("a late answer to a cancelled start, and that start's end, are not the new attempt's", async () => {
    const page = mount(false, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.press(W.cancel);
    const stops = page.calls.filter((call) => call === "stopAgentSignIn").length;
    await page.press(W.signIn);
    await page.answer(1, started(false, "attempt-2"));
    // The cancelled start's answer comes after, then its end.
    await page.answer(0, started(false, "attempt-1"));
    await page.give(row({ lastSignIn: "not-finished", lastSignInId: "attempt-1" }));
    expect(page.seen()).toEqual({ code: false, waiting: true, failed: false, retry: false });
    await page.give(row({ lastSignIn: "not-finished", lastSignInId: "attempt-2" }));
    expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
    expect(page.calls.filter((call) => call === "stopAgentSignIn")).toHaveLength(stops);
    expect(page.calls.filter((call) => call === "signInAgent")).toHaveLength(2);
  });
});

describe("an engine that gives no mark", () => {
  /** Its row, with no `lastSignInId` at all. */
  const unmarked = (change: Partial<EngineAgent> = {}) => {
    const { lastSignInId: _, ...rest } = row(change);
    return rest as EngineAgent;
  };

  it("still ends a sign-in on another computer it saw running, as before", async () => {
    const page = mount(true, unmarked());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(true));
    await page.give(unmarked({ signingIn: true }));
    await page.give(unmarked({ lastSignIn: "failed" }));
    expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
  });

  it("still ends a sign-in here once it saw it running stop, as before", async () => {
    const page = mount(false, unmarked());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(false));
    await page.give(unmarked({ signingIn: true }));
    await page.give(unmarked({ lastSignIn: "not-finished" }));
    expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
  });
});

describe("one start at a time, and only while the step is there", () => {
  for (const agent of ["codex", "claude"] as const) {
    const way = agent === "codex" ? "a device code" : "a pasted code";
    it(`a second press while the first answer is held sends nothing (${way})`, async () => {
      const page = mount(true, row({ agent }));
      pages.push(page);
      await page.open();
      await page.press(W.signIn);
      // The step's own start button, pressed again before the first answer: it is busy.
      const again = agent === "codex" ? W.signIn : W.openSignInPage;
      expect(page.disabled(again)).toBe(true);
      await page.press(again);
      expect(count(page.calls, "signInAgent")).toBe(1);
      await page.answer(0, agent === "codex" ? started(true, "attempt-1") : pasted("attempt-1"));
      if (agent === "codex") expect(page.seen().code).toBe(true);
      else expect(opened).toHaveLength(1);
      expect(page.seen().failed).toBe(false);
      expect(count(page.calls, "signInAgent")).toBe(1);
    });
  }

  it("an answer held until after the step was left opens nothing and shows nothing", async () => {
    const page = mount(true, row({ agent: "claude" }));
    await page.open();
    await page.press(W.signIn);
    await page.leave();
    await act(async () => {});
    await page.answer(0, pasted("attempt-1"));
    expect(opened).toEqual([]);
    // Leaving a sign-in still asked for stops it, once.
    expect(count(page.calls, "stopAgentSignIn")).toBe(1);
  });

  it("an answer to a start asked before a new connection shows no code and sets nothing", async () => {
    const page = mount(true, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.reconnect();
    await act(async () => {});
    // The one before is stopped and another asked; the first's answer comes after.
    expect(count(page.calls, "signInAgent")).toBe(2);
    await page.answer(0, started(true, "attempt-1"));
    expect(page.seen().code).toBe(false);
    expect(page.seen().failed).toBe(false);
    await page.answer(1, started(true, "attempt-2"));
    expect(page.seen().code).toBe(true);
  });

  it("leaving after its own end is known sends no stop, though a later sign-in runs", async () => {
    const page = mount(true, row());
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(true, "attempt-1"));
    await page.give(row({ lastSignIn: "failed", lastSignInId: "attempt-1" }));
    expect(page.seen().failed).toBe(true);
    // Another sign-in, not this page's, runs on the engine.
    await page.give(row({ signingIn: true, lastSignIn: "failed", lastSignInId: "attempt-1" }));
    await page.leave();
    await act(async () => {});
    expect(page.calls).toEqual(["signInAgent"]);
  });

  it("an ordinary press opens its page once", async () => {
    const page = mount(true, row({ agent: "claude" }));
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, pasted("attempt-1"));
    expect(opened).toEqual(["https://example.invalid/paste"]);
  });

  it("React's immediate remount on mount leaves the sign-in working: one start, one page opened", async () => {
    const page = mount(true, row({ agent: "claude" }), true);
    pages.push(page);
    await page.open();
    await act(async () => {});
    await page.press(W.signIn);
    await page.answer(0, pasted("attempt-1"));
    expect(opened).toHaveLength(1);
    expect(count(page.calls, "signInAgent")).toBe(1);
    expect(count(page.calls, "stopAgentSignIn")).toBe(0);
    expect(page.seen().failed).toBe(false);
  });
});

describe("a sign-in here, cancelled and started again (a constructed order)", () => {
  it("the cancelled one's end while the new one runs is not the new one's; the new one's own is", async () => {
    const page = mount(false, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.press(W.cancel);
    await page.press(W.signIn);
    await page.answer(1, started(false, "attempt-2"));
    await page.give(row({ signingIn: true }));
    // The cancelled sign-in's end: running ends, under its own mark.
    await page.give(row({ lastSignIn: "not-finished", lastSignInId: "attempt-1" }));
    expect(page.seen()).toEqual({ code: false, waiting: true, failed: false, retry: false });
    await page.give(row({ lastSignIn: "not-finished", lastSignInId: "attempt-2" }));
    expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
  });
});

describe("a sign-in here whose page may not have opened", () => {
  const waits = (change: Partial<EngineAgent> = {}) =>
    row({ signingIn: true, signingInId: "attempt-1", ...change });
  const slow = (change: Partial<EngineAgent> = {}) =>
    waits({ signInSlow: true, signInCommand: "codex login", ...change });
  const over = (change: Partial<EngineAgent> = {}) =>
    row({
      ...{ signingInId: null, lastSignIn: "not-finished", lastSignInId: "attempt-1" },
      ...change,
    });
  const CLAUDE = { agent: "claude", signInCommand: "claude auth login" } as const;
  const LINK = "https://auth.example.invalid/oauth/authorize?state=synthetic";
  const LINE = "Run this in Terminal instead.";
  const BY_HAND = "Signing in with the command? Finish there, then press Check again.";
  const open = async (first: EngineAgent, away = false) => {
    const page = mount(away, first);
    pages.push(page);
    await page.open();
    return page;
  };
  /** One pressed here, whose start is answered with `answer`, and which has waited since. */
  const pressed = async (
    answer: { link?: string; takesCode?: true } = {},
    change: Partial<EngineAgent> = {},
  ) => {
    const page = await open(row({ signingInId: null, ...change }));
    await page.press(W.signIn);
    await page.answer(0, { result: "started", id: "attempt-1", ...answer });
    await page.give(waits(change));
    return page;
  };
  /** The other card: a named subscription's, in Settings. */
  const subscription = async (change: Partial<GatewayAccount> = {}) => {
    const named = { ...ACCOUNTS[1]!, ownSigningInId: null, ...change } as GatewayAccount;
    const page = mount(false, row({ signingInId: null }), false, named);
    pages.push(page);
    await page.open();
    return page;
  };

  it("#8994: Codex's page can be opened again or its link copied, once it has waited a while, and all of it goes as its program ends", async () => {
    const page = await pressed({ link: LINK });
    expect(page.every()).toEqual([W.cancel]);
    expect(page.texts()).not.toContain(W.noPageOpened);
    await page.give(slow());
    expect(page.texts()).toEqual(expect.arrayContaining([W.noPageOpened, W.linkHereOnly, LINE]));
    expect(page.every()).toEqual([
      ...[W.openPageAgain, W.copyLink, W.startAgain, W.signInWithCode, W.cancel, W.copy],
    ]);
    await page.press(W.openPageAgain);
    await page.press(W.copyLink);
    expect([opened, copied]).toEqual([[LINK], [LINK]]);
    // Its page leads back to the program: there is no code to paste.
    expect(page.asksCode()).toBe(false);
    // The program ended: the engine takes its last look, and the page is no way in any more.
    await page.give(waits());
    expect(page.every()).toEqual([W.cancel]);
    await page.give(row({ state: "ready", signingInId: null }));
    expect(page.texts()).not.toContain(W.noPageOpened);
  });

  it("#8994: Claude Code's page asks for its code once it was opened or its link copied, and sends it once", async () => {
    const page = await pressed({ link: LINK, takesCode: true }, CLAUDE);
    await page.give(slow(CLAUDE));
    expect(page.texts()).not.toContain(W.linkHereOnly);
    expect(page.every()).not.toContain(W.signInWithCode);
    expect(page.asksCode()).toBe(false);
    await page.press(W.copyLink);
    expect(page.texts()).toContain(W.codeFromPage);
    await page.paste(" made-up-code ", 2);
    expect(page.codes).toEqual([
      { type: "sendAgentSignInCode", agent: "claude", code: "made-up-code", attempt: "attempt-1" },
    ]);
    expect(page.asksCode()).toBe(false);
    expect(page.status()).toBe(W.waitingFor("Claude Code"));
    // The program refused it.
    await page.give(over({ agent: "claude", lastSignIn: "code-refused" }));
    expect(page.failedLine()).toBe(W.codeRefused);
    await page.press(W.openSignInPage);
    expect(count(page.calls, "signInAgent")).toBe(2);
  });

  it("#9272: the page's Copy link says when it couldn't copy, and its code can still be pasted", async () => {
    copyFails = true;
    const page = await pressed({ link: LINK, takesCode: true }, CLAUDE);
    await page.give(slow(CLAUDE));
    expect(page.copyLinkSays()).toEqual([""]);
    await page.press(W.copyLink);
    expect(page.copyLinkSays()).toEqual(["Couldn't copy."]);
    expect(page.asksCode()).toBe(true);
  });

  it("#8994: a code nothing waited for says so and can be sent again", async () => {
    const page = await pressed({ link: LINK, takesCode: true }, CLAUDE);
    await page.give(slow(CLAUDE));
    await page.press(W.openPageAgain);
    page.refuseCodes();
    await page.paste("made-up-code");
    expect(page.alerts()).toEqual([W.codeRefusedHere]);
    expect(W.codeRefusedHere).toContain(W.openPageAgain);
    await page.paste("made-up-code");
    expect(page.codes).toHaveLength(2);
  });

  it("#8994: a page the system couldn't open is said at once, without its link, and no code is asked for", async () => {
    const page = await pressed({ link: LINK, takesCode: true }, CLAUDE);
    await page.give(slow(CLAUDE));
    for (const fails of [async () => false, async () => Promise.reject(new Error(LINK))]) {
      page.opensBy(fails);
      await page.press(W.openPageAgain);
      expect(page.alerts()).toEqual([W.browserDidntOpen]);
      expect(page.asksCode()).toBe(false);
    }
    page.opensBy(async (url) => opened.push(url) > 0);
    await page.press(W.openPageAgain);
    expect(page.alerts()).toEqual([]);
    expect(opened).toEqual([LINK]);
    expect(page.asksCode()).toBe(true);
    expect(page.texts().join("\n")).not.toContain("https://");
  });

  it("#8994: without a link, or with one that is no https page, the rest stays: start again, a code and the command", async () => {
    for (const link of [undefined, "http://auth.example.invalid/", "javascript:alert(1)", "x"]) {
      const page = await pressed(link === undefined ? {} : { link });
      await page.give(slow());
      expect(page.texts()).not.toContain(W.noPageOpened);
      expect(page.texts()).not.toContain(W.linkHereOnly);
      expect(page.every()).toEqual([W.startAgain, W.signInWithCode, W.cancel, W.copy]);
    }
    // One that another window started: this page never had its link.
    const other = await open(slow());
    expect(other.every()).toEqual([W.startAgain, W.signInWithCode, W.cancel, W.copy]);
  });

  it("#8994: a sign-in that began since never shows the link of the one before", async () => {
    const page = await pressed({ link: LINK });
    await page.give(slow({ signingInId: "attempt-2" }));
    expect(page.every()).not.toContain(W.openPageAgain);
    await page.give(slow());
    expect(page.every()).not.toContain(W.openPageAgain);
  });

  it("#8994: nor where this page never saw its own run: another that runs since shows neither its link nor its code field", async () => {
    // The row of the sign-in here never came: the next one to come is another window's.
    const page = await open(row({ ...CLAUDE, signingInId: null }));
    await page.press(W.signIn);
    await page.answer(0, { result: "started", id: "attempt-1", link: LINK, takesCode: true });
    const since = { signingInId: "attempt-3", lastSignInId: "attempt-2" };
    for (const change of [{ ...since, lastSignIn: "not-finished" } as const, { ...since }]) {
      await page.give(slow({ ...CLAUDE, ...change }));
      expect(page.every()).toEqual([W.startAgain, W.cancel, W.copy]);
      expect(page.asksCode()).toBe(false);
    }
    // A row that names none shows it no more than another's does.
    const unnamed = await pressed({ link: LINK }, CLAUDE);
    await unnamed.give(slow({ ...CLAUDE, signingInId: null }));
    expect(unnamed.every()).not.toContain(W.openPageAgain);
    // Gone for good, whatever a later row says.
    await page.give(slow(CLAUDE));
    expect(page.every()).not.toContain(W.openPageAgain);
  });

  it("#8994: nor on a named subscription's card", async () => {
    const page = await subscription();
    await page.press(W.signIn);
    await page.answer(0, { result: "started", id: "attempt-1", link: LINK, takesCode: true });
    const slowly = { ownSigningIn: true, ownSignInSlow: true } as const;
    await page.giveOwn({ ...slowly, ownSigningInId: "attempt-3", ownLastSignInId: "attempt-2" });
    expect(page.every()).toEqual([W.startAgain, W.signInWithCode, W.cancel]);
    await page.giveOwn({ ...slowly, ownSigningInId: "attempt-1" });
    expect(page.every()).toEqual([W.startAgain, W.signInWithCode, W.cancel]);
  });

  it("#8994: nor when the first row after the connection came back is another's", async () => {
    const page = await open(row({ ...CLAUDE, signingInId: null }));
    await page.press(W.signIn);
    await page.answer(0, { result: "started", id: "attempt-1", link: LINK, takesCode: true });
    await page.reconnect();
    await page.give(slow({ ...CLAUDE, signingInId: "attempt-3", lastSignInId: null }));
    expect(page.every()).toEqual([W.startAgain, W.cancel, W.copy]);
    expect(page.asksCode()).toBe(false);
  });

  for (const [agent, command] of [
    ["claude", "claude auth login"],
    ["codex", "codex login"],
  ] as const)
    it(`#8994: ${command} stands under Other ways once the engine says it goes on, and goes with it`, async () => {
      const page = await open(waits({ agent, signInCommand: command }));
      expect(page.texts()).not.toContain(LINE);
      expect(page.codeShown()).toBeNull();
      await page.give(slow({ agent, signInCommand: command }));
      expect(page.texts()).toContain(LINE);
      expect(page.codeShown()).toBe(command);
      // Another one that began since has its own wait.
      await page.give(waits({ agent, signingInId: "attempt-2" }));
      expect(page.texts()).not.toContain(LINE);
      await page.give(row({ agent, state: "ready", signingInId: null }));
      expect(page.texts()).not.toContain(LINE);
      expect(page.codeShown()).toBeNull();
    });

  it("#8994: on a Windows PC it names PowerShell and offers no code yet", async () => {
    const page = await open(slow({ installCommand: "irm https://example.invalid/i.ps1 | iex" }));
    expect(page.texts()).toContain("Run this in PowerShell instead.");
    expect(page.every()).toEqual([W.startAgain, W.cancel, W.copy]);
  });

  it("#8994: a sign-in by code never shows it", async () => {
    const page = await open(slow(), true);
    expect(page.texts()).not.toContain(LINE);
    expect(page.codeShown()).toBeNull();
  });

  it("#8994: Start again ends the one that waits, and starts another only once the engine says it ended", async () => {
    const page = await pressed({ link: LINK });
    await page.give(slow());
    page.holdStops();
    await page.press(W.startAgain);
    expect(page.status()).toBe(W.stoppingSignIn);
    await page.releaseStop(0);
    // The engine's answer can come before its row does.
    expect(page.status()).toBe(W.stoppingSignIn);
    expect(count(page.calls, "signInAgent")).toBe(1);
    await page.give(over());
    expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn", "signInAgent"]);
    expect(page.status()).toBe(W.waitingFor("Codex"));
    await page.answer(1, { result: "started", id: "attempt-2", link: `${LINK}2` });
    await page.give(slow({ signingInId: "attempt-2", lastSignInId: "attempt-1" }));
    await page.press(W.openPageAgain);
    expect(opened).toEqual([`${LINK}2`]);
  });

  it("#8994: Start again and Sign in with a code start nothing where the stop isn't confirmed, the account is signed in or another sign-in runs", async () => {
    for (const next of [W.startAgain, W.signInWithCode]) {
      const lost = await pressed();
      await lost.give(slow());
      lost.holdStops();
      await lost.press(next);
      await lost.loseStop(0);
      expect(lost.status()).toBe(W.stopUnconfirmed);
      await lost.give(over());
      expect(count(lost.calls, "signInAgent")).toBe(1);
    }
    for (const then of [
      row({ state: "ready", signingInId: null, lastSignIn: "finished", lastSignInId: "attempt-1" }),
      waits({ signingInId: "attempt-2", lastSignIn: "not-finished", lastSignInId: "attempt-1" }),
    ]) {
      const page = await pressed();
      await page.give(slow());
      page.holdStops();
      await page.press(W.startAgain);
      await page.give(then);
      await page.releaseStop(0);
      await page.give(over({ lastSignInId: "attempt-2" }));
      expect(count(page.calls, "signInAgent")).toBe(1);
    }
  });

  it("#8994: Sign in with a code ends Codex's page sign-in, shows the code, and Cancel goes back", async () => {
    const page = await pressed({ link: LINK });
    await page.give(slow());
    await page.press(W.signInWithCode);
    await page.give(over());
    expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn", "signInAgent"]);
    await page.answer(1, started(true, "attempt-2", "SYNTHETIC-CODE"));
    expect(page.texts()).toContain(W.deviceLine);
    expect(page.codeShown()).toBe("SYNTHETIC-CODE");
    await page.give(waits({ signingInId: "attempt-2", lastSignInId: "attempt-1" }));
    await page.press(W.cancel);
    await page.give(over({ lastSignInId: "attempt-2" }));
    expect(page.failedLine()).toBe(W.youCancelledIt);
    // Its page is the way again.
    await page.press(W.signIn);
    await page.answer(2, { result: "started", id: "attempt-3", link: LINK });
    await page.give(slow({ signingInId: "attempt-3" }));
    expect(page.every()).toContain(W.openPageAgain);
  });

  for (const seen of [false, true])
    it(`#8994: Cancel on the code step whose stop isn't confirmed says so and offers no start until it is over (${seen ? "shown running" : "not shown running yet"})`, async () => {
      const page = await pressed();
      await page.give(slow());
      await page.press(W.signInWithCode);
      await page.give(over());
      await page.answer(1, started(true, "attempt-2", "SYNTHETIC-CODE"));
      const runs = () => waits({ signingInId: "attempt-2", lastSignInId: "attempt-1" });
      if (seen) await page.give(runs());
      const calls = page.calls.length;
      page.holdStops();
      await page.press(W.cancel);
      await page.loseStop(0);
      expect(page.status()).toBe(W.stopUnconfirmed);
      expect(page.codeShown()).toBe(null);
      expect(page.buttons()).toEqual([W.checkAgain, W.cancel]);
      // Shown running only now, it is still that one.
      await page.give(runs());
      expect(page.status()).toBe(W.stopUnconfirmed);
      // Cancel asks once more; with no answer again, nothing has changed.
      await page.press(W.cancel);
      expect(page.status()).toBe(W.stoppingSignIn);
      await page.loseStop(1);
      expect(page.buttons()).toEqual([W.checkAgain, W.cancel]);
      expect(page.calls.slice(calls)).toEqual(["stopAgentSignIn", "stopAgentSignIn"]);
      // A look on the way changes nothing of it.
      await page.press(W.checkAgain);
      await page.give({ ...runs(), state: "looking" });
      await page.give(runs());
      expect(page.buttons()).toEqual([W.checkAgain, W.cancel]);
      expect(page.every()).not.toContain(W.openPageAgain);
      // Its own end confirms it, and only a press starts another.
      await page.give(over({ lastSignInId: "attempt-2" }));
      expect(page.failedLine()).toBe(W.youCancelledIt);
      expect(count(page.calls, "signInAgent")).toBe(2);
      await page.press(W.signIn);
      expect(count(page.calls, "signInAgent")).toBe(3);
    });

  it("#8994: Cancel again on the code step goes back once the engine answers it", async () => {
    const page = await pressed();
    await page.give(slow());
    await page.press(W.signInWithCode);
    await page.give(over());
    await page.answer(1, started(true, "attempt-2", "SYNTHETIC-CODE"));
    page.holdStops();
    await page.press(W.cancel);
    await page.loseStop(0);
    await page.press(W.cancel);
    await page.releaseStop(1);
    expect(page.failedLine()).toBe(W.youCancelledIt);
    expect(page.has(W.signIn)).toBe(true);
  });

  it("#8994: a code that couldn't be got goes back to the page's sign-in, with why", async () => {
    const page = await pressed();
    await page.give(slow());
    await page.press(W.signInWithCode);
    await page.give(over());
    await page.answer(1, { result: "failed", reason: "could-not-start", line: "Not now." });
    expect(page.failedLine()).toBe("Not now.");
    expect(page.has(W.signIn)).toBe(true);
  });

  it("#8994: once Codex's command was asked for, a sign-in that ended says to finish there, and Check again leads before Try again", async () => {
    const page = await open(slow());
    await page.otherWays(true);
    await page.otherWays(false);
    await page.give(over());
    expect(page.failedLine()).toBe(BY_HAND);
    expect(page.buttons().slice(0, 2)).toEqual([W.checkAgain, W.tryAgain]);
    expect(page.leads()).toEqual([W.checkAgain]);
    await page.press(W.checkAgain);
    expect(page.calls).toEqual(["refreshAccounts"]);
    expect(page.failedLine()).toBe(BY_HAND);
    // Another try is a sign-in like any other, whose own end says what it always said.
    await page.press(W.tryAgain);
    expect(count(page.calls, "signInAgent")).toBe(1);
    await page.answer(0, started(false, "attempt-2"));
    await page.give(waits({ signingInId: "attempt-2" }));
    await page.give(over({ lastSignInId: "attempt-2" }));
    expect(page.failedLine()).toBe(W.signInDidntOpens("ChatGPT account"));
  });

  it("#8994: the same end says what it always said where the command was not asked for, for Claude Code, and after a start that failed", async () => {
    const early = await open(slow());
    await early.give(over());
    expect(early.failedLine()).toBe(W.signInDidntOpens("ChatGPT account"));
    const claude = await open(slow(CLAUDE));
    await claude.otherWays(true);
    await claude.give(over({ agent: "claude" }));
    expect(claude.failedLine()).not.toBe(BY_HAND);
    const failed = await open(slow());
    await failed.otherWays(true);
    await failed.give(over());
    await failed.press(W.tryAgain);
    await failed.answer(0, { result: "failed", reason: "could-not-start", line: "Not now." });
    expect(failed.failedLine()).toBe("Not now.");
  });

  it("#8994: after the person's own Cancel the link and the command go at once", async () => {
    const page = await pressed({ link: LINK });
    await page.give(slow());
    await page.otherWays(true);
    page.holdStops();
    await page.press(W.cancel);
    expect(page.texts()).not.toContain(LINE);
    expect(page.every()).not.toContain(W.openPageAgain);
    await page.give(over());
    await page.releaseStop(0);
    expect(page.failedLine()).toBe(W.youCancelledIt);
    expect(page.texts()).not.toContain(BY_HAND);
    expect(count(page.calls, "signInAgent")).toBe(1);
  });

  it("#8994: a named subscription's page has the same buttons for its own sign-in, and no command, which would sign in the agent's own account", async () => {
    const page = await subscription();
    await page.press(W.signIn);
    await page.answer(0, { result: "started", id: "attempt-1", link: LINK });
    await page.giveOwn({ ownSigningIn: true, ownSigningInId: "attempt-1" });
    // The agent's own sign-in that waits says nothing of it.
    await page.give(slow());
    expect(page.every()).toEqual([W.cancel]);
    await page.giveOwn({ ownSignInSlow: true });
    expect(page.every()).toEqual([
      ...[W.openPageAgain, W.copyLink, W.startAgain, W.signInWithCode, W.cancel],
    ]);
    expect(page.codeShown()).toBeNull();
    const ended = { ownLastSignIn: "not-finished", ownLastSignInId: "attempt-1" } as const;
    await page.press(W.startAgain);
    await page.giveOwn({ ownSigningInId: null, ...ended }, ["ownSigningIn"]);
    expect(page.calls).toEqual(["signInAgent", "stopAgentSignIn", "signInAgent"]);
  });

  it("#8994: a named subscription takes a code from Claude Code's page, and Codex's code in place of its page", async () => {
    const page = await subscription();
    await page.press(W.signIn);
    await page.answer(0, { result: "started", id: "attempt-1", link: LINK, takesCode: true });
    await page.giveOwn({ ownSigningIn: true, ownSigningInId: "attempt-1", ownSignInSlow: true });
    await page.press(W.openPageAgain);
    await page.paste("made-up-code");
    expect(page.codes).toEqual([
      {
        ...{ type: "sendAgentSignInCode", agent: "codex", profileId: "codex:w" },
        ...{ code: "made-up-code", attempt: "attempt-1" },
      },
    ]);
    await page.press(W.signInWithCode);
    const ended = { ownLastSignIn: "not-finished", ownLastSignInId: "attempt-1" } as const;
    await page.giveOwn({ ownSigningInId: null, ...ended }, ["ownSigningIn"]);
    await page.answer(1, started(true, "attempt-2", "SYNTHETIC-CODE"));
    expect(page.codeShown()).toBe("SYNTHETIC-CODE");
    page.holdStops();
    await page.press(W.cancel);
    await page.loseStop(0);
    expect(page.status()).toBe(W.stopUnconfirmed);
    expect(page.has(W.tryAgain)).toBe(false);
    await page.press(W.cancel);
    await page.releaseStop(1);
    expect(page.has(W.tryAgain)).toBe(true);
  });

  it("#8994: Cancel on the code step names that sign-in to the engine, as Cancel of the page's own does", async () => {
    const page = await pressed();
    await page.give(slow());
    await page.press(W.signInWithCode);
    await page.give(over());
    await page.answer(1, started(true, "attempt-2", "SYNTHETIC-CODE"));
    await page.press(W.cancel);
    expect(page.stopped.at(-1)).toEqual({
      type: "stopAgentSignIn",
      agent: "codex",
      attempt: "attempt-2",
    });
  });
});

describe("a new connection replaces the sign-in once, while the step is still here", () => {
  const S = "signInAgent";
  const X = "stopAgentSignIn";

  for (const held of [false, true]) {
    const original = held ? "a code already held" : "a start not yet answered";
    it(`leaving before the stop is answered starts nothing more (${original})`, async () => {
      const page = mount(true, row());
      await page.open();
      await page.press(W.signIn);
      if (held) await page.answer(0, started(true, "attempt-1", "FIRST"));
      page.holdStops();
      await page.reconnect();
      await page.leave();
      await act(async () => {});
      await page.releaseStop(0);
      await act(async () => {});
      expect(page.calls).toEqual([S, X]);
    });

    for (const first of [0, 1]) {
      it(`two new connections, both stops held, stop ${first + 1} answered first: one replacement, for the latest (${original})`, async () => {
        const page = mount(true, row());
        pages.push(page);
        await page.open();
        await page.press(W.signIn);
        if (held) await page.answer(0, started(true, "attempt-1", "FIRST"));
        page.holdStops();
        await page.reconnect();
        await page.reconnect();
        expect(page.codeShown()).toBe(null);
        await page.releaseStop(first);
        await page.releaseStop(1 - first);
        await act(async () => {});
        expect(page.calls).toEqual([S, X, X, S]);
        // An unanswered original's answer, when it comes, does nothing.
        if (!held) await page.answer(0, started(true, "attempt-1", "FIRST"));
        await page.answer(1, started(true, "attempt-2", "LATEST"));
        expect(page.codeShown()).toBe("LATEST");
        expect(page.calls).toEqual([S, X, X, S]);
      });
    }
  }

  it("a press while the stop is held is the only start; the replacement sends nothing", async () => {
    const page = mount(true, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(true, "attempt-1", "FIRST"));
    page.holdStops();
    await page.reconnect();
    // The old code is gone and Sign in works again.
    expect(page.codeShown()).toBe(null);
    expect(page.disabled(W.signIn)).toBe(false);
    await page.press(W.signIn);
    await page.releaseStop(0);
    await act(async () => {});
    expect(page.calls).toEqual([S, X, S]);
    await page.answer(1, started(true, "attempt-2", "PRESSED"));
    expect(page.codeShown()).toBe("PRESSED");
  });

  it("the ordinary replacement on a connection that is still the current one: a stop, then one start", async () => {
    const page = mount(true, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(true, "attempt-1", "FIRST"));
    await page.reconnect();
    await act(async () => {});
    expect(page.calls).toEqual([S, X, S]);
    await page.answer(1, started(true, "attempt-2", "SECOND"));
    expect(page.codeShown()).toBe("SECOND");
  });
});
