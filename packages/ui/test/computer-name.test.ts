// Settings › Computers › another computer, its Name row (#4178): what Rename sends, what each answer
// says, and that a failure keeps what was typed. Mounted through the real hook, with the host's
// answers made here. Every name is made up.
import type { BridgeCommand, ClawtrateBridge, MachineResult } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, type ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAllByProps(props: Record<string, unknown>): Instance[];
  findAllByType(type: string): Instance[];
};
type Renderer = { root: Instance; toJSON(): unknown; update(element: unknown): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options?: { createNodeMock(element: { type: string }): unknown },
  ): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { useComputerName } = await import("../src/setup/ComputerName.tsx");

const hadDocument = "document" in globalThis;
beforeAll(() => {
  if (!hadDocument) (globalThis as { document?: unknown }).document = { activeElement: null };
});
afterAll(() => {
  if (!hadDocument) delete (globalThis as { document?: unknown }).document;
});

type Named = { homeId: string; name: string; ownName: string; called?: string };
const HOMELAB: Named = { homeId: "home-homelab", name: "homelab", ownName: "homelab" };
const DEN: Named = { ...HOMELAB, name: "Den", called: "Den" };

let sent: BridgeCommand[] = [];
let said: string[] = [];
let gone = 0;
let answer: () => Promise<MachineResult>;
let shown: Renderer;
beforeEach(() => {
  sent = [];
  said = [];
  gone = 0;
  answer = async () => ({ state: "renamed" });
  bridge = {
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return answer();
    },
  } as unknown as ClawtrateBridge;
});
afterEach(() => vi.restoreAllMocks());

function Row({ computer }: { computer: Named }): ReactNode {
  return useComputerName({
    computer,
    announce: (text) => said.push(text),
    onGone: () => gone++,
  });
}
const open = (computer: Named) =>
  act(() => {
    shown = create(createElement(Row, { computer }));
  });
const field = () => shown.root.findAllByType("input")[0];
const text = () => JSON.stringify(shown.toJSON());
const problem = () =>
  shown.root.findAllByProps({ "data-testid": "computer-name-problem" })[0]?.props.children;
/** Rename, then `typed` in its field, saved with Enter. */
async function rename(typed: string) {
  const button = shown.root.findAllByType("button")[0]!;
  await act(() => (button.props.onClick as () => void)());
  await act(() =>
    (field()!.props.onChange as (event: object) => void)({ target: { value: typed } }),
  );
  await act(async () => {
    const [form] = shown.root.findAllByType("form");
    (form!.props.onSubmit as (event: object) => void)({ preventDefault() {} });
  });
}
const command = (name: string | null) => ({
  type: "otherComputerRename",
  homeId: "home-homelab",
  name,
});

describe("#4178: Rename on another computer's page", () => {
  it("#4178: sends the name typed for that computer, closes the field and says so", async () => {
    await open(HOMELAB);
    await rename("  Den  ");
    expect(sent).toEqual([command("Den")]);
    expect(field()).toBeUndefined();
    expect(said).toEqual(["Renamed to Den"]);
  });

  it("#4178: the field starts with the person's name, its own name as the placeholder", async () => {
    await open(DEN);
    const button = shown.root.findAllByType("button")[0]!;
    await act(() => (button.props.onClick as () => void)());
    expect(field()!.props).toMatchObject({ value: "Den", placeholder: "homelab" });
  });

  it.each(["", "   ", "homelab"])(
    "#4178: %j goes back to its own name, and says that name",
    async (typed) => {
      await open(DEN);
      await rename(typed);
      expect(sent).toEqual([command(null)]);
      expect(said).toEqual(["Renamed to homelab"]);
    },
  );

  it("#4178: a name left as it was closes the field and sends nothing", async () => {
    await open(DEN);
    await rename("Den");
    expect(sent).toEqual([]);
    expect(field()).toBeUndefined();
  });

  it("#4178: a name that can't be used says why, keeps the text and sends nothing", async () => {
    await open(HOMELAB);
    await rename("x".repeat(61));
    expect(sent).toEqual([]);
    expect(field()!.props.value).toBe("x".repeat(61));
    expect(problem()).toBe("That name can't be used. Use one line of up to 60 characters.");
  });

  it("#4178: while a new name is typed its own name stays in sight, and the field is told of it and of a refusal", async () => {
    await open(DEN);
    const button = shown.root.findAllByType("button")[0]!;
    await act(() => (button.props.onClick as () => void)());
    const own = shown.root.findAllByType("small")[0]!;
    expect(own.props.children).toBe("Its own name is homelab.");
    expect(field()!.props["aria-describedby"]).toBe(own.props.id);
    expect(field()!.props["aria-invalid"]).toBeUndefined();
    await act(() =>
      (field()!.props.onChange as (event: object) => void)({ target: { value: "x".repeat(61) } }),
    );
    await act(() => {
      const [form] = shown.root.findAllByType("form");
      (form!.props.onSubmit as (event: object) => void)({ preventDefault() {} });
    });
    const [line] = shown.root.findAllByProps({ "data-testid": "computer-name-problem" });
    expect(field()!.props["aria-describedby"]).toBe(`${own.props.id} ${line!.props.id}`);
    expect(field()!.props["aria-invalid"]).toBe(true);
  });

  it("#4178: Rename keeps the keyboard when the card around it is drawn again, and takes it from nowhere else", async () => {
    const page = document as unknown as { activeElement: object | null };
    const drawn: object[] = [];
    // Each button and field a ref is given for. The one before it left the page, and the keyboard
    // with it if it was there.
    const createNodeMock = ({ type }: { type: string }) => {
      if (page.activeElement !== null && drawn.includes(page.activeElement))
        page.activeElement = null;
      const node = {
        tagName: type.toUpperCase(),
        focus() {
          page.activeElement = node;
        },
      };
      drawn.push(node);
      return node;
    };
    function Page({ card }: { card: string }): ReactNode {
      const row = useComputerName({ computer: HOMELAB, announce: null, onGone() {} });
      return createElement("div", { key: card }, row);
    }
    const draw = (card: string) => act(() => shown.update(createElement(Page, { card })));
    try {
      await act(() => {
        shown = create(createElement(Page, { card: "connected" }), { createNodeMock });
      });
      // Opening the page, or its card changing, puts it nowhere.
      expect(page.activeElement).toBeNull();
      await draw("trying");
      expect(page.activeElement).toBeNull();

      page.activeElement = drawn.at(-1)!;
      await draw("ended");
      expect(drawn).toHaveLength(3);
      expect(page.activeElement).toBe(drawn[2]);

      const elsewhere = {};
      page.activeElement = elsewhere;
      await draw("connected");
      expect(page.activeElement).toBe(elsewhere);
    } finally {
      page.activeElement = null;
    }
  });

  it.each<[string, () => Promise<MachineResult>, string]>([
    [
      "a write that failed",
      async () => ({ state: "save-failed" }),
      "Clawtrate couldn't rename homelab. Nothing changed.",
    ],
    [
      "an answer it can't tell",
      async () => ({ state: "unconfirmed" }),
      "Clawtrate couldn't confirm whether homelab was renamed.",
    ],
    [
      "an answer that never came",
      () => Promise.reject(new Error("made up")),
      "Clawtrate couldn't confirm whether homelab was renamed.",
    ],
  ])("#4178: %s says so under the field and keeps the text", async (_, answered, line) => {
    answer = answered;
    await open(HOMELAB);
    await rename("Den");
    expect(problem()).toBe(line);
    expect(field()!.props).toMatchObject({ value: "Den", readOnly: false });
    expect(said).toEqual([]);
  });

  it("#4178: one no longer listed is said on the list", async () => {
    answer = async () => ({ state: "not-found" });
    await open(HOMELAB);
    await rename("Den");
    expect(gone).toBe(1);
    expect(said).toEqual([]);
  });

  it("#4178: a second Save while the first is held sends nothing, and an answer for another page does nothing", async () => {
    const held = Promise.withResolvers<MachineResult>();
    answer = () => held.promise;
    await open(HOMELAB);
    await rename("Den");
    expect(field()!.props.readOnly).toBe(true);
    expect(text()).toContain("Saving…");
    await act(() => {
      const [form] = shown.root.findAllByType("form");
      (form!.props.onSubmit as (event: object) => void)({ preventDefault() {} });
    });
    expect(sent).toHaveLength(1);
    const other = { homeId: "home-mini", name: "mini", ownName: "mini" };
    await act(() => shown.update(createElement(Row, { computer: other })));
    await act(async () => held.resolve({ state: "not-found" }));
    expect(gone).toBe(0);
    expect(field()).toBeUndefined();
  });
});
