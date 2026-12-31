// The few live frames a conversation has (`live-frame.ts`), shared by the pages in its replies.
import { createRequire } from "node:module";
import { createElement, Fragment } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ReplyPageView } from "../src/work/ReplyPage.tsx";

// The renderer the phone app's tests use, taken from where it is installed.
type Instance = { props: Record<string, unknown>; children: (Instance | string)[] };
type Renderer = {
  root: { findAllByType(type: string): Instance[]; findAllByProps(props: object): Instance[] };
  unmount(): void;
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): Renderer; act(work: () => void): void };

// The reply's frame is drawn through a portal, which this renderer draws in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));

afterEach(() => vi.unstubAllGlobals());

it("#1417: pages in replies that can't be shown leave their room to one that can", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("document", { createElement: () => ({}) });
  const read: string[] = [];
  vi.stubGlobal(
    "DOMParser",
    class {
      parseFromString(text: string) {
        read.push(text);
        if (text.startsWith("broken")) throw new Error("not read");
        return {
          querySelectorAll: () => [],
          createElement: () => ({ setAttribute() {} }),
          head: { prepend() {} },
          documentElement: { outerHTML: text },
        };
      }
    },
  );
  const texts = ["broken 1", "broken 2", "broken 3", "whole"];
  let drawn!: Renderer;
  act(() => {
    drawn = create(
      createElement(
        Fragment,
        null,
        ...texts.map((text) =>
          createElement(ReplyPageView, {
            key: text,
            id: text,
            text,
            page: { kind: "html" } as never,
            expanded: false,
            onClose: () => {},
          }),
        ),
      ),
    );
  });
  expect(
    drawn.root.findAllByProps({ className: "reply-frame-note" }).map((n) => n.children),
  ).toEqual(
    Array.from({ length: 3 }, () => [
      "Couldn’t show this preview. Choose Source to read the code.",
    ]),
  );
  expect(drawn.root.findAllByType("iframe").map((frame) => frame.props.srcDoc)).toEqual([
    "<!doctype html>whole",
  ]);
  // Each was read once: giving the room away doesn't start it again.
  expect(read.toSorted()).toEqual(texts);
  act(() => drawn.unmount());
});
