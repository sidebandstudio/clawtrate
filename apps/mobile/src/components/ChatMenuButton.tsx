import { createContext, useContext, type ComponentType } from "react";
import { View, type ViewProps } from "react-native";
import type { ChatMenu, ChatMenuChoice } from "../presentation/chat-menu.ts";
import { useTheme } from "../theme/index.ts";
import { roundFill } from "./ui.tsx";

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
      testID={props.back ? "back" : "chat-more"}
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
