// A routine's run shown under Routines reads its chat as its open chat would be read (#5470).
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it } from "vitest";
import type { RunConversation } from "@clawtrate/core";
import type { Read } from "../src/routines/read.ts";
import { useReadRun } from "../src/routines/readRun.ts";

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { update(element: unknown): void };
  act(work: () => Promise<void> | void): Promise<void>;
};

const LOADING: Read<RunConversation> = { status: "loading" };
const conversation = (readsChat: boolean, message = "Look."): RunConversation => ({
  ...{ status: "kept", message, messageCut: false, items: [], omitted: 0 },
  ...(readsChat && { readThrough: 12 }),
});
/** The run as it was read: `whole` when it has ended and nothing newer is in its chat. */
const run = (whole: boolean): Read<RunConversation> => ({
  status: "ready",
  value: conversation(whole),
});

/** A run's view, on screen and connected unless `show` says otherwise; opened with `opened`. */
async function view(opened: Partial<Shown> = {}) {
  type Again = () => Promise<RunConversation>;
  const said: string[] = [];
  const through: (number | undefined)[] = [];
  let again: Again = async () => conversation(true);
  let drawn!: Read<RunConversation>;
  let now: Shown = { ...{ read: LOADING, connected: true, shown: true }, mark: null, kept: [] };
  function View(props: Shown) {
    drawn = useReadRun(
      { key: "tides", mark: props.mark, unread: props.unread === true },
      props.read,
      () => (said.push("again"), again()),
      props.connected,
      {
        shown: props.shown,
        kept: new Set(props.kept),
        read: (key, _mark, sequence) => {
          through.push(sequence);
          said.push(`reads ${key}`);
        },
      },
    );
    return null;
  }
  let tree!: ReturnType<typeof create>;
  now = { ...now, ...opened };
  await act(() => void (tree = create(createElement(View, now))));
  const show = async (next: Partial<Shown>) => {
    now = { ...now, ...next };
    await act(async () => tree.update(createElement(View, now)));
  };
  return { said, through, show, drawn: () => drawn, answer: (next: Again) => void (again = next) };
}
type Shown = {
  read: Read<RunConversation>;
  connected: boolean;
  shown: boolean;
  /** When the chat was marked as unread by hand, on any device, and the chats marked here. */
  mark: number | null;
  unread?: boolean;
  kept: string[];
};

it("#6366: reading a run uses the last event in the conversation shown", async () => {
  const { show, through } = await view();
  const shown = { ...conversation(true), readThrough: 41 };
  await show({ read: { status: "ready", value: shown } });
  expect(through).toEqual([41]);
});

it.each([false, true])(
  "#6366: after a lost read, refresh a still-unread run before reading again (new reply: %s)",
  async (newer) => {
    const { show, said, answer } = await view({ read: run(true), unread: true, mark: 7 });
    await show({ connected: false });
    answer(async () => conversation(!newer));
    await show({ connected: true });
    expect(said).toEqual(
      newer ? ["reads tides", "again"] : ["reads tides", "again", "reads tides"],
    );
  },
);

it("#5470: a run reads its chat once it is shown in full, and only once", async () => {
  const { said, show } = await view();
  // Still at work, or with something newer in its chat.
  await show({ read: run(false) });
  expect(said).toEqual([]);
  await show({ read: LOADING });
  await show({ read: run(true) });
  expect(said).toEqual(["reads tides"]);
  await show({ read: LOADING });
  await show({ read: run(true) });
  await show({ shown: false });
  await show({ shown: true });
  expect(said).toEqual(["reads tides"]);
});

it("#5470: a run whose text couldn't be read leaves its chat unread", async () => {
  const { said, show } = await view();
  await show({ read: { status: "error", error: "No answer in 30 seconds." } });
  const none = { status: "none", reason: "too-long", error: null } as const;
  await show({ read: { status: "ready", value: none } });
  expect(said).toEqual([]);
});

for (const [what, away, back] of [
  ["a hidden window", { shown: false }, { shown: true }],
  ["no connection", { connected: false }, { connected: true }],
] as const) {
  it(`#5470: with ${what} as the run ends nothing is sent; once it is back, the run is read again and then its chat`, async () => {
    const { said, show, drawn, answer } = await view({ read: run(false) });
    await show(away);
    await show({ read: run(true) });
    expect(said).toEqual([]);
    answer(async () => conversation(true, "Look again."));
    await show(back);
    expect(said).toEqual(["again", "reads tides"]);
    // The person sees what was read last.
    expect(drawn()).toMatchObject({ status: "ready", value: { message: "Look again." } });
    await show(away);
    await show(back);
    expect(said).toHaveLength(2);
  });

  it(`#5470: with ${what} as the run ends, something newer in its chat since leaves it unread`, async () => {
    const { said, show, answer } = await view({ ...away });
    await show({ read: run(true) });
    answer(async () => conversation(false));
    await show(back);
    expect(said).toEqual(["again"]);
  });
}

it("#5470: a window hidden again before the answer waits for the next time, and a failed answer reads nothing", async () => {
  const { said, show, drawn, answer } = await view({ shown: false });
  await show({ read: run(true) });
  const slow = Promise.withResolvers<RunConversation>();
  answer(() => slow.promise);
  await show({ shown: true });
  await show({ shown: false });
  slow.resolve(conversation(true));
  answer(async () => Promise.reject(new Error("No answer in 30 seconds.")));
  await show({ shown: true });
  expect(said).toEqual(["again", "again"]);
  expect(drawn().status).toBe("ready");
  answer(async () => conversation(true));
  await show({ shown: false });
  await show({ shown: true });
  expect(said).toEqual(["again", "again", "again", "reads tides"]);
});

it("#5470: a chat marked as unread by hand while the run is at work stays so; one marked before is read", async () => {
  for (const marked of [{ mark: 7 }, { kept: ["tides"] }]) {
    const during = await view({ read: run(false) });
    await during.show(marked);
    await during.show({ read: run(true) });
    expect(during.said).toEqual([]);
    const before = await view(marked);
    await before.show({ read: run(true) });
    expect(before.said).toEqual(["reads tides"]);
    // Marked again since it was opened.
    const both = await view({ mark: 5 });
    await both.show(marked);
    await both.show({ read: run(true) });
    expect(both.said).toEqual([]);
  }
});
