import { createContext, useContext, type ComponentType } from "react";
import type { ViewProps } from "react-native";
import { CHAT_HEADER_FADE } from "../presentation/chat-header-layout.ts";
import { useTheme } from "../theme/index.ts";

export type ChatBackdropProps = ViewProps & {
  appearance: "dark" | "light";
  fadeHeight: number;
};

export const ChatBackdropHost = createContext<{
  BackdropView: ComponentType<ChatBackdropProps>;
} | null>(null);

export function ChatBackdrop() {
  const host = useContext(ChatBackdropHost);
  const { scheme } = useTheme();
  return (
    host && (
      <host.BackdropView
        appearance={scheme}
        fadeHeight={CHAT_HEADER_FADE}
        pointerEvents="none"
        accessibilityElementsHidden
        style={{ position: "absolute", top: 0, bottom: -CHAT_HEADER_FADE, left: 0, right: 0 }}
      />
    )
  );
}
