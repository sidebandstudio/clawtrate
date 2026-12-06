import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { NameValueRow } from "../src/components/NameValueRow.tsx";
import { Dot, Txt } from "../src/components/ui.tsx";

vi.mock("react-native", () => ({ Text: "Text", View: "View" }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let rendered: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => rendered?.unmount());
  rendered = undefined;
});

it("F-685: a name takes the spare space and the value can move intact to the next line", async () => {
  await act(async () => {
    rendered = create(
      createElement(NameValueRow, { label: "Model", value: "Default", testID: "row" }),
    );
  });
  const row = rendered!.root.find(
    (node) => String(node.type) === "View" && node.props.testID === "row",
  );
  const [label, value] = row.children;
  expect(row.props.style[0]).toMatchObject({ flexDirection: "row", flexWrap: "wrap" });
  expect(label).toMatchObject({
    type: Txt,
    props: {
      children: "Model",
      style: [undefined, { flexGrow: 1, flexShrink: 0, maxWidth: "100%" }],
    },
  });
  expect(value).toMatchObject({
    props: { style: { flexShrink: 0, maxWidth: "100%" } },
  });
  expect(row.findAllByType(Dot)).toHaveLength(0);
});

it("F-685: the state dot and its words travel together", async () => {
  await act(async () => {
    rendered = create(
      createElement(NameValueRow, {
        label: "State",
        state: { label: "Connected", tone: "connected" },
        stateID: "gateway-state",
      }),
    );
  });
  const state = rendered!.root.find(
    (node) => String(node.type) === "View" && node.props.testID === "gateway-state",
  );
  expect(state.children).toMatchObject([
    { type: Dot, props: { tone: "connected" } },
    { type: Txt, props: { children: "Connected" } },
  ]);
});
