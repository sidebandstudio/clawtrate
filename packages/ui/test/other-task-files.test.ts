// A file of another bot's task, shown in the chat that is open (#7158): in a bot team's chat and in the
// exchange between two bots. Saved and opened from the open chat, as the host saves only from a task the
// page has open, and the Work pane shows only a file of the open one. The real rows, on a host that
// refuses as the desktop app does.
import {
  initialState,
  NOT_OPEN_IN_VIEW,
  type Bot,
  type ChatFile,
  type ClawtrateBridge,
  type OpenChat,
  type TeamItem,
} from "@clawtrate/core";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext } from "../src/cards/context.tsx";
import { MessageFiles } from "../src/cards/MessageFiles.tsx";
import { TeamChatContext } from "../src/team-chat/context.ts";
import { TeamRow } from "../src/team-chat/TeamRows.tsx";
import { artifactBelongs, type ArtifactRequest } from "../src/work/artifact-request.ts";
import { ExchangePage } from "../src/work/ExchangePage.tsx";
import { WorkLinksContext, type WorkLinks } from "../src/work/links.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const LEAD = { id: "lark", name: "Lark", isDefault: false } as Bot;
const REED = { id: "reed", name: "Reed", isDefault: false } as Bot;
/** The chat that is open, and Reed's own task, which isn't. */
const [OPEN, THEIRS] = ["chat", "reeds"];
const connection = {
  ...initialState.connection,
  ...{ status: "connected" as const, engine: true, gatewayId: "one", target: 1, connectedAt: 1 },
};
const state = { ...initialState, connection, bots: [LEAD, REED] };
const file = (id: string, name: string, more: Partial<ChatFile> = {}): ChatFile => ({
  ...{
    artifactId: id,
    name,
    mimeType: "application/zip",
    sizeBytes: 900,
    messageId: "m1",
    ...more,
  },
});

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
});

type Asked = Omit<ArtifactRequest, "nonce" | "openedOn">;
async function draw(row: ReactNode, answer: object = { status: "failed", message: "Not read." }) {
  const saveHanded = vi.fn(async ({ taskId, name }: { taskId: string; name: string }) => {
    if (taskId !== OPEN) throw new Error(NOT_OPEN_IN_VIEW);
    return { status: "saved" as const, name };
  });
  const bridge = {
    ...{ getState: () => state, subscribe: () => () => {}, save: vi.fn(), saveHanded },
    invoke: vi.fn(async () => answer),
  } as unknown as ClawtrateBridge;
  const opened: Asked[] = [];
  const links = {
    ...{ filesOf: () => null, openFile() {}, back: null, goBack() {} },
    openArtifact: (request: Asked) => void opened.push(request),
  } as WorkLinks;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(WorkLinksContext.Provider, { value: links }, row),
      }),
    );
  });
  const press = (label: string | RegExp) =>
    act(async () => {
      const button = tree!.root.findAll(
        ({ type, props }) =>
          type === "button" && String(props["aria-label"] ?? "").match(label) !== null,
      )[0]!;
      (button.props.onClick as (event: object) => void)({ detail: 1 });
    });
  const said = () =>
    tree!.root
      .findAll(({ type, props }) => type === "span" && props.className === "bot-file-note")
      .map((each) => textOf(each));
  return { saveHanded, opened, press, said };
}

/** Reed's answer in the team's chat, with these files. */
function answered(files: ChatFile[]) {
  const ask = { taskKey: THEIRS, botId: "reed", at: 1, runId: null, messageId: null, text: "Go" };
  const part = { kind: "answer", ask, text: "", pictures: [], files, late: false };
  const item = { id: "a1", timestamp: 1, blocks: [], team: part } as unknown as TeamItem;
  const chat = { items: [item] } as unknown as OpenChat;
  const env = { taskKey: OPEN, bot: LEAD, bots: [LEAD, REED], openTask: null };
  const value = {
    ...{ chat, entries: [], taskKey: OPEN, lead: LEAD, botIds: ["lark", "reed"] },
    ...{ goTo() {}, holdPlace() {}, found: null },
  };
  return createElement(
    CardEnvContext.Provider,
    { value: { ...env, runOf: () => undefined } as never },
    createElement(TeamChatContext.Provider, { value }, createElement(TeamRow, { item })),
  );
}
/** A message of Reed's in the exchange, with these files. */
const exchanged = (files: ChatFile[]) =>
  createElement(MessageFiles, {
    ...{ taskKey: THEIRS, openTask: OPEN, files, sender: { id: "reed" }, sentAt: 1 },
  } as ComponentProps<typeof MessageFiles>);

const document = { id: "d1", name: "Prices" };
for (const [where, shown] of [
  ["a bot team's chat", answered],
  ["the exchange between two bots", exchanged],
] as const) {
  it(`#7158: in ${where}, Save on another bot's file saves it`, async () => {
    const at = await draw(shown([file("f1", "prices.zip")]));
    await at.press("Save prices.zip");
    expect(at.said()).toEqual(["Saved."]);
    expect(at.saveHanded.mock.calls[0]![0]).toMatchObject({ taskId: OPEN, fileId: "f1" });
  });

  it(`#7158: in ${where}, its file opens in the open chat's pane, from its row and a document's card, as the other bot's`, async () => {
    const formats = [
      file("f2", "prices.pdf", { mimeType: "application/pdf", document }),
      file("f3", "prices.zip", { document }),
    ];
    const at = await draw(shown([file("f1", "all.zip"), ...formats]));
    await at.press(/^all\.zip.*Open in the Work pane/);
    await at.press("Open Prices in the panel");
    expect(at.opened.map((each) => each.file.artifactId)).toEqual(["f1", "f2"]);
    for (const request of at.opened) {
      expect(artifactBelongs({ ...request, openedOn: request.shown }, connection, OPEN)).toBe(true);
      expect(request.sender).toEqual({ id: "reed" });
    }
  });
}

it("#7158: the exchange's page names the task it was read in for its files", async () => {
  const message = {
    ...{ id: "m1", botId: "reed", taskKey: THEIRS, text: "Here.", at: 1 },
    files: [file("f1", "prices.zip")],
  };
  const page = { status: "page", asked: 1, earlier: null, messages: [message] };
  const at = await draw(
    createElement(ExchangePage, {
      ...{ request: { taskKey: OPEN, me: LEAD, other: REED }, bots: [LEAD, REED] },
      ...{ closeRef: { current: null }, onClose() {} },
    } as unknown as ComponentProps<typeof ExchangePage>),
    page,
  );
  await at.press("Save prices.zip");
  expect(at.said()).toEqual(["Saved."]);
});
