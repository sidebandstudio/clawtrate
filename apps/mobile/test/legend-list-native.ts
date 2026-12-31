// The chat's list and the keyboard's views in the unit tests. The list draws every row, in order,
// in a scroll view the test lays out as it would the screen, its props, rows included, on the
// scroll view for the test to read; what the chat asks of the list goes to the scroll view's own
// methods. The list places no row of its own, so each row is where its layout says. The
// keyboard's views are plain.

import { createElement, Fragment, type ReactNode, type Ref } from "react";

type Scroller = {
  setVisibleContentAnchorOffset?: (change: (offset: number) => number) => void;
  scrollToKey?: (target: { key: string }) => void;
  scrollTo?: (to: { y: number; animated?: boolean | undefined }) => void;
  scrollToEnd?: (options?: { animated?: boolean }) => void;
  cancelScroll?: () => void;
};

type ListProps = {
  ref?: Ref<unknown>;
  data: readonly unknown[];
  renderItem: (info: { item: unknown; index: number }) => ReactNode;
  keyExtractor: (item: unknown, index: number) => string;
  ListHeaderComponent?: ReactNode;
  ListFooterComponent?: ReactNode;
  extraData?: unknown;
} & Record<string, unknown>;

export function legendListKeyboard() {
  return {
    // No hooks, so a test that draws the chat by hand draws it too.
    KeyboardAwareLegendList({
      ref,
      ListHeaderComponent,
      ListFooterComponent,
      extraData: _extraData,
      ...props
    }: ListProps) {
      const { data, renderItem, keyExtractor } = props;
      let view: Scroller | null = null;
      const list = {
        scrollToOffset: ({ offset, animated }: { offset: number; animated?: boolean }) =>
          view?.scrollTo?.({ y: offset, animated }),
        scrollToEnd: (options?: { animated?: boolean }) => view?.scrollToEnd?.(options),
        cancelScroll: () => view?.cancelScroll?.(),
        scrollToKey: (target: { key: string }) => view?.scrollToKey?.(target),
        setVisibleContentAnchorOffset: (change: (offset: number) => number) =>
          view?.setVisibleContentAnchorOffset?.(change),
        getState: () => ({
          positionByKey: () => undefined,
          indexByKey: (key: string) => {
            const index = data.findIndex((item, i) => keyExtractor(item, i) === key);
            return index < 0 ? undefined : index;
          },
        }),
        getNativeScrollRef: () => view,
      };
      const attach = (node: Scroller | null) => {
        view = node;
        if (typeof ref === "function") ref(node && list);
        else if (ref) (ref as { current: unknown }).current = node && list;
      };
      return createElement(
        "ScrollView",
        { ...props, ref: attach },
        ListHeaderComponent,
        data.map((item, index) =>
          createElement(Fragment, { key: keyExtractor(item, index) }, renderItem({ item, index })),
        ),
        ListFooterComponent,
      );
    },
  };
}

export function keyboardController() {
  return {
    KeyboardProvider: "KeyboardProvider",
    KeyboardStickyView: "KeyboardStickyView",
    KeyboardAvoidingView: "KeyboardAvoidingView",
    KeyboardAwareScrollView: "KeyboardAwareScrollView",
  };
}
