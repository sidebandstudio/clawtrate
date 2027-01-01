// The saved skill page with two subscriptions to the same program. The engine can finish a
// question even after a stop or a change of computer. Only the page that asked may show it.
import { initialState, type BridgeCommand, type ClawtrateBridge } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { BotSettings } from "../src/bots/BotSettings.tsx";
import { requestBotSettings } from "../src/bots/settings-request.ts";
import { SkillPage } from "../src/bots/BotSkills.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, type Instance } from "./rail-harness.ts";

setUpRailWorld();

function view(target: number, id: string) {
  const stamp = { gatewayId: "computer", target, connectedAt: 10 };
  const bot = {
    id,
    name: "Ada",
    model: null,
    emoji: null,
    avatarUrl: null,
    theme: null,
    isDefault: false,
  };
  const agent = "codex";
  const model = {
    id: "small",
    name: "Small",
    isDefault: true,
    efforts: [],
    defaultEffort: null,
    fast: false,
  };
  return foldAccounts(
    {
      ...initialState,
      bots: [bot],
      connection: {
        ...initialState.connection,
        ...stamp,
        status: "connected",
        engine: true,
        canOperate: true,
        canManage: true,
        skillSamples: true,
        pairingId: "first",
      },
    },
    {
      bots: [
        { ...bot, agent, subscription: "garden", effort: null, status: "ready", createdAt: 1 },
      ],
      tasks: [],
      subscriptions: [
        { agent, id: "codex", name: "Codex", isDefault: true, limits: null, out: null },
        { agent, id: "garden", name: "Garden", isDefault: false, limits: null, out: null },
      ],
      agents: [{ agent, state: "ready", modelsListed: true, models: [model] }],
    } as unknown as Parameters<typeof foldAccounts>[1],
    stamp,
    10,
  );
}

const words = (node: Instance | string): string =>
  typeof node === "string"
    ? node
    : (node as unknown as { children: (Instance | string)[] }).children.map(words).join("");

const TRY = "Try on a sample";
async function open(subscriptions = ["codex", "garden"], settings = false) {
  vi.stubGlobal("cancelAnimationFrame", () => {});
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  let state = view(1, "ada");
  let skill = "orders";
  let visible = true;
  const saved = {
    description: "Filter orders",
    text: "Flag orders over $50.",
    hash: "first",
    made: "folder",
    editable: true,
  };
  let reading: Promise<void> | undefined;
  const calls: BridgeCommand[] = [];
  const answers: ((end: { answer: string }) => void)[] = [];
  const bridge = {
    info: { kind: "desktop", version: "test" },
    send: async () => {},
    getState: () => state,
    subscribe: () => () => {},
    async invoke(command: BridgeCommand) {
      calls.push(command);
      switch (command.type) {
        case "listAskableSubscriptions":
          return { subscriptions };
        case "readBotSkill":
          if (reading) await reading;
          return { ...saved, name: command.name };
        case "listBotSkills":
          return { own: [{ name: skill }], agent: [] };
        case "saveBotSkill":
          saved.text = command.text;
          saved.hash = "second";
          return;
        case "askAgent":
          return new Promise((resolve) => answers.push(resolve));
        case "stopAskingAgent":
          return;
        default:
          throw new Error(command.type);
      }
    },
  } as unknown as ClawtrateBridge;
  const draw = () =>
    createElement(BridgeProvider, {
      bridge,
      children: settings
        ? createElement(BotSettings, {
            bot: state.bots[0]!,
            bots: state.bots,
            accounts: state.accounts,
            tasks: [],
            transcripts: {},
            connection: state.connection,
            visible,
            announce: () => {},
          })
        : createElement(SkillPage, {
            botId: state.bots[0]!.id,
            name: "Ada",
            agent: "Codex",
            skill,
            unused: false,
            admin: state.connection.canManage,
            visible,
            connection: state.connection,
            announce: () => {},
            onBack: () => {},
            onRemoved: () => {},
          }),
    });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    if (settings) requestBotSettings("ada", "skill", skill);
    tree = create(draw());
  });
  onTestFinished(() => act(() => tree.unmount()));
  const button = (label: string) =>
    tree.root.findAll(
      (node) =>
        node.type === "button" && (words(node) === label || node.props["aria-label"] === label),
    )[0];
  const type = (index: number, value: string) =>
    act(async () => {
      const field = tree.root.findAll((node) => node.type === "textarea")[index]!;
      (field.props.onChange as (event: unknown) => void)({ target: { value } });
    });
  return {
    calls,
    status: () => tree.root.findAllByProps({ role: "status" }).map(words),
    show: (show: boolean, canManage = true, skillSamples = true) =>
      act(async () => {
        visible = show;
        state = { ...state, connection: { ...state.connection, canManage, skillSamples } };
        tree.update(draw());
      }),
    holdRead: (until: Promise<void>) => {
      reading = until;
    },
    saved,
    button,
    text: () => words(tree.root),
    sample: () => type(1, "$49, $50, $51"),
    instructions: (text: string) => type(0, text),
    press: (label: string) =>
      act(async () => {
        expect(button(label)!.props.disabled).not.toBe(true);
        (button(label)!.props.onClick as () => void)();
      }),
    answer: (answer: string) =>
      act(async () => {
        answers.shift()!({ answer });
      }),
    value: () => tree.root.findAll((node) => node.type === "textarea")[1]?.props.value,
    connect: (online: boolean, pairingId = "first") =>
      act(async () => {
        const connectedAt = online ? 20 : null;
        state = {
          ...state,
          connection: {
            ...state.connection,
            pairingId,
            connectedAt,
            hello: online ? 2 : 1,
            status: online ? "connected" : "reconnecting",
          },
          accounts: {
            ...state.accounts,
            readOn: { gatewayId: "computer", target: 1, connectedAt },
          },
        };
        tree.update(draw());
      }),
    change: (target: number, bot: string, name: string) =>
      act(async () => {
        state = view(target, bot);
        skill = name;
        if (settings) requestBotSettings(bot, "skill", skill);
        tree.update(draw());
      }),
  };
}

it("#94: trying the saved edit uses the bot's own named subscription and starts no chat or task", async () => {
  const page = await open();
  expect(page.text()).toContain("Codex · Garden · Small");
  await page.sample();
  await page.instructions("Flag orders of at least $50.");
  expect(page.button(TRY)!.props.disabled).toBe(true);
  expect(page.text()).toContain("Save your changes to try this skill.");
  await page.press("Save");
  page.calls.length = 0;
  await page.press(TRY);
  expect(page.calls.map((each) => each.type)).toEqual(["readBotSkill", "askAgent"]);
  expect(page.calls[1]).toMatchObject({ subscription: "garden", model: "small" });
  const prompt = (page.calls[1] as Extract<BridgeCommand, { type: "askAgent" }>).prompt;
  expect(prompt).toContain("Flag orders of at least $50.");
  expect(prompt).toContain("$49, $50, $51");
  await page.answer("$50 and $51");
  expect(page.text()).toContain("$50 and $51");
  expect(page.text()).toContain(
    "The model answered. The bot's own files and scripts weren't used.",
  );
  expect(page.status()).toEqual(["The model answered."]);
  expect(page.calls).toHaveLength(2);
});

it("#8097: the sample names the model that received it and confirms the answer", async () => {
  const page = await open();
  await page.sample();
  await page.press(TRY);
  await page.answer("Try this.");
  expect(page.text()).toContain("Your skill and sample go to Codex · Garden · Small.");
  expect(page.status()).toEqual(["The model answered."]);
  expect(page.text()).not.toContain("Nothing was opened or sent.");
});

it("#94: no sample is offered when only another subscription can answer", async () => {
  const page = await open(["codex"]);
  expect(page.button(TRY)).toBeUndefined();
  expect(page.text()).not.toContain("Sample");
});

it("#94: a skill replaced under the same name cannot be tried from the old page", async () => {
  const page = await open();
  await page.sample();
  page.saved.made = "another folder";
  await page.press(TRY);
  expect(page.text()).toContain("This skill changed.");
  expect(page.calls.some((each) => each.type === "askAgent")).toBe(false);
});

it("#94: cancelling during the skill check leaves other questions alone", async () => {
  const page = await open();
  const read = Promise.withResolvers<void>();
  page.holdRead(read.promise);
  await page.sample();
  page.calls.length = 0;
  await page.press(TRY);
  await page.press("Cancel");
  await act(async () => {
    read.resolve();
  });
  expect(page.calls.map((each) => each.type)).toEqual(["readBotSkill"]);
  expect(page.button(TRY)!.props.disabled).toBe(false);
});

it("#94: cancelling stops the question and its late answer cannot replace the next one", async () => {
  const page = await open();
  await page.sample();
  await page.press(TRY);
  await page.press("Cancel");
  expect(page.calls.at(-1)?.type).toBe("stopAskingAgent");
  await page.press(TRY);
  await page.answer("Late answer");
  expect(page.text()).not.toContain("Late answer");
  await page.answer("Current answer");
  expect(page.text()).toContain("Current answer");
});

it("#94: a late answer never follows a change of skill, bot or computer", async () => {
  const page = await open(undefined, true);
  for (const [target, bot, skill] of [
    [1, "ada", "totals"],
    [1, "bea", "totals"],
    [2, "bea", "totals"],
  ] as const) {
    await page.sample();
    await page.press(TRY);
    await page.change(target, bot, skill);
    await page.answer("Previous answer");
    expect(page.text()).not.toContain("Previous answer");
    expect(page.button(TRY)!.props.disabled).toBe(true);
  }
  expect(page.calls.filter((call) => call.type === "stopAskingAgent")).toHaveLength(2);
});

it("#94: an older engine or a viewer who cannot change skills gets no sample field", async () => {
  const page = await open();
  await page.show(true, true, false);
  expect(page.button(TRY)).toBeUndefined();
  await page.show(true, false, true);
  expect(page.button(TRY)).toBeUndefined();
});

it("#94: hiding Settings clears the sample and answer and cancels only this page’s question", async () => {
  const page = await open();
  await page.sample();
  await page.press(TRY);
  await page.answer("Private answer");
  await page.show(false);
  await page.show(true);
  expect(page.text()).not.toContain("Private answer");
  expect(page.button(TRY)!.props.disabled).toBe(true);
  await page.sample();
  await page.press(TRY);
  const ask = page.calls.at(-1);
  if (ask?.type !== "askAgent") throw new Error("Missing question");
  expect(ask.sampleId).toBeTruthy();
  await page.show(false);
  expect(page.calls.at(-1)).toEqual({ type: "stopAskingAgent", sampleId: ask.sampleId });
  await page.show(true);
  await page.answer("Hidden answer");
  expect(page.text()).not.toContain("Hidden answer");
  expect(page.button(TRY)!.props.disabled).toBe(true);
});

it("#94: Try and Cancel keep one button and the live status never includes the answer", async () => {
  const page = await open();
  await page.sample();
  const button = page.button(TRY);
  await page.press(TRY);
  expect(page.button("Cancel")).toBe(button);
  expect(page.status()).toEqual(["Trying the sample…"]);
  await page.press("Cancel");
  expect(page.button(TRY)).toBe(button);
  await page.answer("Ignored");
  await page.press(TRY);
  await page.answer("Here is a long answer");
  expect(page.button(TRY)).toBe(button);
  expect(page.status()).toEqual(["The model answered."]);
});

it("#94: Settings keeps the sample across a reconnect but drops stale replies and another pairing’s words", async () => {
  const events = new EventTarget();
  vi.stubGlobal("document", {
    ...document,
    visibilityState: "hidden",
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  });
  const page = await open(undefined, true);
  await page.sample();
  await page.press(TRY);
  await act(() => {
    events.dispatchEvent(new Event("visibilitychange"));
  });
  expect(page.value()).toBe("$49, $50, $51");
  expect(page.button("Cancel")).toBeDefined();
  await page.connect(false);
  expect(page.button(TRY)).toBeUndefined();
  await page.connect(true);
  await page.answer("Old reply");
  expect(page.text()).not.toContain("Old reply");
  expect(page.value()).toBe("$49, $50, $51");
  await page.press(TRY);
  await page.answer("Fresh reply");
  expect(page.text()).toContain("Fresh reply");
  await page.connect(true, "another");
  expect(page.value()).toBe("");
  expect(page.text()).not.toContain("Fresh reply");
});

it("#94: Back asks before dropping a typed sample and Keep editing leaves it intact", async () => {
  const page = await open();
  await page.sample();
  await page.press("Back to settings");
  expect(page.text()).toContain("Discard changes?");
  await page.press("Keep editing");
  expect(page.value()).toBe("$49, $50, $51");
  await page.press("Back to settings");
  await page.press("Discard");
  expect(page.value()).toBe("");
});
