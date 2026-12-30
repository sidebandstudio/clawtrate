// The parts of @expo/ui/swift-ui the app draws with, for a test without the native runtime: each
// view is a host element named after it, holding its props, so a test presses a Button by calling
// its onPress and flips a Toggle by calling its onIsOnChange. Modifiers are in expo-ui-modifiers.ts.
// A NavigationStack draws its root and the destinations its path names, each page under the front
// one hidden from VoiceOver as the system's are; a NavigationLink's onPress pushes its value, and
// Back is the stack's onPathChange called with its path less the front page.

import {
  Children,
  createContext,
  createElement,
  isValidElement,
  useContext,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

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
export const Picker = "Picker";
export const ProgressView = "ProgressView";
export const RNHostView = "RNHostView";
export const Spacer = "Spacer";
export const Text = "Text";
export const Toggle = "Toggle";
export const ToolbarItem = "ToolbarItem";
export const VStack = "VStack";
export const ZStack = "ZStack";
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
export const Background = Object.assign(host("Background"), { Content: "Background.Content" });
export const TextField = Object.assign(host("TextField"), { Placeholder: "TextField.Placeholder" });
export const ContextMenu = Object.assign(host("ContextMenu"), {
  Items: "ContextMenu.Items",
  Trigger: "ContextMenu.Trigger",
});
export const SwipeActions = Object.assign(host("SwipeActions"), {
  Actions: "SwipeActions.Actions",
});
// A section's header and footer are views, drawn around its rows.
export const Section = ({
  header,
  footer,
  children,
  ...props
}: {
  header?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
}) => createElement("Section", props, header, children, footer);
// A menu's label may be views, drawn ahead of its items.
// A view label is drawn as a child, not kept in props, so the tree still prints as JSON.
export const Menu = ({ label, children, ...props }: { label: ReactNode; children: ReactNode }) =>
  typeof label === "string"
    ? createElement("Menu", { label, ...props }, children)
    : createElement("Menu", props, label, children);
export const ContentUnavailableView = ({ actions, ...props }: { actions?: ReactNode }) =>
  createElement("ContentUnavailableView", props, actions);
export const Toolbar = Object.assign(host("Toolbar"), { Content: "Toolbar.Content" });

const Path = createContext<{
  path: string[];
  onPathChange?: ((path: string[]) => void) | undefined;
}>({ path: [] });

export function NavigationDestination({ value, children }: { value: string; children: ReactNode }) {
  const { path } = useContext(Path);
  const covered = path.at(-1) !== value;
  return createElement(
    "NavigationDestination",
    { value, accessibilityElementsHidden: covered },
    children,
  );
}

export function NavigationStack({
  path = [],
  onPathChange,
  children,
  ...props
}: {
  path?: string[];
  onPathChange?: (path: string[]) => void;
  children: ReactNode;
}) {
  const all = Children.toArray(children);
  const isDestination = (child: unknown): child is ReactElement<{ value: string }> =>
    isValidElement(child) && child.type === NavigationDestination;
  const destinations = all.filter(isDestination);
  return createElement(
    Path.Provider,
    { value: { path, onPathChange } },
    createElement(
      "NavigationStack",
      { ...props, path, onPathChange },
      createElement(
        "NavigationRoot",
        { accessibilityElementsHidden: path.length > 0 },
        all.filter((child) => !isDestination(child)),
      ),
      path.flatMap((value) => destinations.filter((child) => child.props.value === value)),
    ),
  );
}

export function NavigationLink({ value, ...props }: { value: string; children: ReactNode }) {
  const { path, onPathChange } = useContext(Path);
  return createElement("NavigationLink", {
    ...props,
    value,
    onPress: () => onPathChange?.([...path, value]),
  });
}
