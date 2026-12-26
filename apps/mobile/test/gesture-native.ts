// The parts of react-native-gesture-handler the app's components use, for a test without the
// native runtime: a detector is a host element holding its gesture, a gesture is its config, so a
// test drives it by calling the config's callbacks, and a gesture's state is kept by its handler
// tag. A test can still mock it.

export const GestureDetector = "GestureDetector";
export const GestureHandlerRootView = "GestureHandlerRootView";
export const usePanGesture = <T>(config: T) => config;
export const useTapGesture = <T>(config: T) => config;
export const useCompetingGestures = <P, T>(pan: P, tap: T) => ({ pan, tap });
export const State = { UNDETERMINED: 0, FAILED: 1, BEGAN: 2, CANCELLED: 3, ACTIVE: 4, END: 5 };

export const gestureStates = new Map<number, number>();
export const GestureStateManager = {
  activate: (handlerTag: number) => void gestureStates.set(handlerTag, State.ACTIVE),
  fail: (handlerTag: number) => void gestureStates.set(handlerTag, State.FAILED),
  deactivate: (handlerTag: number) => void gestureStates.set(handlerTag, State.END),
};
