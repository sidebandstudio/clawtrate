// What the bundle gets for `react`: three shared files the core reads (`presentation/kept.ts`,
// `file-links.ts`, `actions/view-state.ts`) also hold a hook or a context for the screens, which the
// core never calls. A call here means a screen's code reached the core.
const screensOnly = (): never => {
  throw new Error("React is not part of the iPhone app's core.");
};
export const useCallback = screensOnly;
export const useEffect = screensOnly;
export const useState = screensOnly;
export const useSyncExternalStore = screensOnly;
// Made as its module loads, so it can't throw: nothing in the core reads it.
export const createContext = (value: unknown) => ({ value });
