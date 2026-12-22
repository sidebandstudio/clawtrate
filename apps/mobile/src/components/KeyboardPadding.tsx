// Room for the screen's keyboard below what sits at a screen's foot (New bot's form, Search's
// results), by how much the keyboard covers the view's foot. The keyboard controller's view moves
// the padding on the UI thread, frame by frame with the keyboard itself, so what sits at the foot
// stays on the keyboard as it rises and falls. It starts from the keyboard as the app's
// KeyboardProvider last saw it, so a padding mounted with the keyboard already up, as when an
// iPhone Duo unfolds, needs no show (#2265); and it reads the keyboard's height, not its top, which
// iOS puts at 0 with Prefer Cross-Fade Transitions.

import type { ViewProps } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";

/** `automaticOffset` measures the view in the window, for a page under the system's navigation bar. */
export function KeyboardPadding(props: ViewProps & { automaticOffset?: boolean }) {
  return <KeyboardAvoidingView behavior="padding" {...props} />;
}
