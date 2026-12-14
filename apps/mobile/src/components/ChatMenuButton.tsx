import { createContext, useContext, type ComponentType } from "react";
import { View, type ViewProps } from "react-native";
import type { ChatMenu, ChatMenuChoice } from "../presentation/chat-menu.ts";

type MenuButtonProps = ViewProps & {
  back?: boolean;
  rowMenu?: boolean;
  menu: ChatMenu;
  tint: string;
  focus: boolean;
  buttonLabel: string;
  onChoose: (event: { nativeEvent: ChatMenuChoice }) => void;
};

export const ChatMenuHost = createContext<{
  MenuButton: ComponentType<MenuButtonProps>;
} | null>(null);

export function ChatMenuButton(props: MenuButtonProps) {
  const host = useContext(ChatMenuHost);
  if (host) return <host.MenuButton {...props} />;
  // The component renderer has no UIKit control.
  return (
    <View
      {...props}
      testID={props.back ? "back" : "chat-more"}
      accessibilityLabel={props.buttonLabel}
    />
  );
}
