import { createContext, useContext, type ComponentType } from "react";
import type { ViewProps } from "react-native";
import { useTheme } from "../theme/index.ts";

export type ChatBackdropProps = ViewProps & {
  appearance: "dark" | "light";
  fadeHeight: number;
};

export const ChatBackdropHost = createContext<ComponentType<ChatBackdropProps> | null>(null);

const FADE = 24;

export function ChatBackdrop() {
  const Backdrop = useContext(ChatBackdropHost);
  const { scheme } = useTheme();
  return (
    Backdrop && (
      <Backdrop
        appearance={scheme}
        fadeHeight={FADE}
        pointerEvents="none"
        accessibilityElementsHidden
        style={{ position: "absolute", top: 0, bottom: -FADE, left: 0, right: 0 }}
      />
    )
  );
}
