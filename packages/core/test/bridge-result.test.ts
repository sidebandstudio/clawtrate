// `BridgeResultFor` is a lookup by command type, so its depth does not grow with the number of
// commands. These checks are the type checker's: each `expectTypeOf` line fails to compile when
// its rule is broken.

import { describe, expectTypeOf, it } from "vitest";
import type {
  BridgeCommand,
  BridgeResultByType,
  BridgeResultFor,
  ChainResultFor,
} from "../src/bridge.ts";
import type { PlacementPart } from "../src/machines.ts";

/** True only when `A` and `B` are the same type (not merely assignable either way). */
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** The commands among `C` whose answer is not the chain's. */
type Changed<C> = C extends BridgeCommand
  ? Same<BridgeResultFor<C>, ChainResultFor<C>> extends true
    ? never
    : C
  : never;

/** One `readPlacement` for each part. */
type PlacementCommand<P> = P extends PlacementPart
  ? { type: "readPlacement"; botId: string; part: P }
  : never;

/** The two commands whose answer reads more than `type`, as a caller narrows them. */
type Narrowed = { type: "refreshCheckIns"; botId: string } | PlacementCommand<PlacementPart>;

describe("BridgeResultFor", () => {
  it("answers every command as the chain of conditional types did", () => {
    expectTypeOf<Changed<BridgeCommand | Narrowed>>().toEqualTypeOf<never>();
  });

  it("has an entry for every command's type", () => {
    expectTypeOf<
      Exclude<BridgeCommand["type"], keyof BridgeResultByType<BridgeCommand>>
    >().toEqualTypeOf<never>();
  });
});
