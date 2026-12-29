// This device's own mark mounted, on a stand-in bridge: the row, the sheet with its code and each
// way it ends, and what is left once it is closed. Every name and code is made up.
import type {
  BridgeCommand,
  ClawtrateBridge,
  OwnMark as Mark,
  OwnMarkAsk,
  OwnMarkCode,
  OwnMarkEnd,
  OwnMarkTry,
  PairedDeviceChange,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The renderer the phone app's tests use, taken from where it is installed.
type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (each: Instance) => boolean): Instance[];
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options?: { createNodeMock(element: { type: unknown }): unknown },
  ): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const copied: string[] = [];
vi.mock("../src/copied.tsx", () => ({
  useCopied: () => ({ copied: false, copy: async (text: string) => copied.push(text) }),
  CopyFace: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("../src/ConnectScreen.tsx", async () => {
  const react = await import("react");
  return {
    CommandLine: ({ command, label }: { command: string; label: string }) =>
      react.createElement("pre", { "aria-label": label }, command),
  };
});
// A plain stand-in for the modal: what it holds, under its test id.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: (props: { testId: string; onClose: () => void; children: React.ReactNode }) =>
      react.createElement(
        "dialog",
        { "data-testid": props.testId, onClose: props.onClose },
        props.children,
      ),
  };
});
const { OwnMark } = await import("../src/setup/OwnMark.tsx");
const { OWN_MARK_WORDS } = await import("../src/setup/own-mark-words.ts");

const LINE = "ssh -t -- studio 'sudo -k /opt/clawtrate-engine pair --mine'";
const made = (id: string, more: Partial<Extract<OwnMarkCode, { kind: "made" }>> = {}) =>
  ({
    kind: "made",
    id,
    code: "ABCD2345",
    expiresAt: new Date(2026, 0, 1, 13, 35).getTime(),
    by: "terminal",
    command: { line: LINE, reaches: true },
    opens: true,
    ...more,
  }) satisfies OwnMarkCode;

let tree: Renderer | null = null;
let sent: BridgeCommand[] = [];
let said: string[] = [];
let ends: Map<string, (end: OwnMarkEnd) => void>;
/** Answers each try with a password, in the order they were asked. */
let tries: ((kind: OwnMarkTry["kind"]) => void)[];
/** The password's field, as the page holds it. */
let field: { value: string; focus(): void };
let mark: Mark;
/** What the host finds before the password may be asked for. */
let found: OwnMarkAsk;
let code: OwnMarkCode;
let opens: boolean;
let dropped: PairedDeviceChange;
beforeEach(() => {
  [sent, said, ends, tries] = [[], [], new Map(), []];
  copied.length = 0;
  mark = { kind: "offered", by: "terminal" };
  found = { kind: "asks", id: "ask-1", account: "maria" };
  code = made("code-1");
  opens = true;
  dropped = { kind: "done" };
  const answers = {
    ownMark: () => mark,
    ownMarkAsk: () => found,
    ownMarkCode: () => code,
    ownMarkTerminal: () => opens,
    ownMarkDrop: () => dropped,
    ownMarkStop: () => undefined,
  };
  bridge = {
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      if (command.type === "ownMarkPassword")
        return new Promise<OwnMarkTry>((resolve) => tries.push((kind) => resolve({ kind })));
      if (command.type === "ownMarkEnd")
        return new Promise<OwnMarkEnd>((resolve) => ends.set(command.id, resolve));
      return Promise.resolve(answers[command.type as keyof typeof answers]());
    },
  } as unknown as ClawtrateBridge;
});
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
});

const view = (connectedOn: string | null = "engine 1 1", told?: number) =>
  createElement(OwnMark, {
    here: "this Mac",
    there: "Studio",
    homeId: "home-1",
    connectedOn,
    told,
    announce: (text: string) => said.push(text),
  });
const mount = (connectedOn?: string | null) =>
  act(async () => {
    tree = create(view(connectedOn), {
      // Each new field is an empty one.
      createNodeMock: ({ type }) =>
        type === "input"
          ? (field = { value: "", focus: () => {} })
          : { focus: () => {}, querySelector: () => null },
    });
  });
const rerender = (connectedOn: string | null, told?: number) =>
  act(async () => tree!.update(view(connectedOn, told)));
const textOf = (each: Instance | string): string =>
  typeof each === "string" ? each : each.children.map(textOf).join(" ");
const part = (id: string) => tree!.root.findAllByProps({ "data-testid": id })[0];
const row = () => part("own-mark");
const sheet = () => part("own-mark-sheet");
const button = (label: string) => {
  const found = tree!.root.findAll((each) => each.type === "button" && textOf(each) === label)[0];
  if (!found) throw new Error(`no ${label}`);
  return found;
};
const buttons = (of: Instance) =>
  of.findAll((each) => each.type === "button" && textOf(each) !== "").map(textOf);
const press = (label: string) => act(async () => (button(label).props.onClick as () => void)());
const end = (id: string, how: OwnMarkEnd) => act(async () => ends.get(id)!(how));
const makeCode = async () => {
  await mount();
  await press("Mark as yours");
};

describe("#4146: marking this device as yours", () => {
  it("#4146: nothing shows where it isn't offered or isn't connected, and no code is made unasked", async () => {
    mark = { kind: "none" };
    await mount();
    expect(row()).toBeUndefined();
    mark = { kind: "offered", by: "terminal" };
    await rerender(null);
    expect(row()).toBeUndefined();
    await rerender("engine 1 2");
    expect(textOf(row()!)).toContain("Mark this Mac as yours");
    // The button says the row's full words to a screen reader.
    expect(button("Mark as yours").props["aria-label"]).toBe("Mark this Mac as yours");
    expect(sent.every(({ type }) => type === "ownMark")).toBe(true);
  });

  it("#4146: where the bots' account isn't an administrator, it says so with no button", async () => {
    mark = { kind: "not-administrator" };
    await mount();
    expect(textOf(row()!)).toContain(
      "Your bots' account on Studio isn't an administrator, so no device can be marked as yours there.",
    );
    expect(buttons(row()!)).toEqual([]);
  });

  it("#4146: where the owner can't be confirmed, it says so with no button", async () => {
    mark = { kind: "unconfirmable" };
    await mount();
    expect(textOf(row()!)).toContain(
      "Studio doesn't ask for a password in Terminal, so it can't confirm that you're its owner. Turn the password for sudo back on there to mark a device as yours.",
    );
    expect(buttons(row()!)).toEqual([]);
  });

  it("#4146: the sheet shows the code, read aloud by its letters, and where it is typed", async () => {
    await makeCode();
    const text = textOf(sheet()!);
    expect(text).toContain(
      "In Terminal, enter the password of Studio's administrator, then this code.",
    );
    expect(text).toContain("ABCD 2345");
    expect(text).toContain("A, B, C, D, 2, 3, 4, 5");
    expect(text).toMatch(/Good until 1:35\u00a0PM\./);
    await press("Copy command");
    expect(copied).toEqual([LINE]);
    await press("Open Terminal");
    // By the computer's id: never a line of the page's.
    expect(sent.at(-1)).toEqual({ type: "ownMarkTerminal", homeId: "home-1" });
    expect(textOf(sheet()!)).not.toContain("couldn't open Terminal");
    opens = false;
    await press("Open Terminal");
    expect(textOf(sheet()!)).toContain(
      "Clawtrate couldn't open Terminal. Copy the command instead.",
    );
  });

  it("#4146: a line Terminal can't be opened with is only copied, and says where it is run", async () => {
    code = made("code-1", { opens: false });
    await makeCode();
    expect(textOf(sheet()!)).toContain(`Run this in Terminal on this Mac: ${LINE}`);
    expect(buttons(sheet()!)).toEqual([]);
    await end("code-1", "expired");
    code = made("code-2", { opens: false, command: { line: "sudo -k x", reaches: false } });
    await press("Get a new code");
    expect(textOf(sheet()!)).toContain("Run this in Terminal on Studio: sudo -k x");
  });

  it("#4146: with no line of its own it says so, and shows nothing to type or copy", async () => {
    code = made("code-1", { command: null, opens: false });
    await makeCode();
    expect(textOf(sheet()!)).toContain(
      "Clawtrate can't show the exact command for Studio. In Terminal there, run clawtrate-engine pair --mine with sudo and the engine's folder.",
    );
    expect(buttons(sheet()!)).toEqual([]);
    expect(tree!.root.findAll((each) => each.type === "pre")).toEqual([]);
  });

  it("#4146: a code for the app there says where it is typed, and names no Terminal", async () => {
    mark = { kind: "offered", by: "app" };
    code = made("code-1", { by: "app", command: null, opens: false });
    await makeCode();
    const text = textOf(sheet()!);
    expect(text).toContain(
      "On Studio, open Clawtrate, go to Settings › Computers and open that computer's page. Under Paired devices, press This is mine for this Mac and type this code.",
    );
    expect(text).not.toContain("Terminal");
    expect(text).not.toContain("Or, in Clawtrate");
  });

  it("#4146: once marked the sheet says so, and the row says Yours with Not mine", async () => {
    await makeCode();
    mark = { kind: "mine" };
    await end("code-1", "marked");
    expect(textOf(sheet()!)).toContain("Studio now knows this Mac is yours.");
    expect(textOf(sheet()!)).not.toContain("ABCD");
    expect(said).toEqual(["Studio now knows this Mac is yours."]);
    await press("Done");
    expect(sheet()).toBeUndefined();
    expect(textOf(row()!)).toContain("This Mac Yours");
    mark = { kind: "offered", by: "terminal" };
    await press("Not mine");
    expect(sent.some(({ type }) => type === "ownMarkDrop")).toBe(true);
    expect(said[1]).toBe("This Mac isn't marked as yours any more");
    expect(buttons(row()!)).toEqual(["Mark as yours"]);
  });

  it("#4146: a mark that couldn't be taken back stays, and says so", async () => {
    mark = { kind: "mine" };
    dropped = { kind: "failed", reason: "other" };
    await mount();
    await press("Not mine");
    expect(textOf(row()!)).toContain(
      "This Mac is still marked as yours. Clawtrate couldn't change it.",
    );
    expect(buttons(row()!)).toEqual(["Not mine"]);
  });

  it.each([
    ["declined", "It wasn't confirmed in Terminal. Nothing changed."],
    ["wrong", "The code was typed wrong three times. Nothing changed."],
    ["expired", "This code has expired."],
    ["replaced", "A newer code took this one's place."],
    ["failed", "Studio couldn't mark this Mac as yours. Nothing changed."],
    ["lost", "The connection to Studio was lost. Once it's back, get a new code."],
  ] as const)(
    "#4146: a code that ended as %s says so, and a press makes a new one",
    async (how, line) => {
      await makeCode();
      await end("code-1", how);
      expect(textOf(sheet()!)).toContain(line);
      expect(textOf(sheet()!)).not.toContain("ABCD");
      code = { kind: "failed" };
      await press("Get a new code");
      expect(textOf(sheet()!)).toContain("Clawtrate couldn't get a code from Studio. Try again.");
      code = made("code-2", { code: "WXYZ6723" });
      await press("Get a new code");
      expect(textOf(sheet()!)).toContain("WXYZ 6723");
    },
  );

  it("#4146: a device that can't be marked any more is offered no new code", async () => {
    await makeCode();
    mark = { kind: "none" };
    await end("code-1", "gone");
    expect(textOf(sheet()!)).toContain("This Mac can't be marked as yours on Studio any more.");
    expect(buttons(sheet()!)).toEqual([]);
  });

  it("#4146: while the connection is lost there is no new code, and one marked meanwhile says so once it is back", async () => {
    await makeCode();
    await rerender(null);
    await end("code-1", "lost");
    expect(buttons(sheet()!)).toEqual([]);
    mark = { kind: "mine" };
    await rerender("engine 1 2");
    expect(textOf(sheet()!)).toContain("Studio now knows this Mac is yours.");
  });

  it("#4146: a yes that comes after the connection is back turns the sheet and the row to yours", async () => {
    await makeCode();
    await rerender(null);
    await end("code-1", "lost");
    await rerender("engine 1 2");
    expect(textOf(sheet()!)).toContain("The connection to Studio was lost.");
    mark = { kind: "mine" };
    await rerender("engine 1 2", 1);
    expect(textOf(sheet()!)).toContain("Studio now knows this Mac is yours.");
    await press("Done");
    expect(textOf(row()!)).toContain("This Mac Yours");
  });

  it("#4146: a window that made no code shows the mark too, once the engine tells this device of it", async () => {
    await mount();
    expect(buttons(row()!)).toEqual(["Mark as yours"]);
    mark = { kind: "mine" };
    await rerender("engine 1 1", 1);
    expect(textOf(row()!)).toContain("This Mac Yours");
    expect(buttons(row()!)).toEqual(["Not mine"]);
    expect(sheet()).toBeUndefined();
  });

  it("#4146: when no code comes the mark is read again, and one already made shows in its place", async () => {
    await mount();
    code = { kind: "failed" };
    await press("Mark as yours");
    expect(textOf(row()!)).toContain("Clawtrate couldn't get a code from Studio. Try again.");
    // Nowhere to type one now: the row stays to say so.
    mark = { kind: "none" };
    await press("Mark as yours");
    expect(textOf(row()!)).toContain("Clawtrate couldn't get a code from Studio. Try again.");
    mark = { kind: "mine" };
    await press("Mark as yours");
    expect(textOf(row()!)).toContain("This Mac Yours");
    expect(textOf(row()!)).not.toContain("couldn't");
  });

  it("#4146: the row says what the mark is for, the same wherever the code is typed", async () => {
    const line =
      "Then bots there know it's you, for example when you ask about your other computers.";
    await mount();
    expect(textOf(row()!)).toContain(line);
    mark = { kind: "offered", by: "app" };
    await rerender("engine 1 2");
    expect(textOf(row()!)).toContain(line);
  });

  it("#4146: a code for the app there names this device as that computer lists it", async () => {
    code = made("code-1", { by: "app", name: "Travel Mac", command: null, opens: false });
    await makeCode();
    expect(textOf(sheet()!)).toContain("press This is mine for Travel Mac and type this code.");
  });

  it.each([
    ["Terminal opens with", { command: { line: LINE, reaches: true }, opens: true }],
    ["is only copied", { command: { line: LINE, reaches: false }, opens: false }],
    ["it has none of", { command: null, opens: false }],
  ])(
    "#4146: where the app there takes the code too, the sheet says so last, with a line %s",
    async (_what, more) => {
      code = made("code-1", { ...more, app: true, name: "Travel Mac" });
      await makeCode();
      const text = () => textOf(sheet()!);
      expect(text()).toContain("In Terminal, enter the password of Studio's administrator");
      expect(text()).toMatch(
        /Or, in Clawtrate on Studio: open that computer's page in Settings › Computers and press This is mine for Travel Mac\.$/,
      );
      // By what this Mac is, where that engine didn't say its name; and not at all without the app.
      await end("code-1", "expired");
      code = made("code-2", { ...more, app: true });
      await press("Get a new code");
      expect(text()).toMatch(/press This is mine for this Mac\.$/);
      await end("code-2", "expired");
      code = made("code-3", more);
      await press("Get a new code");
      expect(text()).not.toContain("Or, in Clawtrate");
    },
  );

  it("#4146: another device's mark is said with what takes it back there", () => {
    expect(OWN_MARK_WORDS.otherMarked("Laptop", "Studio", true)).toBe(
      "Laptop was marked as yours on Studio. If that wasn't you, press Not mine beside it under Paired devices on Studio.",
    );
    // No app of the owner's on that computer: only Remove is there, on this device too.
    expect(OWN_MARK_WORDS.otherMarked("", "", false)).toBe(
      "A device was marked as yours. If that wasn't you, remove it under Paired devices.",
    );
  });

  it("#4146: on this Mac's own page the row and the sheet speak of this Mac, and Terminal opens by its id", async () => {
    const own = () => createElement(OwnMark, { ...view().props, there: "this Mac" });
    await act(async () => {
      tree = create(own());
    });
    expect(textOf(row()!)).toContain(
      "Then bots here know it's you, for example when you ask about your other computers.",
    );
    await press("Mark as yours");
    expect(textOf(sheet()!)).toContain(
      "In Terminal, enter the password of this Mac's administrator",
    );
    await press("Open Terminal");
    expect(sent.at(-1)).toEqual({ type: "ownMarkTerminal", homeId: "home-1" });
    mark = { kind: "mine" };
    await end("code-1", "marked");
    expect(textOf(sheet()!)).toContain("This Mac is now marked as yours.");
  });

  it("#4146: closing the sheet lets the code run out, and a mark made with it still shows", async () => {
    await makeCode();
    const before = sent.length;
    await act(async () => (sheet()!.props.onClose as () => void)());
    expect(sheet()).toBeUndefined();
    expect(sent).toHaveLength(before);
    mark = { kind: "mine" };
    await end("code-1", "marked");
    expect(sheet()).toBeUndefined();
    expect(textOf(row()!)).toContain("Yours");
  });
});

describe("#4146: marking it with that computer's password", () => {
  const PASSWORD = "open sesame";
  const given = () => sent.filter(({ type }) => type === "ownMarkPassword");
  const asks = async () => {
    mark = { kind: "offered", by: "password" };
    await mount();
    await press("Mark as yours");
  };
  /** The password typed and the form sent, by Enter as by the button. */
  const send = (password = PASSWORD) =>
    act(async () => {
      const form = tree!.root.findAll((each) => each.type === "form")[0]!;
      field.value = password;
      (form.props.onSubmit as (event: object) => void)({ preventDefault() {} });
    });
  const answer = (kind: OwnMarkTry["kind"]) => act(async () => tries.shift()!(kind));

  it("#4146: the sheet asks for it with no code and no Terminal, and says once this Mac is yours", async () => {
    await asks();
    const text = textOf(sheet()!);
    expect(text).toContain("Enter the password you use to log in to Studio as maria.");
    expect(text).toContain("Clawtrate uses it once and doesn't save it.");
    expect(text).not.toMatch(/Terminal|Sending/);
    // The computer is looked at first, at the press alone, and then its password asked for.
    expect(sent.slice(0, 2)).toEqual([
      { type: "ownMark" },
      { type: "ownMarkAsk", homeId: "home-1" },
    ]);
    expect(sent.slice(2)).toEqual([{ type: "ownMarkEnd", id: "ask-1" }]);
    await send("");
    expect(given()).toEqual([]);
    await send();
    expect(given()).toEqual([{ type: "ownMarkPassword", homeId: "home-1", password: PASSWORD }]);
    expect(textOf(button("Marking…"))).toBe("Marking…");
    // The field it was typed in is gone, and nothing on the page has it.
    expect(field.value).toBe("");
    expect(
      JSON.stringify(
        tree!.root
          .findAll(() => true)
          .map(({ props }) => Object.values(props).filter((each) => typeof each === "string")),
      ),
    ).not.toContain(PASSWORD);
    // A second press sends nothing.
    await send();
    expect(given()).toHaveLength(1);
    mark = { kind: "mine" };
    await answer("marked");
    expect(textOf(sheet()!)).toContain("Studio now knows this Mac is yours.");
    expect(said).toEqual(["Studio now knows this Mac is yours."]);
    await press("Done");
    expect(textOf(row()!)).toContain("Yours");
  });

  it("#4146: a wrong one, and one that failed, are tried again in the same sheet", async () => {
    await asks();
    await send("not it");
    await answer("wrong");
    expect(textOf(sheet()!)).toContain("That password didn't work. Try again.");
    // Whose it is can still be read.
    expect(textOf(sheet()!)).toContain("log in to Studio as maria.");
    await send();
    expect(textOf(sheet()!)).not.toContain("didn't work");
    // What the mark turns off may have changed meanwhile: it is said before the next press.
    found = { kind: "asks", id: "ask-1", account: "maria", sends: true };
    await answer("failed");
    const text = textOf(sheet()!);
    expect(text).toContain("Studio couldn't mark this Mac as yours. Nothing changed.");
    expect(text).toContain("Sending email turns off for all your bots until you turn it on again.");
  });

  it.each([
    ["not-administrator", "Your bots' account on Studio isn't an administrator, so no device"],
    ["unconfirmable", "Studio doesn't ask for a password in Terminal, so it can't confirm"],
    ["locked", "Studio isn't taking any more passwords right now. Try again later."],
    ["key-changed", "This isn't the Studio Clawtrate knows. Nothing was sent."],
    [
      "unknown",
      "The connection broke before Studio answered. Open this page again to see whether this Mac is marked.",
    ],
  ] as const)("#4146: after %s the sheet says why, and asks for no password", async (kind, why) => {
    await asks();
    await send();
    await answer(kind);
    expect(textOf(sheet()!)).toContain(why);
    expect(buttons(sheet()!)).toEqual([]);
    expect(tree!.root.findAll((each) => each.type === "input")).toEqual([]);
  });

  it("#4146: a look that fails leaves the other ways, as it may fail at every press", async () => {
    found = { kind: "failed" };
    await asks();
    expect(textOf(sheet()!)).toContain("Studio couldn't mark this Mac as yours. Nothing changed.");
    expect(tree!.root.findAll((each) => each.type === "input")).toEqual([]);
    expect(given()).toEqual([]);
    await press("Other ways");
    expect(textOf(sheet()!)).toContain("ABCD 2345");
  });

  it("#4146: with another computer there nothing opens, and the row says why", async () => {
    const why = "This isn't the Studio Clawtrate knows. Nothing was sent.";
    found = { kind: "key-changed" };
    await asks();
    expect(sheet()).toBeUndefined();
    expect(textOf(row()!)).toContain(why);
    expect(given()).toEqual([]);
    // Pressed again, it is looked at again.
    found = { kind: "asks", id: "ask-2", account: "maria" };
    await press("Mark as yours");
    expect(sheet()).toBeDefined();
    expect(textOf(row()!)).not.toContain(why);
  });

  it("#4146: once the host says so, as when this Mac sleeps, the sheet closes and what was typed is gone", async () => {
    await asks();
    field.value = PASSWORD;
    const was = field;
    await act(async () => ends.get("ask-1")!("replaced"));
    expect(sheet()).toBeUndefined();
    expect(was.value).toBe("");
    expect(given()).toEqual([]);
    // While one runs the field is empty already, and its answer is still said.
    found = { kind: "asks", id: "ask-2", account: "maria" };
    await press("Mark as yours");
    await send();
    await act(async () => ends.get("ask-2")!("replaced"));
    expect(sheet()).toBeDefined();
    await answer("stopped");
    expect(sheet()).toBeUndefined();
  });

  it("#4146: the sheet stays at Marking until that computer answered, though the connection went and came back", async () => {
    await asks();
    await send();
    // The engine closes the connection of a device it marked, and the host says so.
    await rerender(null);
    await act(async () => ends.get("ask-1")!("lost"));
    const waits = () => {
      expect(textOf(button("Marking…"))).toBe("Marking…");
      expect(textOf(sheet()!)).not.toContain("lost");
      expect(sent.some(({ type }) => type === "ownMarkStop")).toBe(false);
    };
    waits();
    mark = { kind: "mine" };
    await rerender("engine 1 2");
    expect(textOf(row()!)).toContain("Yours");
    waits();
    await answer("marked");
    expect(textOf(sheet()!)).toContain("Studio now knows this Mac is yours.");
    expect(said).toEqual(["Studio now knows this Mac is yours."]);
  });

  it("#4146: a connection lost before anything was marked is said in the sheet, with no field left", async () => {
    await asks();
    await send();
    await rerender(null);
    await act(async () => ends.get("ask-1")!("lost"));
    await answer("lost");
    expect(textOf(sheet()!)).toContain("The connection to Studio was lost. Nothing changed.");
    expect(tree!.root.findAll((each) => each.type === "input")).toEqual([]);
  });

  it("#4146: a connection lost while the password is typed is said in the sheet, with nothing left of it", async () => {
    await asks();
    field.value = PASSWORD;
    const was = field;
    await rerender(null);
    await act(async () => ends.get("ask-1")!("lost"));
    expect(textOf(sheet()!)).toContain("The connection to Studio was lost. Nothing changed.");
    expect(tree!.root.findAll((each) => each.type === "input")).toEqual([]);
    expect(was.value).toBe("");
    expect(JSON.stringify(sent)).not.toContain(PASSWORD);
    // Back again, it is asked for anew at a press.
    await rerender("engine 1 2");
    await act(async () => (sheet()!.props.onClose as () => void)());
    found = { kind: "asks", id: "ask-2", account: "maria" };
    await press("Mark as yours");
    expect(field.value).toBe("");
    expect(textOf(sheet()!)).not.toContain("lost");
  });

  it("#4146: an answer nobody heard is read once the connection is back", async () => {
    await asks();
    await send();
    await rerender(null);
    await answer("unknown");
    expect(textOf(sheet()!)).toContain("The connection broke before Studio answered.");
    mark = { kind: "mine" };
    await rerender("engine 1 2");
    expect(textOf(sheet()!)).toContain("Studio now knows this Mac is yours.");
  });

  it("#4146: opened from a chat or a notice, the row has the keyboard and no password is asked for", async () => {
    mark = { kind: "offered", by: "password" };
    await act(async () => {
      tree = create(
        createElement(OwnMark, {
          ...(view().props as Parameters<typeof OwnMark>[0]),
          opened: true,
        }),
        { createNodeMock: () => ({ focus: () => {}, querySelector: () => null }) },
      );
    });
    expect(row()).toBeDefined();
    expect(sheet()).toBeUndefined();
    expect(sent).toEqual([{ type: "ownMark" }]);
  });

  it("#4146: a computer that asks for more than a password has the command under Other ways", async () => {
    await asks();
    await send();
    await answer("asks-more");
    expect(textOf(sheet()!)).toContain(
      "Studio asks for a second step that Clawtrate can't show here.",
    );
    expect(textOf(sheet()!)).not.toContain("Terminal");
    await press("Other ways");
    expect(textOf(sheet()!)).toContain("ABCD 2345");
    expect(buttons(sheet()!)).toEqual(["Copy command", "Open Terminal"]);
  });

  const NOT_THE_ONE = {
    "other-program":
      "Clawtrate on Studio doesn't look the way this Mac expects, so nothing was sent. Set it up again there, then mark this Mac.",
    unproven: "Clawtrate couldn't make sure that this is Studio, so no password was sent.",
  } as const;
  it.each([
    ["other-program", "before the password is asked for"],
    ["other-program", "after it was given"],
    ["unproven", "before the password is asked for"],
    ["unproven", "after it was given"],
  ] as const)(
    "#4146: with %s found %s, the sheet says what helps and has the other ways",
    async (kind, when) => {
      if (when.startsWith("before")) {
        found = { kind };
        await asks();
      } else {
        await asks();
        await send();
        await answer(kind);
      }
      expect(textOf(sheet()!)).toContain(NOT_THE_ONE[kind]);
      expect(tree!.root.findAll((each) => each.type === "input")).toEqual([]);
      await press("Other ways");
      expect(textOf(sheet()!)).toContain("ABCD 2345");
    },
  );

  it("#4146: where it can't be told what the computer asks for, that is said, with the other ways", async () => {
    await asks();
    await send();
    await answer("cant-tell");
    expect(textOf(sheet()!)).toContain(
      "Clawtrate can't tell what Studio will ask for, so no password was sent.",
    );
    await press("Other ways");
    expect(textOf(sheet()!)).toContain("ABCD 2345");
  });

  it("#4146: closed, the field is emptied and the host told, and a run that goes is called off", async () => {
    await asks();
    const stops = () => sent.filter(({ type }) => type === "ownMarkStop").length;
    field.value = PASSWORD;
    const was = field;
    await press("Cancel");
    expect(sheet()).toBeUndefined();
    expect(was.value).toBe("");
    expect(stops()).toBe(1);
    await press("Mark as yours");
    await send();
    await press("Cancel");
    expect(stops()).toBe(2);
    // The yes was given already: the row says so.
    mark = { kind: "mine" };
    await answer("marked");
    expect(sheet()).toBeUndefined();
    expect(textOf(row()!)).toContain("Yours");
  });
});
