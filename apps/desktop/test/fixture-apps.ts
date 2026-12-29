// The fixture's apps (apps/desktop/src/fixture/apps.ts).
import type { BridgeCommand, ClawtrateState } from "@clawtrate/core";

/**
 * Loaded by its path: the fixture draws on a canvas, so its source isn't in the tests' Node type
 * program.
 */
export const { appsCommand, appsScene } = (await import(
  new URL("../src/fixture/apps.ts", import.meta.url).href
)) as {
  appsCommand: (
    command: BridgeCommand,
    state: () => ClawtrateState,
    set: (next: ClawtrateState) => void,
  ) => Promise<unknown> | null;
  appsScene: (scene: "empty", state: ClawtrateState, now: number) => ClawtrateState;
};
