// React Native content in a SwiftUI form that keeps itself above the keyboard while a field in it
// has the keyboard. The form scrolls only its own SwiftUI fields into view (#4620); the app's
// native view (apps/mobile/modules/clawtrate-layout) scrolls the form for this content.

import { createContext, useContext, type ComponentType } from "react";
import { View, type ViewProps } from "react-native";

export const KeyboardRoomHost = createContext<{ RoomView: ComponentType<ViewProps> } | null>(null);

export function KeyboardRoom(props: ViewProps) {
  const host = useContext(KeyboardRoomHost);
  return host ? <host.RoomView {...props} /> : <View {...props} />;
}
