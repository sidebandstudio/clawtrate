// The parts of @expo/ui/swift-ui the app draws with, for a test without the native runtime: each
// view is a host element named after it, holding its props, so a test presses a Button by calling
// its onPress and flips a Toggle by calling its onIsOnChange. Modifiers are in expo-ui-modifiers.ts.

import { createElement, type ReactNode } from "react";

export const Button = "Button";
export const HStack = "HStack";
export const Host = "Host";
export const LabeledContent = "LabeledContent";
export const List = "List";
export const Menu = "Menu";
export const Section = "Section";
export const Text = "Text";
export const Toggle = "Toggle";
export const VStack = "VStack";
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
export const ContentUnavailableView = ({ actions, ...props }: { actions?: ReactNode }) =>
  createElement("ContentUnavailableView", props, actions);
