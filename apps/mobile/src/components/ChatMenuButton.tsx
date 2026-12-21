import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import { View, type StyleProp, type ViewProps, type ViewStyle } from "react-native";
import type { ChatMenu, ChatMenuChoice, MenuActions } from "../presentation/chat-menu.ts";
import { useTheme } from "../theme/index.ts";
import { roundFill } from "./ui.tsx";

type MenuButtonProps = ViewProps & {
  back?: boolean;
  /** An SF Symbol in place of the ellipsis, and the button's own test id. */
  symbol?: string;
  buttonId?: string;
  menu: ChatMenu;
  tint: string;
  focus: boolean;
  buttonLabel: string;
  onChoose: (event: { nativeEvent: ChatMenuChoice }) => void;
};

export type ContextMenuProps = {
  menu: ChatMenu;
  onChoose: (event: { nativeEvent: ChatMenuChoice }) => void;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
};

export const ChatMenuHost = createContext<{
  MenuButton: ComponentType<MenuButtonProps>;
  ContextMenu: ComponentType<ContextMenuProps>;
} | null>(null);

const FILL = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;

export function ChatMenuButton({
  round = false,
  ...props
}: MenuButtonProps & {
  /** Drawn as a round button is, its circle inside the button's touch area. */
  round?: boolean;
}) {
  const host = useContext(ChatMenuHost);
  const theme = useTheme();
  const shown = round ? { ...props, style: FILL } : props;
  // The component renderer has no UIKit control.
  const button = host ? (
    <host.MenuButton {...shown} />
  ) : (
    <View
      {...shown}
      testID={props.buttonId ?? (props.back ? "back" : "chat-more")}
      accessibilityLabel={props.buttonLabel}
    />
  );
  if (!round) return button;
  return (
    <View style={[props.style, { alignItems: "center", justifyContent: "center" }]}>
      <View testID="round-fill" pointerEvents="none" style={roundFill(theme)} />
      {button}
    </View>
  );
}

/**
 * `children`, held: the system's context menu of `context`'s offer, the children its preview. The
 * component renderer draws a plain view with the offer, for a check to choose from.
 */
export function HeldMenu({
  context,
  style,
  children,
}: {
  context: MenuActions | undefined;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const host = useContext(ChatMenuHost);
  if (!context) return style ? <View style={style}>{children}</View> : children;
  const Menu = host?.ContextMenu ?? View;
  return (
    <Menu
      testID="held-menu"
      menu={context.menu}
      onChoose={({ nativeEvent }: { nativeEvent: ChatMenuChoice }) => context.choose(nativeEvent)}
      style={style}
    >
      {children}
    </Menu>
  );
}
