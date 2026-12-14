import { createElement, Fragment, type ReactNode } from "react";

export function FlatList<T>({
  data,
  renderItem,
  keyExtractor,
  ListFooterComponent,
  ...props
}: {
  data: readonly T[];
  renderItem: (info: { item: T; index: number }) => ReactNode;
  keyExtractor: (item: T, index: number) => string;
  ListFooterComponent?: ReactNode;
}) {
  return createElement(
    "ScrollView",
    { ...props, data },
    data.map((item, index) =>
      createElement(Fragment, { key: keyExtractor(item, index) }, renderItem({ item, index })),
    ),
    ListFooterComponent,
  );
}
