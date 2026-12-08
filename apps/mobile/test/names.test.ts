import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { Name, Txt } from "../src/components/ui.tsx";

const window = { fontScale: 3.12 };
vi.mock("react-native", () => ({
  Text: "Text",
  View: "View",
  useWindowDimensions: () => window,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let rendered: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => rendered?.unmount());
  rendered = undefined;
});

async function draw(props: Parameters<typeof Name>[0]) {
  await act(async () => {
    rendered = create(createElement(Name, props));
  });
  return rendered!.root;
}

it("F-427: a name on one line is one text that ends in …", async () => {
  const root = await draw({
    children: "Readingcheckforthebackupdrive",
    numberOfLines: 1,
    testID: "n",
  });
  const texts = root.findAllByType(Txt);
  expect(texts).toHaveLength(1);
  expect(texts[0]!.props).toMatchObject({
    children: "Readingcheckforthebackupdrive",
    numberOfLines: 1,
    testID: "n",
  });
  expect(texts[0]!.props.adjustsFontSizeToFit).toBeUndefined();
});

it("F-427: a wrapping name breaks only at its spaces, and a word longer than its line ends in …", async () => {
  const root = await draw({ children: "Juniper  Readingcheckforthebackupdrive", testID: "n" });
  const row = root.find((node) => String(node.type) === "View" && node.props.testID === "n");
  // Read as one text, with the whole name.
  expect(row.props).toMatchObject({
    accessible: true,
    accessibilityLabel: "Juniper  Readingcheckforthebackupdrive",
  });
  expect(row.props.style[0]).toMatchObject({ flexDirection: "row", flexWrap: "wrap" });
  // A space's width between the words, at this text size: Figtree's space is about 0.24 em.
  expect(row.props.style[0].columnGap).toBeCloseTo(15 * 3.12 * 0.245);
  const words = row.findAllByType(Txt);
  expect(words.map((word) => word.props.children)).toEqual([
    "Juniper",
    "Readingcheckforthebackupdrive",
  ]);
  for (const word of words) {
    // Each word is one line no wider than the name's line, so a long one ends in "…".
    expect(word.props).toMatchObject({
      numberOfLines: 1,
      ellipsizeMode: "tail",
      style: { maxWidth: "100%" },
    });
    // It never shrinks to fit.
    expect(word.props.adjustsFontSizeToFit).toBeUndefined();
    expect(word.props.minimumFontScale).toBeUndefined();
  }
});

it("a centered wrapping name centers its lines", async () => {
  const root = await draw({ children: "Two words", style: { textAlign: "center" }, testID: "n" });
  const row = root.find((node) => String(node.type) === "View" && node.props.testID === "n");
  expect(row.props.style[1]).toEqual({ justifyContent: "center" });
});

it("a name read right to left, or written without spaces, stays one text", async () => {
  for (const name of ["مساعد المنزل الذكي", "毎朝のバックアップと証明書の確認", "Otto 東京"]) {
    const root = await draw({ children: name, testID: "n" });
    const texts = root.findAllByType(Txt);
    expect(texts).toHaveLength(1);
    expect(texts[0]!.props).toMatchObject({ children: name, testID: "n" });
    expect(texts[0]!.props.numberOfLines).toBeUndefined();
    await act(async () => rendered?.unmount());
    rendered = undefined;
  }
});

it("a wrapping name breaks at a new line or a tab too, and draws every word", async () => {
  const root = await draw({ children: "Disk full\non the\tbox", testID: "n" });
  expect(root.findAllByType(Txt).map((word) => word.props.children)).toEqual([
    "Disk",
    "full",
    "on",
    "the",
    "box",
  ]);
});
