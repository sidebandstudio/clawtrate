import { createElement, Fragment, type ReactNode } from "react";

export function FlatList<T>({
  data,
  renderItem,
  keyExtractor,
  ListFooterComponent,
  initialNumToRender,
  ...props
}: {
  data: readonly T[];
  renderItem: (info: { item: T; index: number }) => ReactNode;
  keyExtractor: (item: T, index: number) => string;
  ListHeaderComponent?: ReactNode;
  ListFooterComponent?: ReactNode;
  initialNumToRender?: number;
}) {
  return createElement(
    "ScrollView",
    { ...props, data },
    // Home tests inspect the pull animation separately, outside the list.
    !("refreshControl" in props) && props.ListHeaderComponent,
    data
      .slice(0, initialNumToRender)
      .map((item, index) =>
        createElement(Fragment, { key: keyExtractor(item, index) }, renderItem({ item, index })),
      ),
    ListFooterComponent,
  );
}
