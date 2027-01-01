// T3 Code in the interface: the card of a message a bot sent there, the owner's cards that ask
// first, and its row in Settings › Connections. Everything drawn is a record of the test's own; no
// T3 Code is looked for or run.
import {
  initialState,
  type ApprovalCard,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type OwnMark,
  type T3CodeCard,
  type T3CodeLook,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import type { AgentRequest } from "../../engine/src/wire/frames.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { T3CodeCardView } from "../src/cards/MessagedCard.tsx";
import { approvalView, resolvedView, t3Sent } from "../src/cards/model.ts";
import { useT3Code, useT3CodeRow } from "../src/connections/T3Code.tsx";
import { T3_WORDS } from "../src/connections/words.ts";
import { OpenSettings } from "../src/settings-close.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; toJSON(): unknown; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
let opened: Renderer | undefined;
afterEach(async () => {
  await act(() => opened?.unmount());
  opened = undefined;
  vi.unstubAllGlobals();
});
/** The words `node` shows, in order. */
const words = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(words).join("");
const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

const env = (connection: Partial<ClawtrateState["connection"]> = {}, sent: unknown[] = []) =>
  ({
    taskKey: "task-1",
    bot: undefined,
    bots: [],
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      canApprove: true,
      ...connection,
    },
    connected: true,
    runOf: () => undefined,
    invoke: async (command: { decision?: unknown }) => void sent.push(command.decision),
  }) as unknown as CardEnv;

describe("the card of a message to T3 Code", () => {
  const card = (change: Partial<T3CodeCard> = {}): T3CodeCard => ({
    ...{ id: "u1:tool:i1", stepId: "tool:i1", toolCallId: "i1", runId: "u1", state: "sent" },
    ...{ requestedAt: 1, endedAt: 2, correction: 0 },
    call: {
      tool: "send",
      title: "Weekly check",
      project: "0c2e6f0a-6f3c-4b0e-9a55-3f3f2a1d7c11",
      computer: "studio",
      sent: "Skip machines that are asleep.\n\nLeave the report as it is.",
    },
    ...change,
  });
  const drawn = (shown: T3CodeCard, connection = {}) =>
    renderToStaticMarkup(
      createElement(
        CardEnvContext.Provider,
        { value: env(connection) },
        createElement(T3CodeCardView, {
          card: shown,
          read: { state: "available", raw: null, load: () => {} },
        }),
      ),
    );

  it("#48: has the whole text and where it went, never the project's id, and nothing to press", () => {
    const html = drawn(card());
    expect(html).toContain('aria-label="Messaged T3 Code: Skip machines that are asleep. Sent."');
    for (const shown of ["Leave the report as it is.", "Weekly check", "studio"])
      expect(html).toContain(shown);
    expect(html).not.toContain("0c2e6f0a");
    expect(html).not.toMatch(/<(button|a)\b/);
  });

  it("#48: a send under way while the connection is lost says when it was last seen", () => {
    expect(drawn(card({ state: "sending" }))).toContain("Sending");
    expect(drawn(card({ state: "sending" }), { status: "reconnecting" })).toContain(
      "Last seen sending",
    );
    expect(drawn(card(), { status: "reconnecting" })).not.toContain("Last seen");
  });

  it("#48: only the start of a long message waits on its call's read, which it then shows whole and no other run's", () => {
    const start = "Line 1 of the message.";
    const long = card({ textCut: true, call: { ...card().call, sent: start } });
    const read = (sent: string) =>
      ({ source: "history", runId: "u1", call: { sent }, result: null }) as never;
    const whole = `${start}\nLine 2 of the message.`;
    expect(t3Sent(card())).toEqual({ text: card().call.sent, cut: false });
    expect(t3Sent(long, null)).toEqual({ text: start, cut: true });
    expect(t3Sent(long, read(whole))).toEqual({ text: whole, cut: false });
    // An agent may name a call alike in another run: its text isn't this one's.
    expect(t3Sent(long, read("Something else."))).toEqual({ text: start, cut: true });
  });

  it("#48: opened, a card with only the start of its message asks for the rest once", async () => {
    vi.stubGlobal("document", { getElementById: () => ({}), addEventListener: () => {} });
    vi.stubGlobal("window", { addEventListener: () => {} });
    const asked: string[] = [];
    const long = card({ textCut: true });
    const read = {
      state: "pending",
      content: { state: "loading" },
      load: () => asked.push("read"),
    };
    await act(() => {
      opened = create(
        createElement(
          CardEnvContext.Provider,
          { value: env() },
          createElement(T3CodeCardView, { card: long, read: read as never }),
        ),
      );
    });
    const toggle = (open: boolean) =>
      act(() => {
        const [details] = opened!.root.findAll((node) => node.type === "details");
        (details!.props.onToggle as (event: unknown) => void)({ currentTarget: { open } });
      });
    expect(asked).toEqual([]);
    await toggle(true);
    await toggle(false);
    expect(asked).toEqual(["read"]);
  });

  it("#48: a very long title and message are on it whole", () => {
    const title = "Every machine in the back room ".repeat(8).trim();
    const sent = Array.from({ length: 400 }, (_, at) => `Line ${at + 1} of the message.`);
    const html = drawn(card({ call: { ...card().call, title, sent: sent.join("\n") } }));
    expect(html).toContain(title);
    expect(html).toContain(sent.at(-1));
  });
});

describe("the owner's card", () => {
  const PROMPT =
    "Send a message to the T3 Code thread “Weekly check”?\nIt runs with the access that thread has in T3 Code.";
  const card = (change: Partial<AgentRequest> = {}): ApprovalCard =>
    approvalCard(
      {
        ...{ id: "t3code-1", turnId: "u1", taskId: "task-1", kind: "approval", prompt: PROMPT },
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Don't allow" },
        ],
        ...{ status: "open", answer: null, createdAt: 1, itemId: "i1", byOwner: true },
        ...change,
      } as AgentRequest,
      "ada",
    );
  async function shown(asked: ApprovalCard, connection: Partial<ClawtrateState["connection"]>) {
    const sent: unknown[] = [];
    await act(() => {
      opened = create(
        createElement(
          CardEnvContext.Provider,
          { value: env(connection, sent) },
          createElement(ApprovalCardView, { card: asked, domId: "card" }),
        ),
      );
    });
    const decisions = opened!.root.findAll(
      (node) => node.type === "button" && "data-decision" in node.props,
    );
    return {
      sent,
      text: words(opened!.root),
      buttons: decisions.map((node) => node.props["data-decision"]),
      press: (decision: string) =>
        act(() => {
          const button = decisions.find((node) => node.props["data-decision"] === decision)!;
          (button.props.onClick as () => void)();
        }),
    };
  }
  const OWNER = { scopes: ["read", "operate", "manage", "owner"], computer: "this Mac" };
  const DEVICE = { scopes: ["read", "operate", "manage"], computer: "Studio" };

  it("#50: its first line is the question, its second what a yes allows, and the message is on it whole with nothing to open", async () => {
    const view = approvalView(card({ text: "Skip machines that are asleep." }), [], undefined);
    expect(view.title).toBe("Send a message to the T3 Code thread “Weekly check”?");
    expect(view.reason).toBe("It runs with the access that thread has in T3 Code.");
    expect(view.message).toBe("Skip machines that are asleep.");
    expect(view.rows).toEqual([]);
    expect(approvalView(card(), [], undefined).message).toBeNull();
    const long = Array.from({ length: 400 }, (_, at) => `Line ${at + 1}.`).join("\n");
    const drawn = await shown(card({ text: long }), OWNER);
    expect(drawn.text).toContain(long);
    expect(drawn.text.indexOf("Line 400.")).toBeLessThan(drawn.text.indexOf("Allow"));
    expect(drawn.text).not.toContain("Details");
    expect(opened!.root.findAll((node) => node.type === "details")).toEqual([]);
  });

  it("#50: characters that don't show are written as their codes on it, and it says so", () => {
    const view = approvalView(card({ text: "Delete\u202e nothing." }), [], undefined);
    expect(view.message).toBe("Delete[U+202E] nothing.");
    expect(view.rows).toEqual([
      { label: "Hidden", value: expect.stringContaining("such as [U+202E].") },
    ]);
  });

  it.each([
    ["switch", undefined, "Not now", "Not now", "Not now. Nothing was done."],
    ["owner's own", undefined, "Don't allow", "Not allowed", "Not allowed. Nothing was done."],
    ["send", "send", "Don't allow", "Not allowed", "Not allowed. Nothing was sent."],
    ["start", "start", "Don't allow", "Not allowed", "Not allowed. Nothing was started."],
  ] as const)(
    "#50: the no of the %s card (%s) is %s on its button, and %s afterwards",
    async (_, t3Code, label, tag, sentence) => {
      const options = [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label },
      ];
      const kind = t3Code && { t3Code };
      const drawn = await shown(card({ options, ...kind }), OWNER);
      expect(drawn.text).toContain(label);
      expect(drawn.text.includes("Don't allow")).toBe(label === "Don't allow");
      const no = card({
        ...{ options, ...kind },
        ...{ status: "answered", answer: { optionId: "decline" } },
      });
      expect(resolvedView(no, [], undefined, undefined)).toMatchObject({ tag, sentence });
    },
  );

  it.each([
    ["the owner's own app", OWNER, undefined],
    ["a device marked as the owner's", DEVICE, { answer: true, decline: true }],
  ] as const)("#50: %s offers both, and sends the yes", async (_, connection, you) => {
    const drawn = await shown(card(you && { you }), {
      ...connection,
      scopes: [...connection.scopes],
    });
    expect(drawn.buttons).toEqual(["allow-once", "deny"]);
    expect(drawn.text).not.toContain("can allow this");
    await drawn.press("allow-once");
    expect(drawn.sent).toEqual(["allow-once"]);
  });

  it("#50: a device whose yes the engine would refuse offers none and says who can", async () => {
    const refused = { you: { answer: false, decline: true } };
    const nobodys = await shown(card(refused), { ...DEVICE });
    expect(nobodys.buttons).toEqual(["deny"]);
    expect(nobodys.text).toContain(
      "Only the owner can allow this. If that's you, use Clawtrate on Studio, or mark this device as yours there.",
    );
    await act(() => opened!.unmount());
    const named = await shown(
      card({ ...refused, canAnswer: [{ id: "p1", name: "Sam", you: false }] as never }),
      { ...DEVICE },
    );
    expect(named.text).toContain("Only Sam can allow this.");
    await act(() => opened!.unmount());
    const none = await shown(card({ you: { answer: false, decline: false } }), { ...DEVICE });
    expect(none.buttons).toEqual([]);
  });

  it("#50: settled, it reads Allowed, never as if it were asked again", () => {
    const allowed = card({ status: "answered", answer: { optionId: "allow_once" } });
    expect(resolvedView(allowed, [], undefined, undefined)).toMatchObject({ tag: "Allowed" });
  });
});

describe("T3 Code's row in Settings › Connections", () => {
  /** Bots on another computer, this one called `here`. */
  const on = (here: string): Partial<ClawtrateState["connection"]> => ({
    otherComputer: { name: "Studio", host: "studio.example.net", current: true, here },
  });

  /** The row as the section draws it, over an engine that answers `look` and holds the switch. */
  async function row(
    look: T3CodeLook,
    change: Partial<ClawtrateState> = {},
    turns: (on: boolean) => Promise<void> = async () => {},
    connection: Partial<ClawtrateState["connection"]> = {},
    mark: OwnMark = { kind: "none" },
  ) {
    vi.stubGlobal("document", { body: null, activeElement: {}, getElementById: () => ({}) });
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0));
    let state = {
      ...initialState,
      connection: {
        ...initialState.connection,
        ...{ status: "connected", engine: true, canOperate: true, computer: "Studio", hello: 1 },
        ...connection,
      },
      ...change,
    } as ClawtrateState;
    const listeners = new Set<() => void>();
    const sent: BridgeCommand[] = [];
    let says = look;
    let marks: OwnMark | Promise<OwnMark> = mark;
    const opens: unknown[][] = [];
    const bridge = {
      info: { kind: "desktop", version: "1.0.0" },
      getState: () => state,
      subscribe: (told: () => void) => (listeners.add(told), () => listeners.delete(told)),
      invoke: async (command: BridgeCommand) => {
        sent.push(command);
        if (command.type === "lookT3Code") return says;
        if (command.type === "ownMark") return marks;
        if (command.type !== "setT3Code") throw new Error(command.type);
        await turns(command.on);
        state = { ...state, t3Code: command.on };
        for (const told of listeners) told();
      },
    } as unknown as ClawtrateBridge;
    const said: string[] = [];
    let missingOn: string | null = null;
    const Row = () => {
      const setting = useT3Code(useClawtrateState());
      missingOn = setting.missingOn;
      const { row, refused } = useT3CodeRow(setting, (text) => said.push(text));
      return createElement("div", null, row, refused);
    };
    await act(async () => {
      const page = createElement(
        OpenSettings.Provider,
        { value: (...to) => void opens.push(to) },
        createElement(Row),
      );
      opened = create(createElement(BridgeProvider, { bridge, children: page }));
      await settle();
    });
    const root = opened!.root;
    const toggle = () =>
      root.findAll((node) => node.type === "button" && node.props.role === "switch")[0];
    return {
      sent: () => sent.filter(({ type }) => type === "setT3Code"),
      looks: () => sent.filter(({ type }) => type === "lookT3Code").length,
      said,
      missingOn: () => missingOn,
      text: () => words(root),
      on: () => toggle()?.props["aria-checked"],
      asksMark: () => sent.filter(({ type }) => type === "ownMark").length,
      available: (yes: boolean) =>
        act(async () => {
          const { noDeviceMark: _, ...connection } = state.connection;
          state = {
            ...state,
            connection: yes ? connection : { ...connection, noDeviceMark: true },
          };
          for (const told of listeners) told();
          await settle();
        }),
      /** Each place in Settings a press led to. */
      opens,
      marks: () => root.findAll((node) => node.type === "button" && node.props.role !== "switch"),
      /** The owner marks this device as theirs with the page open, and the engine says `now`. */
      marked: (now: T3CodeLook) =>
        act(async () => {
          says = now;
          marks = { kind: "mine" };
          state = { ...state, connection: { ...state.connection, ownersDevice: true } };
          for (const told of listeners) told();
          await settle();
        }),
      /** The app goes to another engine, which answers `then` of this device's mark. */
      goes: (then: Promise<OwnMark>) =>
        act(async () => {
          marks = then;
          state = {
            ...state,
            connection: { ...state.connection, gatewayId: "another", target: 2 },
          };
          for (const told of listeners) told();
          await settle();
        }),
      press: () =>
        act(async () => {
          (toggle()!.props.onClick as () => void)();
          await settle();
        }),
    };
  }

  it("#48: found and off, it is there; one press is one write, and it shows what the engine then holds", async () => {
    const shown = await row({ found: true });
    expect(shown.text()).toBe(`${T3_WORDS.name}${T3_WORDS.line}`);
    expect(shown.on()).toBe(false);
    await shown.press();
    expect(shown.sent()).toMatchObject([{ type: "setT3Code", on: true }]);
    expect(shown.on()).toBe(true);
    expect(shown.said).toEqual(["T3 Code turned on for your bots"]);
  });

  it("#48: a refused press leaves the switch as the engine has it, and says why", async () => {
    const shown = await row({ found: true }, {}, async () => {
      throw new Error("The engine is closing.");
    });
    await shown.press();
    expect(shown.on()).toBe(false);
    expect(shown.sent()).toHaveLength(1);
    expect(shown.said).toEqual([]);
    expect(shown.text().length).toBeGreaterThan(`${T3_WORDS.name}${T3_WORDS.line}`.length);
  });

  it("#48: on and gone from the computer it is still there to turn off, and then goes", async () => {
    const shown = await row({ found: false }, { t3Code: true });
    expect(shown.on()).toBe(true);
    await shown.press();
    expect(shown.text()).toBe("");
    expect(shown.missingOn()).toBe("Studio");
  });

  it("#8542: returning after getting T3 Code shows the switch without turning it on", async () => {
    const app = new EventTarget();
    vi.stubGlobal("window", app);
    const result = { found: false };
    const shown = await row(result);
    expect(shown.missingOn()).toBe("Studio");
    result.found = true;
    await act(async () => {
      app.dispatchEvent(new Event("focus"));
      app.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(shown.looks()).toBe(2);
    expect(shown.missingOn()).toBeNull();
    expect(shown.on()).toBe(false);
    expect(shown.sent()).toEqual([]);
  });

  it("#48: not found and off it has no row, and is named for Add an app", async () => {
    const shown = await row({ found: false });
    expect(shown.text()).toBe("");
    expect(shown.missingOn()).toBe("Studio");
    expect(T3_WORDS.install("Studio")).toBe("Clawtrate couldn’t find T3 Code on Studio.");
  });

  it("#48: on a device that may not turn it, it says how it stands and the engine's reason, with no switch", async () => {
    const why = "Only the owner can turn this on or off.";
    const shown = await row({ found: true, why }, { t3Code: true });
    expect(shown.on()).toBeUndefined();
    expect(shown.text()).toBe(`${T3_WORDS.name}${why}${T3_WORDS.on}`);
  });

  it("#48: marked as the owner's while the page is open, the device's row has its switch", async () => {
    const why = "Only the owner can turn this on or off.";
    const shown = await row({ found: true, why });
    expect(shown.on()).toBeUndefined();
    await shown.marked({ found: true });
    expect(shown.on()).toBe(false);
    expect(shown.text()).toBe(`${T3_WORDS.name}${T3_WORDS.line}`);
  });

  const WHY = "Only the owner can turn this on or off.";
  const OFFERED: OwnMark = { kind: "offered", by: "terminal" };

  it("#9081: T3 Code follows the last app closing and reopening with the row in view", async () => {
    const shown = await row({ found: true, why: WHY }, {}, undefined, on("this Mac"), OFFERED);
    expect(shown.marks()).toHaveLength(1);
    await shown.available(false);
    expect(shown.marks()).toHaveLength(0);
    expect(shown.text()).toContain("No device can be marked as yours on Studio yet.");
    await shown.available(true);
    expect(shown.asksMark()).toBe(2);
    expect(shown.marks()).toHaveLength(1);
  });

  it("#9081: T3 Code keeps the owner reminder and explains when no device can be marked", async () => {
    const shown = await row({ found: true, why: WHY }, {}, undefined, {
      ...on("this Mac"),
      noDeviceMark: true,
    });
    expect(shown.text()).toBe(
      `${T3_WORDS.name}${WHY} No device can be marked as yours on Studio yet.${T3_WORDS.off}`,
    );
    expect(shown.marks()).toEqual([]);
  });

  it("#4146: on a device that can be marked as the owner's, the row says so and Mark as yours opens that computer's own row", async () => {
    for (const here of ["this Mac", "this PC"]) {
      const shown = await row({ found: true, why: WHY }, {}, undefined, on(here), OFFERED);
      expect(shown.text()).toBe(
        `${T3_WORDS.name}${WHY} If that's you, mark ${here} as yours first.Mark as yours${T3_WORDS.off}`,
      );
      const [button, ...more] = shown.marks();
      expect(more).toEqual([]);
      expect(button!.props["aria-label"]).toBe(`Mark ${here} as yours`);
      (button!.props.onClick as () => void)();
      expect(shown.opens).toEqual([["gateway", false, "own-mark-from-connections"]]);
      expect(shown.sent()).toEqual([]);
      await act(() => opened!.unmount());
    }
  });

  it("#4146: where this device can't be marked, or already is, the row stays as it was, with nothing to press", async () => {
    for (const kind of ["none", "mine", "unconfirmable", "not-administrator"] as const) {
      const shown = await row({ found: true, why: WHY }, {}, undefined, on("this Mac"), { kind });
      expect(shown.asksMark()).toBe(1);
      expect(shown.text()).toBe(`${T3_WORDS.name}${WHY}${T3_WORDS.off}`);
      expect(shown.marks()).toEqual([]);
      await act(() => opened!.unmount());
    }
  });

  it("#4146: gone to another computer, the row offers nothing until that one has answered", async () => {
    const shown = await row({ found: true, why: WHY }, {}, undefined, on("this Mac"), OFFERED);
    expect(shown.marks()).toHaveLength(1);
    await shown.goes(new Promise(() => {}));
    expect(shown.asksMark()).toBe(2);
    expect(shown.text()).toBe(`${T3_WORDS.name}${WHY}${T3_WORDS.off}`);
    expect(shown.marks()).toEqual([]);
  });

  it("#4146: once it is marked, the row has its switch and no Mark as yours; a device that may turn it never asks", async () => {
    const shown = await row({ found: true, why: WHY }, {}, undefined, on("this Mac"), OFFERED);
    expect(shown.marks()).toHaveLength(1);
    await shown.marked({ found: true });
    expect(shown.on()).toBe(false);
    expect(shown.marks()).toEqual([]);
    expect(shown.text()).toBe(`${T3_WORDS.name}${T3_WORDS.line}`);
    await act(() => opened!.unmount());
    expect((await row({ found: true }, {}, undefined, {}, OFFERED)).asksMark()).toBe(0);
  });

  it("#48: a device that may only read asks the engine nothing and has no row", async () => {
    const reads = await row({ found: true }, { t3Code: true }, undefined, { canOperate: false });
    expect(reads.looks()).toBe(0);
    expect(reads.text()).toBe("");
    await act(() => opened!.unmount());
    expect((await row({ found: true })).looks()).toBe(1);
  });

  it("#48: with an engine that says nothing of T3 Code there is no row and nothing to add", async () => {
    const shown = await row(null);
    expect(shown.text()).toBe("");
    expect(shown.missingOn()).toBeNull();
  });
});
