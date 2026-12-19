// The parts of @expo/ui/swift-ui the app draws with, for a test without the native runtime: each
// view is a host element named after it, holding its props, so a test presses a Button by calling
// its onPress and flips a Toggle by calling its onIsOnChange. Modifiers are in expo-ui-modifiers.ts.

import { createElement, useEffect, useState, type ReactNode } from "react";

export const Button = "Button";
export const DatePicker = "DatePicker";
export const DisclosureGroup = "DisclosureGroup";
export const Form = "Form";
export const Gauge = "Gauge";
export const HStack = "HStack";
export const Host = "Host";
export const Image = "Image";
export const LabeledContent = "LabeledContent";
export const List = "List";
export const NavigationDestination = "NavigationDestination";
export const NavigationLink = "NavigationLink";
export const NavigationStack = "NavigationStack";
export const Picker = "Picker";
export const ProgressView = "ProgressView";
export const RNHostView = "RNHostView";
export const Spacer = "Spacer";
export const Text = "Text";
export const TextField = "TextField";
export const Toggle = "Toggle";
export const ToolbarItem = "ToolbarItem";
export const VStack = "VStack";
/** A plain holder of the value: a test reads a text field's words from `text.value`. */
export function useNativeState<T>(initial: T) {
  const [state] = useState(() => ({
    value: initial,
    get() {
      return this.value;
    },
    set(next: T) {
      this.value = next;
    },
    onChange: null,
  }));
  return state;
}
// A view with slots or views in its props is a function, since a host element's name can't hold
// them or draw them.
const host = (name: string) => (props: object) => createElement(name, props);
export const ContextMenu = Object.assign(host("ContextMenu"), {
  Items: "ContextMenu.Items",
  Trigger: "ContextMenu.Trigger",
});
export const SwipeActions = Object.assign(host("SwipeActions"), {
  Actions: "SwipeActions.Actions",
});
export const Toolbar = Object.assign(host("Toolbar"), { Content: "Toolbar.Content" });
// A section's header and footer are views, drawn around its rows.
export const Section = ({
  header,
  footer,
  children,
  ...props
}: {
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) => createElement("Section", props, header, children, footer);
// A menu's label may be views, drawn ahead of its items.
export const Menu = ({ label, children, ...props }: { label: ReactNode; children: ReactNode }) =>
  createElement("Menu", { label, ...props }, typeof label === "string" ? null : label, children);
// The sheet's views are drawn while it is presented; taken down, it says it has gone, as the
// system does once its animation ends.
export function BottomSheet({
  isPresented,
  onDismiss,
  children,
  ...props
}: {
  isPresented: boolean;
  onDismiss?: () => void;
  children?: ReactNode;
}) {
  useEffect(() => {
    if (!isPresented) onDismiss?.();
  }, [isPresented, onDismiss]);
  return createElement("BottomSheet", { isPresented, ...props }, isPresented ? children : null);
}
export const ContentUnavailableView = ({ actions, ...props }: { actions?: ReactNode }) =>
  createElement("ContentUnavailableView", props, actions);
