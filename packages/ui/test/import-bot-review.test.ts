// Import a bot's review, while what the file's model is checked against changes under it.
import {
  initialAccountsState,
  initialState,
  JOB_TOO_LONG,
  writeBotFile,
  type AccountsState,
  type ClawtrateBridge,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { setAgentsPageHandler } from "../src/setup/agents-page.ts";
import { ImportBot } from "../src/bots/ImportBot.tsx";
import { forgetSheets } from "../src/kept-sheets.ts";
import { act, create, type Instance, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => void vi.stubGlobal("innerHeight", 900));

const account = (id: string, startsHere: boolean): GatewayAccount => ({
  ...{ id, provider: "codex", label: id, type: null, status: "ok", expiresAt: null },
  ...{ kind: "subscription", made: null, keptBy: null, logoutSupported: false },
  ...(startsHere && { startsHere }),
});

async function fileReview() {
  const read = { gatewayId: "gw", target: 1, connectedAt: 1 };
  const connection = {
    ...{ ...initialState.connection, ...read, status: "connected" as const },
    ...{ engine: true as const, computer: "this Mac", canOperate: true, canManage: true },
  };
  const first: AccountsState = {
    ...{ ...initialAccountsState, status: "ready", modelsStatus: "ready", readOn: read },
    accounts: [account("codex:codex", true), account("codex:w", false)],
  };
  const asked: unknown[] = [];
  const answers = ["unlisted", "listed", "unlisted"];
  const now = { ...initialState, connection, engineAgents: [{ agent: "codex" }] };
  const bridge = {
    getState: () => now,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: { type: string }) => {
      asked.push(command);
      return { model: answers[asked.length - 1], effort: "none", defaultModel: "Codex picks" };
    },
  } as unknown as ClawtrateBridge;
  const drawn = (accounts: AccountsState) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(ImportBot, { connection, accounts, onClose: () => {} }),
    });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(drawn(first), { createNodeMock: () => null });
  });
  const lines = () =>
    tree.root.findAll((node) => node.type === "li").map((node) => node.props.children);
  const file = writeBotFile({
    ...{ writtenBy: null, name: "Wren", label: null, picture: null, model: "codex/gpt-c" },
    ...{ effort: null, job: "Keeps my list.", instructions: {} },
  });
  const input = tree.root.findAll(
    (node) => node.type === "input" && node.props.type === "file",
  )[0]!;
  await act(async () => {
    const picked = new File([new Uint8Array(file)], "wren.json");
    (input.props.onChange as (event: unknown) => void)({ target: { files: [picked], value: "" } });
  });
  // The file is read first; the review is drawn, and asks, only as an act ends.
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(asked).toHaveLength(1);
  });
  return { tree, now, connection, lines, drawn, first, asked };
}

it("#8548: a file review opens setup for its own agent and rechecks access at the press", async () => {
  const { tree, now, connection } = await fileReview();
  const setup = tree.root.findAll(
    (node) => node.type === "button" && textOf(node) === "Set up Codex",
  )[0]!;
  const open = vi.fn();
  const forget = setAgentsPageHandler(open);
  try {
    (setup.props.onClick as () => void)();
    expect(open).toHaveBeenCalledWith("codex", null);
    now.connection = { ...connection, canManage: false };
    (setup.props.onClick as () => void)();
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    forget();
  }
});

it("#4240: the review checks the file's model again when new bots start on another subscription", async () => {
  const { tree, lines, drawn, first, asked } = await fileReview();
  expect(JSON.stringify(lines())).toContain("Not available here, left out");
  // Drawn again with nothing of it changed: not asked again.
  await act(async () => tree.update(drawn({ ...first })));
  expect(asked).toHaveLength(1);
  const moved = [account("codex:codex", false), account("codex:w", true)];
  await act(async () => tree.update(drawn({ ...first, accounts: moved })));
  expect(asked).toHaveLength(2);
  expect(JSON.stringify(lines())).toContain("Will be written");
});

it("a bot from a file whose agent can't ask before changes yet says so, and Add Bot waits until the person gives it full access", async () => {
  const read = { gatewayId: "gw", target: 1, connectedAt: 1 };
  const connection = {
    ...{ ...initialState.connection, ...read, status: "connected" as const },
    ...{ engine: true as const, computer: "PC", canOperate: true, canManage: true },
  };
  const invoked: { type: string }[] = [];
  const drawnOn = async (cant: boolean) => {
    // Each its own dialog: what the one before was left with is no part of it.
    forgetSheets("gw");
    const opencode = { ...account("opencode:opencode", true), provider: "opencode" };
    const accounts: AccountsState = {
      ...{ ...initialAccountsState, status: "ready", modelsStatus: "ready", readOn: read },
      accounts: [{ ...opencode, ...(cant && { asksNotYet: true as const }) }],
    };
    const runsOn = { agent: "opencode", model: null, effort: null };
    const bridge = {
      getState: () => initialState,
      subscribe: () => () => {},
      send: async () => {},
      attach: async () => ({ id: "file-1" }),
      invoke: async (command: { type: string }) => {
        if (command.type === "importBot") {
          invoked.push(command);
          return { kind: "not-sent", message: "Not now.", why: "unsent" };
        }
        return { model: "none", effort: "none", defaultModel: null, runsOn };
      },
    } as unknown as ClawtrateBridge;
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      const drawn = createElement(ImportBot, { connection, accounts, onClose: () => {} });
      tree = create(createElement(BridgeProvider, { bridge, children: drawn }), {
        createNodeMock: () => null,
      });
    });
    const file = writeBotFile({
      ...{ writtenBy: null, name: "Wren", label: null, picture: null, model: null },
      ...{ effort: null, job: "Keeps my list.", instructions: {} },
    });
    const input = tree.root.findAll(({ type, props }) => type === "input" && props.type === "file");
    await act(async () => {
      const picked = new File([new Uint8Array(file)], "wren.json");
      const event = { target: { files: [picked], value: "" } };
      (input[0]!.props.onChange as (event: unknown) => void)(event);
    });
    const button = (is: Record<string, unknown>) =>
      tree.root.findAllByProps(is).find(({ type }) => type === "button");
    const add = () => button({ "data-testid": "import-add" })!;
    const choice = (name: string) => button({ role: "radio", "aria-label": name });
    const says = () =>
      tree.root
        .findAll(({ type }) => type === "h4" || type === "p")
        .map(textOf)
        .join(" ");
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(add()?.props.disabled).toBe(cant);
      expect(choice("Ask me first") !== undefined).toBe(cant);
    });
    const press = async (of: Instance) => act(async () => (of.props.onClick as () => void)());
    return { add, choice, says, press };
  };

  const at = await drawnOn(true);
  const fact = "Asking before changes doesn't work with OpenCode on Windows yet.";
  expect(at.says()).toContain(`${fact} To add Wren here, give it full access.`);
  expect(at.add().props.disabled).toBe(true);
  expect(at.choice("Ask me first")!.props.disabled).toBe(true);
  await at.press(at.choice("Let it work without asking")!);
  expect(at.says()).not.toContain("To add Wren here");
  expect(at.says()).toContain(fact);
  expect(at.add().props.disabled).toBe(false);
  await at.press(at.add());
  await vi.waitFor(() => expect(invoked).toMatchObject([{ name: "Wren", permissions: "full" }]));

  // Where it can ask, there is nothing to choose, and nothing is sent of it.
  const can = await drawnOn(false);
  expect(can.says()).not.toContain("Ask before changes");
  await can.press(can.add());
  await vi.waitFor(() => expect(invoked).toHaveLength(2));
  expect(invoked[1]).not.toHaveProperty("permissions");
});

it("#8490: the import review keeps all of a job that is too long and says so, and Add Bot waits until it fits", async () => {
  const read = { gatewayId: "gw", target: 1, connectedAt: 1 };
  const connection = {
    ...{ ...initialState.connection, ...read, status: "connected" as const },
    ...{ engine: true as const, computer: "PC", canOperate: true, canManage: true },
  };
  const accounts: AccountsState = {
    ...{ ...initialAccountsState, status: "ready", modelsStatus: "ready", readOn: read },
    accounts: [account("codex:codex", true)],
  };
  const jobs: unknown[] = [];
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
    send: async () => {},
    attach: async () => ({ id: "file-1" }),
    invoke: async (command: { type: string; job?: string }) => {
      if (command.type === "importBot") {
        jobs.push(command.job);
        return { kind: "not-sent", message: "Not now.", why: "unsent" };
      }
      const runsOn = { agent: "codex", model: null, effort: null };
      return { model: "none", effort: "none", defaultModel: null, runsOn };
    },
  } as unknown as ClawtrateBridge;
  forgetSheets("gw");
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    const drawn = createElement(ImportBot, { connection, accounts, onClose: () => {} });
    tree = create(createElement(BridgeProvider, { bridge, children: drawn }), {
      createNodeMock: () => null,
    });
  });
  const long = `${"Keeps my list. ".repeat(40)}Never the shop's.`;
  const file = writeBotFile({
    ...{ writtenBy: null, name: "Wren", label: null, picture: null, model: null },
    ...{ effort: null, job: null, instructions: {} },
  });
  const input = tree.root.findAll(({ type, props }) => type === "input" && props.type === "file");
  await act(async () => {
    const picked = new File([new Uint8Array(file)], "wren.json");
    const event = { target: { files: [picked], value: "" } };
    (input[0]!.props.onChange as (event: unknown) => void)(event);
  });
  const field = () => tree.root.findAll(({ type }) => type === "textarea")[0]!;
  const alerts = () =>
    tree.root.findAll(({ type, props }) => type === "p" && props.role === "alert").map(textOf);
  const add = () =>
    act(async () =>
      (
        tree.root.findAll(
          ({ type, props }) => type === "button" && props["data-testid"] === "import-add",
        )[0]!.props.onClick as () => void
      )(),
    );
  const type = (value: string) =>
    act(async () => (field().props.onChange as (event: unknown) => void)({ target: { value } }));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(field()).toBeDefined();
  });
  await type(long);
  expect(alerts()).toEqual([JOB_TOO_LONG]);
  expect(field().props.value).toBe(long);
  await add();
  expect(jobs).toEqual([]);
  await type("Keeps my list.");
  expect(alerts()).toEqual([]);
  await add();
  expect(jobs).toEqual(["Keeps my list."]);
});
