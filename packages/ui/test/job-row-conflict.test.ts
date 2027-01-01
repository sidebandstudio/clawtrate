// The job's row in a bot's Settings after a save is refused because the job changed elsewhere
// (#2514, F-627): the refusal is told in its own words even as the desktop's IPC prefixes it, the
// row reads the job again, and opens no field until that read is back. Also the row's Change
// button's name, which keeps a job's own final period (#4164). Mounted through the real component
// on a stand-in bridge. Every name is made up.
import { JOB_CHANGED, JOB_TOO_LONG, jobDigest, type ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock(): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { JobRow } = await import("../src/bots/JobRow.tsx");
const { forgetSheets, keptSheet, sheetKey } = await import("../src/kept-sheets.ts");

const STAMP = { gatewayId: "engine-a", target: 1 };
const BOT = {
  id: "pip",
  name: "Pip",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
  forgetSheets("engine-a");
});

const text = (node: Instance): string =>
  [node.props.children]
    .flat()
    .map((child) => (typeof child === "string" ? child : ""))
    .join("");
const changeButton = () =>
  tree!.root.findAll(
    (node) => node.props["data-bs-job"] !== undefined && node.props.onClick !== undefined,
  );
const input = () => tree!.root.findAll((node) => node.props["aria-label"] === "What Pip is for")[0];
const key = (name: string) => ({
  key: name,
  preventDefault() {},
  stopPropagation() {},
  nativeEvent: { repeat: false, isComposing: false, keyCode: name === "Enter" ? 13 : 27 },
});

describe("F-627: a job saved over one changed elsewhere, on the desktop", () => {
  it.each([
    { kind: "a job", next: "Brisk and exact.", document: false },
    { kind: "a full personality", next: "# Garden guide\n\nBe clear and exact.", document: true },
  ])("F-627: keeps the draft after another window saves $kind", async ({ next, document }) => {
    const jobs = ["Waters the beds.", next];
    const onPersonality = vi.fn();
    let reads = 0;
    let release: () => void = () => {};
    bridge = {
      invoke: async (command: { type: string }) => {
        if (command.type === "readBotJob") {
          const job = jobs[reads++]!;
          if (reads > 1) await new Promise<void>((resolve) => (release = resolve));
          return { job, stamp: STAMP };
        }
        if (command.type === "setBotJob")
          throw new Error(
            `Error invoking remote method 'clawtrate:command': Error: ${JOB_CHANGED}`,
          );
        throw new Error(command.type);
      },
    } as unknown as ClawtrateBridge;
    await act(async () => {
      tree = create(
        createElement(JobRow, {
          bot: BOT,
          connection: {
            status: "connected",
            canManage: true,
            connectedAt: 1,
            engine: true,
          } as never,
          onPersonality,
          visible: true,
          announce: () => {},
        }),
        { createNodeMock: () => ({ focus() {}, select() {}, querySelector: () => null }) },
      );
    });
    await act(async () => (changeButton()[0]!.props.onClick as () => void)());
    await act(async () =>
      (input()!.props.onChange as (event: unknown) => void)({
        target: { value: "Plans my week." },
      }),
    );
    await act(async () => (input()!.props.onKeyDown as (event: unknown) => void)(key("Enter")));

    const alert = tree!.root.findAll((node) => node.props.role === "alert")[0]!;
    expect(text(alert)).toBe(JOB_CHANGED);
    expect(reads).toBe(2);
    if (document) {
      // Reading the other edit must not dismiss the conflict or lose the draft.
      await act(async () => release());
      expect(input()?.props.value).toBe("Plans my week.");
      expect(tree!.root.findAll((node) => node.props.role === "alert").map(text)).toEqual([
        JOB_CHANGED,
      ]);
      await act(async () => (input()!.props.onKeyDown as (event: unknown) => void)(key("Escape")));
      expect(changeButton().map(text)).toEqual(["View personality"]);
      await act(async () => (changeButton()[0]!.props.onClick as () => void)());
      expect(onPersonality).toHaveBeenCalledOnce();
      return;
    }
    // Put away before the job is read again: nothing to open a field on the old job with.
    await act(async () => (input()!.props.onKeyDown as (event: unknown) => void)(key("Escape")));
    expect(changeButton()).toHaveLength(0);
    await act(async () => release());
    expect(changeButton().map(text)).toEqual(["Brisk and exact."]);
  });
});

describe("#4164: the job's Change button, on the desktop", () => {
  it.each([
    { kind: "a job that ends in one", job: "Waters the beds.", name: "Waters the beds. Change" },
    { kind: "a job with none", job: "Waters the beds", name: "Waters the beds. Change" },
    { kind: "a job that ends in a question", job: "Why wilt?", name: "Why wilt? Change" },
    { kind: "no job", job: null, name: "Not set yet. Change" },
  ])("#4164: its name has one period before Change for $kind", async ({ job, name }) => {
    bridge = {
      invoke: async (command: { type: string }) => {
        if (command.type === "readBotJob") return { job, stamp: STAMP };
        throw new Error(command.type);
      },
    } as unknown as ClawtrateBridge;
    await act(async () => {
      tree = create(
        createElement(JobRow, {
          bot: BOT,
          connection: {
            status: "connected",
            canManage: true,
            connectedAt: 1,
            engine: true,
          } as never,
          visible: true,
          announce: () => {},
        }),
      );
    });
    expect(changeButton().map((node) => node.props["aria-label"])).toEqual([
      `What it's for: ${name}`,
    ]);
  });
});

it("#8490: a job too long for its row stays whole in the field and is said, and neither Save nor leaving the field sends it", async () => {
  const sent: string[] = [];
  bridge = {
    invoke: async (command: { type: string; job?: string }) => {
      if (command.type === "readBotJob") return { job: "Waters the beds.", stamp: STAMP };
      sent.push(command.job!);
      return { job: command.job };
    },
  } as unknown as ClawtrateBridge;
  await act(async () => {
    tree = create(
      createElement(JobRow, {
        bot: BOT,
        connection: { status: "connected", canManage: true, connectedAt: 1, engine: true } as never,
        visible: true,
        announce: () => {},
      }),
      { createNodeMock: () => ({ focus() {}, select() {}, querySelector: () => null }) },
    );
  });
  await act(async () => (changeButton()[0]!.props.onClick as () => void)());
  const type = (value: string) =>
    act(async () => (input()!.props.onChange as (event: unknown) => void)({ target: { value } }));
  const alerts = () => tree!.root.findAll((node) => node.props.role === "alert").map(text);
  const long = `${"Waters a bed. ".repeat(40)}Never the cactus.`;
  await type(long);
  expect(input()!.props.maxLength).toBeUndefined();
  expect(alerts()).toEqual([JOB_TOO_LONG]);
  await act(async () => (input()!.props.onKeyDown as (event: unknown) => void)(key("Enter")));
  await act(async () => (input()!.props.onBlur as (event: unknown) => void)({}));
  expect(input()!.props.value).toBe(long);
  expect(sent).toEqual([]);
  await type("Never the cactus.");
  expect(alerts()).toEqual([]);
  await act(async () => (input()!.props.onKeyDown as (event: unknown) => void)(key("Enter")));
  expect(sent).toEqual(["Never the cactus."]);
});

describe("#1718: the job's field open as the person's access goes", () => {
  const save = () =>
    tree!.root.findAll(
      (node) => node.props["data-variant"] === "primary" && "disabled" in node.props,
    )[0];
  const row = (connection: object, bot = BOT) =>
    createElement(JobRow, {
      bot,
      connection: { gatewayId: "engine-a", target: 1, engine: true, ...connection } as never,
      visible: true,
      announce: () => {},
    });
  const ON = { status: "connected", canManage: true, connectedAt: 1 };
  /** The field open with a draft in it, and what was sent. No read after the first comes back. */
  async function drafted() {
    let reads = 0;
    const sent: { type: string; stamp?: { target: number } }[] = [];
    bridge = {
      invoke: async (command: { type: string; job?: string }) => {
        if (command.type === "readBotJob") {
          if (reads++ > 0) await new Promise(() => {});
          return { job: "Waters the beds.", stamp: STAMP };
        }
        sent.push(command);
        return { job: command.job };
      },
    } as unknown as ClawtrateBridge;
    await act(async () => {
      tree = create(row(ON), {
        createNodeMock: () => ({ focus() {}, select() {}, querySelector: () => null }),
      });
    });
    await act(async () => (changeButton()[0]!.props.onClick as () => void)());
    await act(async () =>
      (input()!.props.onChange as (event: unknown) => void)({
        target: { value: "Plans my week." },
      }),
    );
    return sent;
  }
  const to = (connection: object, bot = BOT) =>
    act(async () =>
      (tree as unknown as { update(next: unknown): void }).update(row(connection, bot)),
    );
  const enter = () =>
    act(async () => (input()!.props.onKeyDown as (event: unknown) => void)(key("Enter")));

  it.each([
    ["the connection drops", { ...ON, status: "connecting", canManage: false }],
    ["they may no longer change bots", { ...ON, canManage: false }],
  ])("#1718: keeps the draft and sends nothing while %s", async (_, gone) => {
    const sent = await drafted();
    await to(gone);
    expect(input()!.props.value).toBe("Plans my week.");
    expect(save()!.props.disabled).toBe(true);
    await enter();
    expect(sent).toEqual([]);
    // Back, on a connection made since: the same draft, which saves by where the app is now.
    await to({ ...ON, connectedAt: 2, target: 2 });
    expect(input()!.props.value).toBe("Plans my week.");
    expect(save()!.props.disabled).toBe(false);
    await enter();
    expect(sent).toMatchObject([
      {
        type: "setBotJob",
        job: "Plans my week.",
        stamp: { gatewayId: "engine-a", target: 2 },
        expected: jobDigest("Waters the beds."),
      },
    ]);
    // Said at once, before the job was read again on that connection.
    expect(text(changeButton()[0]!)).toBe("Plans my week.");
  });

  it("#1718: a field left while it couldn't save doesn't open again by itself", async () => {
    await drafted();
    const gone = { ...ON, canManage: false };
    await to(gone);
    await to(gone, { ...BOT, id: "fern", name: "Fern" });
    await to(ON);
    expect(input()).toBeUndefined();
  });

  it("#1718: another engine's bot of the same id opens no field on the draft", async () => {
    await drafted();
    await to({ ...ON, gatewayId: "engine-b", connectedAt: 2 });
    expect(input()).toBeUndefined();
  });

  const KEPT = sheetKey("engine-a", "pip", "bot-job", "pip");
  const change = () => act(async () => (changeButton()[0]!.props.onClick as () => void)());

  async function pendingJob() {
    let finish!: () => void;
    let saves = 0;
    let job = "Waters the beds.";
    bridge = {
      invoke: async (command: { type: string; job: string }) => {
        if (command.type === "readBotJob") return { job, stamp: STAMP };
        if (command.type !== "setBotJob") throw new Error(command.type);
        saves++;
        await new Promise<void>((resolve) => (finish = resolve));
        job = command.job;
        return { job };
      },
    } as unknown as ClawtrateBridge;
    const open = async () => {
      await act(async () => tree?.unmount());
      await act(async () => {
        tree = create(row(ON), {
          createNodeMock: () => ({ focus() {}, select() {}, querySelector: () => null }),
        });
      });
      await change();
    };
    const type = (value: string) =>
      act(async () => (input()!.props.onChange as (event: unknown) => void)({ target: { value } }));
    await open();
    await type("Plans my week.");
    await enter();
    await open();
    return {
      open,
      type,
      finish: () => act(async () => finish()),
      saves: () => saves,
      readNext: (next: string) => {
        job = next;
      },
    };
  }

  it("#8076: reopening a job during Save settles the unchanged copy without another save", async () => {
    const pending = await pendingJob();
    expect(input()!.props.value).toBe("Plans my week.");
    await pending.finish();
    expect(keptSheet(KEPT)).toBeNull();
    expect(changeButton().map(text)).toEqual(["Plans my week."]);
    await change();
    await enter();
    expect(pending.saves()).toBe(1);
  });

  it("#8076: a slow save leaves a newer job draft in the reopened panel", async () => {
    const { open, type, finish } = await pendingJob();
    await type("Plans my week and my trips.");
    await finish();
    await open();
    expect(input()!.props.value).toBe("Plans my week and my trips.");
  });

  it("#8076: the same words typed over a different job survive the first save's reply", async () => {
    const pending = await pendingJob();
    await act(async () => (input()!.props.onKeyDown as (event: unknown) => void)(key("Escape")));
    pending.readNext("Schedules meetings.");
    await pending.open();
    await pending.type("Plans my week.");
    await pending.finish();
    expect(keptSheet(KEPT)).toMatchObject({ text: "Plans my week.", over: "Schedules meetings." });
    expect(input()!.props.value).toBe("Plans my week.");
  });

  /** The draft's save refused by `refusal`, then the app on another computer and back. */
  async function refused(refusal: string, job = "Waters the beds.") {
    await drafted();
    const saves: { expected?: string }[] = [];
    let answer: string | null = refusal;
    bridge = {
      invoke: async (command: { type: string; job?: string }) => {
        if (command.type === "readBotJob") return { job, stamp: STAMP };
        saves.push(command as never);
        if (answer !== null) throw new Error(answer);
        return { job: command.job };
      },
    } as unknown as ClawtrateBridge;
    await to(ON);
    await enter();
    await to({ ...ON, gatewayId: "engine-b", connectedAt: 2 });
    await to({ ...ON, connectedAt: 3 });
    return { saves, takes: () => (answer = null) };
  }

  it("#7215: a job whose save was refused is in the field again after another computer, and saves once", async () => {
    const { saves, takes } = await refused("Not connected to the engine.");
    // The row says what is saved; the field has what was typed.
    expect(changeButton().map(text)).toEqual(["Waters the beds."]);
    await change();
    expect(input()!.props.value).toBe("Plans my week.");
    takes();
    await enter();
    expect(saves).toHaveLength(2);
    expect(changeButton().map(text)).toEqual(["Plans my week."]);
    expect(keptSheet(KEPT)).toBeNull();
  });

  it("#7215: a kept job is never saved over one changed elsewhere since", async () => {
    const { saves } = await refused(JOB_CHANGED, "Brisk and exact.");
    await change();
    expect(input()!.props.value).toBe("Plans my week.");
    await enter();
    expect(saves.map((save) => save.expected)).toEqual([
      jobDigest("Waters the beds."),
      jobDigest("Waters the beds."),
    ]);
    expect(input()!.props.value).toBe("Plans my week.");
  });

  it("#7215: Escape lets a kept job go", async () => {
    await refused("Not connected to the engine.");
    await change();
    await act(async () => (input()!.props.onKeyDown as (event: unknown) => void)(key("Escape")));
    expect(keptSheet(KEPT)).toBeNull();
    await change();
    expect(input()!.props.value).toBe("Waters the beds.");
  });
});
