import { createContext, useContext, type ComponentType } from "react";
import type { ViewProps } from "react-native";
import { useTheme } from "../theme/index.ts";

export type ChatBackdropProps = ViewProps & {
  appearance: "dark" | "light";
  fadeHeight: number;
};

export const ChatBackdropHost = createContext<{
  BackdropView: ComponentType<ChatBackdropProps>;
} | null>(null);

const FADE = 24;

export function ChatBackdrop() {
  const host = useContext(ChatBackdropHost);
  const { scheme } = useTheme();
  return (
    host && (
      <host.BackdropView
        appearance={scheme}
        fadeHeight={FADE}
        pointerEvents="none"
        accessibilityElementsHidden
        style={{ position: "absolute", top: 0, bottom: -FADE, left: 0, right: 0 }}
      />
    )
  );
}
