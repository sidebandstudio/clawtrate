import type { ClawtrateState } from "@clawtrate/core";
import { awayLine } from "../background-engine.ts";
import { shallowEqual, useClawtrateSelector } from "../bridge.tsx";
import type { Away } from "./words.ts";

const awayOf = ({ connection }: ClawtrateState): Away => ({
  asleep: awayLine(connection, "asleep"),
  closed: awayLine(connection, "closed"),
  unknown: awayLine(connection),
});
/**
 * Why nothing ran on the computer in use, by what is known of it. Its words alone: the connection can
 * be a new object each time a bot writes, and nothing is drawn again for that.
 */
export const useAway = () => useClawtrateSelector(awayOf, shallowEqual);
