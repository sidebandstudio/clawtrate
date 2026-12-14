// In a narrow column a command card's line is one run of text in one typeface, "Ran cat
// AGENTS.md", not its program beside the icon and the rest on the next line (#2811). A long one
// wraps over two lines and ends with an ellipsis; opened, it is whole. Every text is invented.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { ActionCall } from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { ActionEnvContext, ActionGroup, type ActionEnv } from "../src/actions/ActionCards.tsx";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Node | string)[];
  findAll(test: (node: Node) => boolean): Node[];
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { root: Node };
  act(work: () => void): void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const css = readFileSync(new URL("../src/actions/actions.css", import.meta.url), "utf8");
const narrow = css.slice(css.indexOf("@container cards (max-width: 560px)"));

const env: ActionEnv = {
  taskKey: "agent:otto:notes",
  sessionKey: "agent:otto:notes",
  ctx: {},
  stepOf: () => undefined,
  rawState: () => {
    throw new Error("Nothing is opened.");
  },
  lost: false,
  readOnly: false,
  effort: null,
  arriving: () => "first",
  drew: () => {},
};

const call = (id: string, name: string, args: Record<string, unknown>): ActionCall => ({
  id,
  name,
  args,
  status: "returned",
  isError: false,
  text: "ok",
  details: name === "exec" ? { exitCode: 0 } : {},
  commandBearing: name === "exec",
  startedAt: 1_000,
  endedAt: 1_600,
  fromHistory: true,
});

const drawn = (c: ActionCall) => {
  let drawing!: ReturnType<typeof create>;
  act(() => {
    drawing = create(
      createElement(
        ActionEnvContext.Provider,
        { value: env },
        createElement(ActionGroup, { members: [{ call: c, thought: null }], revision: 0 }),
      ),
    );
  });
  return drawing.root;
};
const classed = (node: Node, name: string) => node.findAll((each) => each.props.className === name);

/** The CSS block of one selector inside the narrow container query. */
const rule = (selector: string) => {
  const at = narrow.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return narrow.slice(at, narrow.indexOf("}", at));
};

describe("#2811 F-430: a narrow command card keeps its command on one line", () => {
  it("marks a command card, and holds its sentence and detail in one line", () => {
    const card = drawn(call("c1", "exec", { command: "cat AGENTS.md" }));
    const [details] = card.findAll((each) => each.type === "details");
    expect(details!.props["data-command"]).toBe("");
    const [line] = card.findAll((each) => each.props.className === "action-line");
    expect(classed(line!, "action-object").map((each) => each.children)).toEqual([["cat"]]);
    expect(classed(line!, "mono").map((each) => each.children)).toEqual([["AGENTS.md"]]);
    const [read] = drawn(call("c2", "read", { path: "notes/space.md" })).findAll(
      (each) => each.type === "details",
    );
    expect(read!.props["data-command"]).toBeUndefined();
  });

  it("draws the line as one clamped run, the program and the rest in the mono face", () => {
    expect(rule(".action[data-command] .action-line")).toContain("-webkit-line-clamp: 2");
    expect(rule(".action[data-command] :is(.action-sentence, .action-detail)")).toContain(
      "display: inline",
    );
    expect(rule(".action[data-command] :is(.action-object, .action-detail .mono)")).toContain(
      "font-family: var(--font-mono)",
    );
    const open = rule(".action[open][data-command] .action-line");
    expect(open).toContain("display: block");
    expect(open).toContain("user-select: text");
  });
});
