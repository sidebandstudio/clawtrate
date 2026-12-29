// The window's shape as UIKit reports it to the app's own native view
// (apps/mobile/modules/clawtrate-layout): mounted once under the screens, it
// fills the window and sends its size, hinge, size class, bar edge, safe area
// and reserved regions whenever one changes. Before its first report there is
// no shape, and the app shows the phone's stack.

import { requireNativeView } from "expo";
import { createContext, useContext, useState, type ComponentProps, type ReactNode } from "react";
import { Platform, StyleSheet, type ViewProps } from "react-native";
import { useScreenInsets } from "./components/ScreenFrame.tsx";
import {
  VerticalBarHost,
  type BarProps,
  type ScrollHeaderGuideProps,
} from "./components/VerticalBar.tsx";
import { ChatBackdropHost, type ChatBackdropProps } from "./components/ChatBackdrop.tsx";
import { GlassHost } from "./components/Glass.tsx";
import { KeyboardRoomHost } from "./components/KeyboardRoom.tsx";
import {
  ChatMenuHost,
  type ChatMenuButton,
  type ContextMenuProps,
} from "./components/ChatMenuButton.tsx";
import {
  SelectableTextHost,
  type NativeSelectableTextProps,
} from "./components/SelectableText.tsx";
import type { WindowShape } from "./presentation/panes.ts";

const LayoutView = requireNativeView<
  ViewProps & { onLayoutChange: (event: { nativeEvent: WindowShape }) => void }
>("ClawtrateLayout");

const ScrollHeaderGuide = requireNativeView<ScrollHeaderGuideProps>(
  "ClawtrateLayout",
  "ClawtrateScrollHeaderGuide",
);

const KeyboardRoomView = requireNativeView<ViewProps>("ClawtrateLayout", "ClawtrateKeyboardRoom");

const BarView = requireNativeView<BarProps>("ClawtrateBar");
const ChatBackdrop = requireNativeView<ChatBackdropProps>("ClawtrateChatBackdrop");
const MenuButton = requireNativeView<ComponentProps<typeof ChatMenuButton>>("ClawtrateMenuButton");
const ContextMenu = requireNativeView<ContextMenuProps>(
  "ClawtrateMenuButton",
  "ClawtrateContextMenu",
);
const SelectableText = requireNativeView<NativeSelectableTextProps>("ClawtrateSelectableText");

const ShapeContext = createContext<WindowShape | null>(null);

export function WindowShapeProvider({ children }: { children: ReactNode }) {
  const [shape, setShape] = useState<WindowShape | null>(null);
  const insets = useScreenInsets();
  return (
    <ShapeContext.Provider value={shape}>
      <LayoutView
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={StyleSheet.absoluteFill}
        onLayoutChange={({ nativeEvent }) => setShape(nativeEvent)}
      />
      <VerticalBarHost.Provider value={{ shape, insets, BarView, ScrollHeaderGuide }}>
        <ChatBackdropHost.Provider value={{ BackdropView: ChatBackdrop }}>
          <ChatMenuHost.Provider value={{ MenuButton, ContextMenu }}>
            <SelectableTextHost.Provider value={{ SelectableText }}>
              <KeyboardRoomHost.Provider value={{ RoomView: KeyboardRoomView }}>
                <GlassHost.Provider value={parseInt(String(Platform.Version), 10) >= 26}>
                  {children}
                </GlassHost.Provider>
              </KeyboardRoomHost.Provider>
            </SelectableTextHost.Provider>
          </ChatMenuHost.Provider>
        </ChatBackdropHost.Provider>
      </VerticalBarHost.Provider>
    </ShapeContext.Provider>
  );
}

export function useWindowShape(): WindowShape | null {
  return useContext(ShapeContext);
}
