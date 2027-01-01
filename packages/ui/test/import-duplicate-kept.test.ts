// What was typed in Import a bot and in Duplicate outlives a dropped connection and another computer
// (#7150): the form stays, waits while the app is elsewhere, and goes on once its engine is back.
// Every name is made up.
import {
  initialAccountsState,
  initialState,
  MAX_BOT_FILE_INSTRUCTION_BYTES,
  readBotFile,
  writeBotFile,
  type AccountsState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ConnectionState,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { DuplicateBot } from "../src/bots/DuplicateBot.tsx";
import { ImportBot } from "../src/bots/ImportBot.tsx";
import { ExportBot } from "../src/bots/ExportBot.tsx";
import { forgetSheets } from "../src/kept-sheets.ts";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
const drawn: Renderer[] = [];
const leaveAll = () => act(async () => drawn.splice(0).forEach((tree) => tree.unmount()));
beforeEach(() => void vi.stubGlobal("innerHeight", 900));
afterEach(async () => {
  await leaveAll();
  for (const engine of ["e1", "e2"]) forgetSheets(engine);
  vi.unstubAllGlobals();
});

const on = (over: Partial<ConnectionState> = {}): ConnectionState => ({
  ...{ ...initialState.connection, gatewayId: "e1", target: 1, connectedAt: 1 },
  ...{ status: "connected", engine: true, computer: "studio" },
  ...{ canOperate: true, canManage: true },
  ...over,
});
const SOURCE = { gatewayId: "e1", createdAt: 100, botSequence: 4 };
const DROPPED = on({ status: "reconnecting", gatewayId: null, canManage: false });
const BACK = on({ connectedAt: 5, target: 2 });
const OTHER = on({ gatewayId: "e2", connectedAt: 3, target: 3, computer: "attic" });
const NOTE =
  "Clawtrate is now connected to another computer. What you typed stays here. Go back to studio to finish.";

async function show(
  which: "import" | "duplicate",
  start = on(),
  partial?: "made" | "removed",
  others: string[] = [],
) {
  let connection = start;
  const sent: BridgeCommand[] = [];
  const closed: (string | null)[] = [];
  const stamp = () => ({
    ...{ gatewayId: connection.gatewayId, target: connection.target },
    connectedAt: connection.connectedAt,
  });
  const accounts: AccountsState = {
    ...{ ...initialAccountsState, status: "ready", modelsStatus: "ready", readOn: stamp() },
  };
  const bots = [{ id: "wren", createdAt: 1, botSequence: 5 }];
  const bridge = {
    getState: () => ({ ...initialState, connection, bots }),
    subscribe: () => () => {},
    send: async () => {},
    attach: async () => ({ id: "file-1" }),
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      if (partial && command.type === "importBot")
        return { kind: "made", plan: { botId: "wren", name: "Wren" }, notAdded: ["trip.txt"] };
      if (command.type === "readBotMade") return { kind: partial, botId: "wren" };
      if (command.type === "readBotCopy") return { name: "Wren", stamp: stamp() };
      if (command.type === "checkBotImport")
        return {
          ...{ model: "none", effort: "none", defaultModel: null },
          runsOn: { agent: "codex", model: null, effort: null },
        };
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const onClose = (open: string | null) => void closed.push(open);
  const page = () =>
    createElement(BridgeProvider, {
      bridge,
      children:
        which === "import"
          ? createElement(ImportBot, { connection, accounts, onClose })
          : createElement(DuplicateBot, {
              ...{
                bot: { id: "wren", name: "Wren", source: SOURCE },
                bots: others.map((name) => ({ id: name, name }) as Bot),
                connection,
                onClose,
              },
            }),
    });
  let tree!: Renderer;
  await act(async () => void (tree = create(page(), { createNodeMock: () => null })));
  drawn.push(tree);
  const all = (id: string) =>
    tree.root.findAll(({ type, props }) => typeof type === "string" && props["data-testid"] === id);
  const call = (id: string, handler: string, event: object = {}) =>
    act(async () => {
      expect(all(id), id).toHaveLength(1);
      (all(id)[0]!.props[handler] as (event: object) => void)(event);
    });
  return {
    ...{ sent, closed, all, call },
    value: (id: string) => all(id)[0]?.props.value,
    type: (id: string, value: string) => call(id, "onChange", { target: { value } }),
    press: (id: string) => call(id, "onClick"),
    cancel: () =>
      act(async () => {
        const [button] = tree.root.findAll(
          (node) => node.type === "button" && textOf(node) === "Cancel",
        );
        (button!.props.onClick as () => void)();
      }),
    off: (id: string) => all(id)[0]?.props.disabled,
    text: () =>
      tree.root
        .findAll(({ type }) => type === "p")
        .map(textOf)
        .join("\n"),
    now: (next: ConnectionState) =>
      act(async () => {
        connection = next;
        tree.update(page());
      }),
    /** A bot's file is chosen, and its review is there. */
    choose: async () => {
      const file = writeBotFile({
        ...{ writtenBy: null, name: "Wren", label: null, picture: null, model: null },
        ...{ effort: null, job: "Keeps my list.", instructions: {} },
        ...(partial && { references: [{ name: "trip.txt", text: "Garden." }] }),
      });
      const picked = new File([new Uint8Array(file)], "wren.json");
      await call("import-input", "onChange", { target: { files: [picked], value: "" } });
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(all("import-add")[0]?.props.disabled).toBe(false);
      });
    },
  };
}
it("#7255: Import a bot says that a folder dropped on it is a folder, or that a file may have moved", async () => {
  const page = await show("import");
  const unread = (name: string) =>
    Object.assign(new File([], name), {
      arrayBuffer: async () => {
        throw new DOMException("The requested file could not be read.", "NotReadableError");
      },
    });
  const drop = (name: string, isDirectory: boolean) =>
    page.call("import-drop", "onDrop", {
      preventDefault() {},
      dataTransfer: {
        files: [unread(name)],
        items: [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory }) }],
      },
    });
  await drop("Beds", true);
  expect(page.text()).toContain("It is a folder. Nothing in it was used.");
  await drop("wren.json", false);
  expect(page.text()).toContain("It may have moved. Nothing in it was used.");
  expect(page.text()).not.toContain("The requested file");
  await page.choose();
});

it("#7248: Duplicate keeps the original bot when the same engine reconnects", async () => {
  const page = await show("duplicate");
  await page.type("copy-name", "Fern");
  await page.now(BACK);
  await act(async () => {});
  expect(page.off("copy-send")).toBe(false);
  await page.press("copy-send");
  const sent = page.sent.filter((command) => command.type === "duplicateBot");
  expect(sent).toMatchObject([{ botId: "wren", source: SOURCE }]);
});

it("#9464: Duplicate offers a second copy a name no bot has, and sends it", async () => {
  const page = await show("duplicate", on(), undefined, ["Wren", "Wren copy"]);
  await act(async () => {});
  expect(page.value("copy-name")).toBe("Wren copy 2");
  await page.press("copy-send");
  expect(page.sent).toContainEqual(
    expect.objectContaining({ type: "duplicateBot", name: "Wren copy 2" }),
  );
});

async function reviewedExport(replaced: boolean) {
  let instruction = "Draft.";
  const save = vi.fn(async (_file: { data: ArrayBuffer }) => ({ status: "cancelled" }));
  const sent: BridgeCommand[] = [];
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
    save,
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      if (command.type === "checkBotReferences") {
        if (replaced)
          throw new Error("This bot was replaced. Close this window and choose the bot again.");
        return { files: [] };
      }
      if (instruction.length > MAX_BOT_FILE_INSTRUCTION_BYTES)
        throw new Error("Instruction file too large.");
      return {
        botId: "wren",
        name: "Wren",
        label: null,
        picture: null,
        model: null,
        account: null,
        effort: null,
        job: "Keeps my list.",
        files: {
          "AGENTS.md": { state: "present", text: instruction, lines: 1 },
          "SOUL.md": { state: "missing" },
        },
        references: [],
      };
    },
  } as unknown as ClawtrateBridge;
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ExportBot, {
          bot: { id: "wren", name: "Wren", source: SOURCE },
          accounts: [],
          version: "1",
          onClose: () => {},
        }),
      }),
      { createNodeMock: () => null },
    );
  });
  drawn.push(tree);
  const checks = tree.root
    .findAllByProps({ "data-testid": "export-files" })[0]!
    .findAll((node) => node.type === "input");
  expect(checks[0]?.props.checked).toBe(false);
  expect(checks[0]?.props.disabled).toBe(false);
  instruction = "x".repeat(MAX_BOT_FILE_INSTRUCTION_BYTES + 1);
  await act(async () => {
    const [button] = tree.root.findAllByProps({ "data-testid": "export-save" });
    (button!.props.onClick as () => void)();
  });
  return { save, sent, tree };
}

it("#7248: Save keeps the reviewed export when an unselected instruction has grown too large", async () => {
  const { save, sent } = await reviewedExport(false);
  expect(save).toHaveBeenCalledTimes(1);
  const read = readBotFile(new Uint8Array(save.mock.calls[0]![0].data));
  expect(read).toMatchObject({
    ok: true,
    file: { name: "Wren", job: "Keeps my list.", instructions: {} },
  });
  if (read.ok) expect(Object.keys(read.file.instructions)).toEqual([]);
  expect(sent).toMatchObject([
    { type: "readBotExport", source: SOURCE },
    { type: "checkBotReferences", names: [], source: SOURCE },
  ]);
});

it("#7248: Export checks the original bot before opening the save dialog", async () => {
  const { save, sent, tree } = await reviewedExport(true);
  expect(save).not.toHaveBeenCalled();
  expect(sent).toMatchObject([
    { type: "readBotExport", source: SOURCE },
    { type: "checkBotReferences", names: [], source: SOURCE },
  ]);
  expect(
    tree.root
      .findAll(({ type }) => type === "p")
      .map(textOf)
      .join(" "),
  ).toContain("choose the bot again");
});

type Shown = Awaited<ReturnType<typeof show>>;

it.each(["made", "removed", "elsewhere"] as const)(
  "#7247: Open checks the partial import again when the result is %s",
  async (result) => {
    const page = await show(
      "import",
      on({ importFileTarget: true }),
      result === "made" ? "made" : "removed",
    );
    await page.choose();
    await page.press("import-add");
    expect(page.text()).toContain("Knowledge page");
    if (result === "elsewhere") await page.now(OTHER);
    else {
      await page.press("import-open");
      const made = page.sent.find((command) => command.type === "importBot");
      expect(page.sent.at(-1)).toMatchObject({
        type: "readBotMade",
        commandId: made?.commandId,
        stamp: { gatewayId: "e1" },
      });
    }
    if (result === "made") expect(page.closed).toEqual(["wren"]);
    else {
      expect(page.closed).toEqual([]);
      expect(page.text()).toContain("trip.txt");
      expect(page.text()).not.toContain("Knowledge page");
      expect(page.all("import-open")).toHaveLength(0);
    }
  },
);

const JOB = "Waters the beds. Asks before it goes near the roses.";
/** Each dialog with something typed in it, what holds that, and its button. */
const FORMS = {
  import: {
    fill: async (page: Shown) => {
      await page.choose();
      await page.type("import-name", "Fern");
      await page.type("import-job", JOB);
    },
    typed: { "import-name": "Fern", "import-job": JOB },
    ...{ send: "import-add", note: "import-elsewhere", command: "importBot" },
    pressed: { name: "Fern", job: JOB },
  },
  duplicate: {
    fill: (page: Shown) => page.type("copy-name", "Fern"),
    typed: { "copy-name": "Fern" },
    ...{ send: "copy-send", note: "copy-elsewhere", command: "duplicateBot" },
    pressed: { name: "Fern", botId: "wren" },
  },
} as const;

describe.each(["import", "duplicate"] as const)("%s", (which) => {
  const { command, fill, note, pressed, send, typed } = FORMS[which];
  const holds = (page: Shown) => {
    for (const [id, value] of Object.entries(typed)) expect(page.value(id), id).toBe(value);
  };

  it("#7150: a connection that drops and comes back leaves the form as it was, and it is sent on the new one", async () => {
    const page = await show(which);
    await fill(page);
    expect(page.off(send)).toBe(false);
    await page.now(DROPPED);
    holds(page);
    expect(page.off(send)).toBe(true);
    await page.now(BACK);
    await act(async () => {});
    holds(page);
    expect(page.all(note)).toHaveLength(0);
    expect(page.off(send)).toBe(false);
    await page.press(send);
    await vi.waitFor(() =>
      expect(page.sent.filter(({ type }) => type === command)).toMatchObject([
        { ...pressed, stamp: { gatewayId: "e1", target: 2 } },
      ]),
    );
  });

  it("#7150: on another computer the form waits under a note and sends nothing, and goes on once its own is back", async () => {
    const page = await show(which);
    await fill(page);
    await page.now(OTHER);
    holds(page);
    expect(page.text()).toContain(NOTE);
    expect(page.off(send)).toBe(true);
    await page.now(BACK);
    await act(async () => {});
    holds(page);
    expect(page.text()).not.toContain(NOTE);
    expect(page.off(send)).toBe(false);
    expect(page.sent.filter(({ type }) => type === command)).toEqual([]);
  });

  it("#7150: closed by something else, the form is there again on its own engine alone, until it is cancelled", async () => {
    await fill(await show(which));
    await leaveAll();
    const other = await show(which, OTHER);
    for (const id of Object.keys(typed)) expect(other.value(id)).not.toBe(typed[id as never]);
    await other.cancel();
    await leaveAll();
    const back = await show(which, BACK);
    await act(async () => {});
    holds(back);
    expect(back.off(send)).toBe(false);
    await back.cancel();
    expect(back.closed).toEqual([null]);
    await leaveAll();
    const again = await show(which);
    for (const id of Object.keys(typed)) expect(again.value(id)).not.toBe(typed[id as never]);
  });

  it("#7150: nothing of a form is kept once it was sent", async () => {
    const page = await show(which);
    await fill(page);
    await page.press(send);
    await vi.waitFor(() => expect(page.sent.map(({ type }) => type)).toContain(command));
    await leaveAll();
    const again = await show(which);
    for (const id of Object.keys(typed)) expect(again.value(id)).not.toBe(typed[id as never]);
  });
});

it("#7150: with nothing typed yet, Import a bot still says that it is for another computer", async () => {
  const page = await show("import");
  await page.now(OTHER);
  expect(page.all("import-elsewhere")).toHaveLength(1);
  expect(page.all("import-input")).toHaveLength(0);
});
