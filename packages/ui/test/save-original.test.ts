// Save image… on a picture drawn from a smaller copy (#7131): over 5 MB this device draws one of at
// most 2048 pixels, and what is saved is the file as it was sent. The real picture with its menu, over
// a host that stands in for the desktop's or a browser's.
import {
  initialState,
  toBase64,
  type Bot,
  type ChatPicture,
  type ClawtrateBridge,
  type ClawtrateState,
  type OpenChat,
  type SaveResult,
  type SentAttachment,
  type TeamItem,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext } from "../src/cards/context.tsx";
import { Pictures } from "../src/Pictures.tsx";
import { forgetKept, keepPicture, pictureSource } from "../src/reduced-picture.ts";
import { SentFiles } from "../src/SentFiles.tsx";
import { TeamChatContext } from "../src/team-chat/context.ts";
import { TeamRow } from "../src/team-chat/TeamRows.tsx";
import type * as Download from "../src/work/download.ts";
import { browserDownload } from "../src/work/download.ts";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

vi.mock("react-dom", async (original) => ({
  ...(await original<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/work/download.ts", async (original) => {
  const real = await original<typeof Download>();
  const downloaded = vi.fn();
  return {
    ...real,
    browserDownload: downloaded,
    // As the real one does where the host has no save.
    downloadBytes: (bridge: ClawtrateBridge, name: string, data: Uint8Array) =>
      bridge.save
        ? real.downloadBytes(bridge, name, data)
        : (downloaded(name, data), Promise.resolve({ ok: true, announcement: "Downloaded" })),
  };
});
setUpRailWorld();

/** The start of a WebP, which every copy this device makes is, and of a GIF. */
const COPY = Uint8Array.from("RIFF0000WEBPcopy", (each) => each.charCodeAt(0));
const GIF = Uint8Array.from("GIF89a, every frame of it", (each) => each.charCodeAt(0));
const urlOf = (type: string, bytes: Uint8Array) => `data:${type};base64,${toBase64(bytes)}`;

const SIX_MB = 6 * 1024 * 1024;
const picture = (more: Partial<ChatPicture> = {}): ChatPicture => ({
  ...{ artifactId: "file-1", alt: "waves.gif", prompt: null, mimeType: "image/gif" },
  ...{ width: null, height: null, sizeBytes: SIX_MB, ...more },
});
const given = (more: Partial<SentAttachment> = {}): SentAttachment => ({
  ...{ fileName: "hike.gif", mimeType: "image/gif", sizeBytes: SIX_MB, fileId: "file-2", ...more },
});

/** A task the page has open. */
const OPENED = {} as Transcript;
let tree: Renderer | null = null;
let state: ClawtrateState;
const connection = (more: Partial<ClawtrateState["connection"]>) => {
  state = { ...state, connection: { ...state.connection, ...more } };
};
beforeEach(() => {
  forgetKept();
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("removeEventListener", () => {});
  vi.stubGlobal("HTMLElement", class {});
  vi.mocked(browserDownload).mockClear();
  state = { ...initialState, transcripts: { t1: OPENED, "team-1": OPENED } };
  connection({ status: "connected", engine: true, gatewayId: "one", target: 1, connectedAt: 1 });
});
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  vi.unstubAllGlobals();
});

const host = (more: object) =>
  ({
    ...{ getState: () => state, subscribe: () => () => {} },
    ...{ info: { kind: "desktop", version: "0.0.0-test" }, invoke: vi.fn(), ...more },
  }) as unknown as ClawtrateBridge;
/** The desktop's saves: the original by its ids, and bytes the page holds. */
const desktop = () => ({
  saveHanded: vi.fn(async ({ name }: { name: string }): Promise<SaveResult> => ({
    ...{ status: "saved", name },
  })),
  save: vi.fn(async ({ name }: { name: string; data: ArrayBuffer }): Promise<SaveResult> => ({
    ...{ status: "saved", name },
  })),
});

async function draw(bridge: ClawtrateBridge, children: ReactNode) {
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children }), {
      // The menu does without its element: where it stands isn't this file's to check.
      createNodeMock: ({ type }: { type: string }) =>
        type === "ul"
          ? null
          : {
              ...{ focus() {}, contains: () => false, querySelector: () => null },
              getBoundingClientRect: () => ({ right: 0, bottom: 0 }),
            },
    });
  });
  await act(() => void (drawnAs("img")[0]!.props.onLoad as () => void)());
}
const drawnAs = (type: string) => tree!.root.findAll((each) => each.type === type);
const rows = () =>
  tree!.root.findAll(({ type, props }) => typeof type === "string" && props.role === "menuitem");
/** Opens the picture's menu: its items' words. */
async function menu() {
  const [open] = tree!.root.findAll(
    ({ type, props }) => type === "button" && props.className === "picture-open",
  );
  await act(() =>
    (open!.props.onContextMenu as (event: object) => void)({
      ...{ preventDefault() {}, clientX: 9, clientY: 9 },
    }),
  );
  return rows().map((each) => textOf(each));
}
const press = (label: string) =>
  act(async () => {
    const row = rows().find((each) => textOf(each) === label)!;
    (row.props.onClick as (event: object) => void)({ detail: 1, currentTarget: null });
  });
const failed = () =>
  tree!.root.findAll(
    ({ type, props }) => typeof type === "string" && props["data-testid"] === "picture-failed",
  );

const keep = (...at: [string, string, number?]) =>
  keepPicture(pictureSource(state).key(...at), urlOf("image/webp", COPY));
const bots = () => createElement(Pictures, { taskKey: "t1", pictures: [picture()] });
/** The same picture in an answer to a team's chat, `team-1`: a file of the other bot's own task. */
function answered() {
  const lead = { id: "lark", name: "Lark", isDefault: false } as Bot;
  const ask = { taskKey: "t1", botId: "lark", at: 1, runId: null, messageId: null, text: "Waves?" };
  const part = { kind: "answer", ask, text: "", pictures: [picture()], files: [], late: false };
  const item = { id: "a1", timestamp: 1, blocks: [], team: part } as unknown as TeamItem;
  const chat = { items: [item] } as unknown as OpenChat;
  const env = { taskKey: "team-1", bot: lead, bots: [lead], openTask: null };
  return createElement(
    CardEnvContext.Provider,
    { value: { ...env, runOf: () => undefined } as never },
    createElement(
      TeamChatContext.Provider,
      {
        value: {
          ...{ chat, entries: [], taskKey: "team-1", lead, botIds: ["lark"] },
          ...{ goTo() {}, holdPlace() {}, found: null },
        },
      },
      createElement(TeamRow, { item }),
    ),
  );
}
const mine = (file = given()) =>
  createElement(SentFiles, { taskKey: "t1", messageKey: "m1", files: [file] });

describe("#7131: Save image… saves the picture as it was sent", () => {
  it.each([
    ["a bot's", () => (keep("t1", "file-1"), bots()), "file-1", "waves.gif"],
    ["a person's", () => (keep("t1", "m1", 0), mine()), "file-2", "hike.gif"],
  ] as const)(
    "#7131: %s picture over 5 MB goes by its file's id",
    async (_, shown, fileId, name) => {
      const saves = desktop();
      const bridge = host(saves);
      await draw(bridge, shown());
      expect(await menu()).toEqual(["Open", "Save image…"]);
      expect(bridge.invoke).not.toHaveBeenCalled();
      await press("Save image…");
      const stamp = { gatewayId: "one", target: 1 };
      expect(saves.saveHanded.mock.calls).toEqual([[{ taskId: "t1", fileId, name, stamp }]]);
      expect(saves.save).not.toHaveBeenCalled();
    },
  );

  it("#7131: a bot's picture in a team's chat is saved from the chat that is open", async () => {
    const saves = desktop();
    keep("t1", "file-1");
    await draw(host(saves), answered());
    await menu();
    await press("Save image…");
    expect(saves.saveHanded.mock.calls[0]![0]).toMatchObject({ taskId: "team-1" });
  });

  it.each([
    ["offline", () => connection({ status: "reconnecting" })],
    ["on another computer now", () => connection({ gatewayId: "two", target: 2 })],
    [
      "on no engine",
      () => {
        const { engine: _, ...rest } = state.connection;
        state = { ...state, connection: rest };
      },
    ],
    ["its chat not open in the window", () => void (state = { ...state, transcripts: {} })],
  ])("#7131: %s, the menu says it saves a smaller preview", async (_, change) => {
    const saves = desktop();
    keep("t1", "file-1");
    await draw(host(saves), bots());
    change();
    expect(await menu()).toEqual(["Open", "Save smaller preview…"]);
    await press("Save smaller preview…");
    expect(saves.saveHanded).not.toHaveBeenCalled();
    const [{ name, data }] = saves.save.mock.calls[0]!;
    expect(name).toBe("waves.webp");
    expect(new Uint8Array(data)).toEqual(COPY);
  });

  it.each(["Save image…", "Save smaller preview…"])(
    "#8996: after %s, the message says what was saved and shows where it is",
    async (label) => {
      const saves = desktop();
      const place = { id: "place-1", showLabel: "Show in File Explorer" };
      const saved = { status: "saved" as const, name: "waves.gif", place };
      saves.saveHanded.mockResolvedValueOnce(saved);
      saves.save.mockResolvedValueOnce(saved);
      const showPicture = vi.fn(async (_id: string) => true);
      keep("t1", "file-1");
      await draw(host({ ...saves, showPicture }), bots());
      if (label !== "Save image…") connection({ status: "reconnecting" });
      expect(await menu()).toContain(label);
      await press(label);
      const line = () =>
        tree!.root.findAll(
          ({ type, props }) => typeof type === "string" && props["data-testid"] === "picture-saved",
        );
      expect(textOf(line()[0]!)).toBe("Saved waves.gifShow in File Explorer");
      const show = () => {
        const [button] = line()[0]!.findAll(({ type }) => type === "button");
        return act(async () => (button!.props.onClick as () => void)());
      };
      await show();
      expect(showPicture.mock.calls).toEqual([["place-1"]]);
      showPicture.mockResolvedValueOnce(false);
      await show();
      expect(line()).toHaveLength(0);
      expect(textOf(failed()[0]!)).toBe("Couldn’t find the saved picture.");
    },
  );

  it("#7131: a picture still being sent, with no file on the computer yet, says so too", async () => {
    keep("t1", "m1", 0);
    const { fileId: _, ...sending } = given();
    await draw(host(desktop()), mine(sending));
    expect(await menu()).toEqual(["Open", "Save smaller preview…"]);
  });

  it("#7131: an original that can't be saved says why, is never swapped for the copy, and leaves both", async () => {
    const saves = desktop();
    saves.saveHanded.mockResolvedValueOnce({
      ...{ status: "failed", message: "This file is gone.", target: "absent" },
    } as never);
    keep("t1", "file-1");
    await draw(host(saves), bots());
    await menu();
    await press("Save image…");
    expect(textOf(failed()[0]!)).toBe(
      "Couldn't save waves.gif. This file is gone. Nothing was saved.",
    );
    expect(saves.save).not.toHaveBeenCalled();
    expect(await menu()).toEqual(["Open", "Save image…", "Save smaller preview…"]);
  });

  it("#7131: once the connection drops under the open menu, a press on Save image… saves nothing, says so, and the preview is offered", async () => {
    const saves = desktop();
    keep("t1", "file-1");
    await draw(host(saves), bots());
    expect(await menu()).toContain("Save image…");
    connection({ status: "reconnecting" });
    await press("Save image…");
    expect(textOf(failed()[0]!)).toBe(
      "Couldn't save waves.gif. The original can't be reached right now. Open the menu again to save a smaller preview.",
    );
    expect(saves.saveHanded).not.toHaveBeenCalled();
    expect(saves.save).not.toHaveBeenCalled();
    expect(await menu()).toEqual(["Open", "Save smaller preview…"]);
  });

  it("#7131: a browser reads the original a piece at a time at the press, and downloads its own bytes", async () => {
    const at = 10;
    const invoke = vi.fn(async ({ offset = 0 }: { offset?: number }) => {
      const part = offset === 0 ? GIF.subarray(0, at) : GIF.subarray(at);
      return {
        ...{ status: "piece", mimeType: "image/gif", bytes: GIF.length, offset },
        ...{ data: toBase64(part), done: offset > 0 },
      };
    });
    keep("t1", "file-1");
    await draw(host({ invoke }), bots());
    expect(await menu()).toEqual(["Open", "Save image…"]);
    expect(invoke).not.toHaveBeenCalled();
    await press("Save image…");
    expect(vi.mocked(browserDownload).mock.calls).toEqual([["waves.gif", GIF]]);
    expect(invoke.mock.calls.map(([command]) => command)).toMatchObject([
      { type: "readChatPicture", artifactId: "file-1", offset: 0 },
      { type: "readChatPicture", artifactId: "file-1", offset: at },
    ]);
  });

  it("#7131: a smaller picture is held whole: its own bytes are saved, offline too, under the bot's name for it", async () => {
    const saves = desktop();
    const invoke = vi.fn(async () => ({
      ...{ status: "content", kind: "image", mimeType: "image/gif", bytes: GIF.length },
      transfer: { id: null, chunks: 1, data: toBase64(GIF) },
    }));
    const small = createElement(Pictures, {
      ...{ taskKey: "t1", pictures: [picture({ sizeBytes: GIF.length })] },
    });
    await draw(host({ ...saves, invoke }), small);
    connection({ status: "reconnecting" });
    expect(await menu()).toEqual(["Open", "Save image…"]);
    await press("Save image…");
    const [{ name, data }] = saves.save.mock.calls[0]!;
    expect(name).toBe("waves.gif");
    expect(new Uint8Array(data)).toEqual(GIF);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe("#7159: Copy image and Open in default app say when they give less than was sent", () => {
  const written: unknown[] = [];
  beforeEach(() => {
    written.length = 0;
    // Nothing here decodes a picture: the PNG it is given never comes, as a page would see it fail.
    const Item = class {
      constructor(items: Record<string, Promise<Blob>>) {
        for (const png of Object.values(items)) png.catch(() => {});
      }
    };
    vi.stubGlobal("ClipboardItem", Item);
    vi.stubGlobal("requestAnimationFrame", (work: () => void) => work());
    vi.stubGlobal("navigator", {
      clipboard: { write: async (items: unknown[]) => void written.push(...items) },
    });
  });
  const opens = () => ({
    ...desktop(),
    openPicture: vi.fn(async () => ({
      status: "opened" as const,
      saved: { id: "picture", downloads: true, showLabel: "Show in folder" },
    })),
  });
  const small = (bytes: Uint8Array, mimeType: string) => {
    const invoke = vi.fn(async () => ({
      ...{ status: "content", kind: "image", mimeType, bytes: bytes.length },
      transfer: { id: null, chunks: 1, data: toBase64(bytes) },
    }));
    const pictures = [picture({ sizeBytes: bytes.length, mimeType })];
    return [
      host({ ...opens(), invoke }),
      createElement(Pictures, { taskKey: "t1", pictures }),
    ] as const;
  };

  it("#7159: on a smaller copy both say so, online and offline, and so does what is announced", async () => {
    keep("t1", "file-1");
    await draw(host(opens()), bots());
    const said = (save: string) => [
      ...["Open", "Copy smaller image", save, "Open in default appSmaller preview"],
    ];
    expect(await menu()).toEqual(said("Save image…"));
    await press("Copy smaller image");
    expect(written).toHaveLength(1);
    const status = tree!.root.findAll(
      ({ type, props }) => typeof type === "string" && props.role === "status",
    );
    expect(status.map((each) => textOf(each))).toContain("Copied a smaller image");
    connection({ status: "reconnecting" });
    expect(await menu()).toEqual(said("Save smaller preview…"));
  });

  it("#7159: of a GIF held whole both say they give a still picture", async () => {
    await draw(...small(GIF, "image/gif"));
    expect(await menu()).toEqual([
      ...["Open", "Copy imageStill picture", "Save image…", "Open in default appStill picture"],
    ]);
  });

  it("#7159: of any other picture held whole they say nothing more", async () => {
    await draw(...small(COPY, "image/webp"));
    expect(await menu()).toEqual(["Open", "Copy image", "Save image…", "Open in default app"]);
  });
});
