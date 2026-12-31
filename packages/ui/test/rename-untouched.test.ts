// A chat's name field that wasn't changed saves nothing (#7285), also when the chat got another name
// while it was open: from another device, or the one a new chat is given by itself. The real field,
// drawn with react-test-renderer. Every name is invented.
import type { Task } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { RenameField } from "../src/RailActions.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();

const chat = (title: string): Task => ({
  key: "t1",
  botId: "fern",
  sessionId: "t1",
  title,
  preview: null,
  updatedAt: 1,
  status: "done",
  unread: false,
});

/** The field of a chat called `title` as it opened. */
async function field(title: string, save: (label: string) => Promise<void> = async () => {}) {
  const onCommit = vi.fn(save);
  const onDone = vi.fn();
  const drawn = (now: string) => createElement(RenameField, { task: chat(now), onCommit, onDone });
  let tree!: ReturnType<typeof create>;
  await act(() => {
    tree = create(drawn(title), { createNodeMock: () => ({ focus() {}, select() {} }) });
  });
  const input = () =>
    tree.root.findAll(({ type }) => type === "input")[0]!.props as unknown as {
      value: string;
      onChange(event: unknown): void;
      onBlur(): void;
      onKeyDown(event: unknown): void;
    };
  return {
    onCommit,
    onDone,
    holds: () => input().value,
    named: (now: string) => act(() => tree.update(drawn(now))),
    type: (value: string) => act(() => input().onChange({ target: { value } })),
    clickAway: () => act(async () => input().onBlur()),
    enter: () =>
      act(async () =>
        input().onKeyDown({
          ...{ key: "Enter", nativeEvent: {}, stopPropagation() {}, preventDefault() {} },
        }),
      ),
  };
}

for (const leave of ["clickAway", "enter"] as const)
  it(`#7285: left by ${leave === "enter" ? "Enter" : "a click away"} and untouched, the field never puts back the name it opened with`, async () => {
    const open = await field("New task");
    await open.named("Bean trellis plan");
    expect(open.holds()).toBe("New task");
    await open[leave]();
    expect(open.onCommit).not.toHaveBeenCalled();
    // Its row takes the keyboard back, except after a click elsewhere (#7422).
    expect(open.onDone).toHaveBeenCalledExactlyOnceWith(leave === "enter");
  });

it("#7285: changed and put back as it was, or with only spaces around it, the field saves nothing", async () => {
  for (const typed of ["New task", "  New task "]) {
    const open = await field("New task");
    await open.named("Bean trellis plan");
    await open.type("New");
    await open.type(typed);
    await open.enter();
    expect(open.onCommit).not.toHaveBeenCalled();
    expect(open.onDone).toHaveBeenCalledExactlyOnceWith(true);
  }
});

it("#7285: a name the person typed is saved over one given meanwhile, once they have seen it", async () => {
  const open = await field("New task");
  await open.named("Bean trellis plan");
  await open.type(" Trellis ");
  // The first press says the name it has now (#7520).
  await open.enter();
  expect(open.onCommit).not.toHaveBeenCalled();
  await open.enter();
  expect(open.onCommit).toHaveBeenCalledExactlyOnceWith("Trellis", "Bean trellis plan");
  expect(open.onDone).toHaveBeenCalledExactlyOnceWith(true);
});

it("#7285: a typed name the chat has by now isn't saved again", async () => {
  const open = await field("New task");
  await open.type("Trellis");
  await open.named("Trellis");
  await open.clickAway();
  expect(open.onCommit).not.toHaveBeenCalled();
  expect(open.onDone).toHaveBeenCalledExactlyOnceWith(false);
});
