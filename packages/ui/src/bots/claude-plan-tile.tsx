// Claude's tile among the plans (#1657, the product desk's rule 11): where the offer wraps the
// picker (first-bot setup's providers, a bot's Connect page) and the host can look, the person's
// Claude plan is a tile second after OpenAI, and the offer's section at the foot leaves the
// picker. The tile opens the card: the found row's Use, Sign in where Claude Code is signed out, or
// the words where it isn't found. Found, the plan is the page's first row, and there is no tile.
// The offer says what the tile and its card are; the picker draws them where they go.

import { createContext, useContext, type ReactNode } from "react";
import { ProviderLogo } from "./logos/ProviderLogo.tsx";
import { CLAUDE_PLAN_WORDS as W } from "./claude-plan-words.ts";

/** The tile's key among the picker's tiles. */
export const CLAUDE_PLAN_TILE = "claude-plan";

/** Set by the offer for the picker it wraps: the card the tile opens; null, no tile. */
export const ClaudePlanInPicker = createContext<{ card: ReactNode } | null>(null);

/**
 * The tile, where the offer around the picker has one: Claude's mark and "Your Claude plan", with
 * no grey line, as a plan's tile has none.
 */
export function ClaudePlanTile({ focus, onOpen }: { focus: boolean; onOpen: () => void }) {
  if (useContext(ClaudePlanInPicker) === null) return null;
  return (
    <li>
      <button
        type="button"
        className="b-tile"
        data-tile={CLAUDE_PLAN_TILE}
        data-b-focus={focus ? "" : undefined}
        onClick={onOpen}
      >
        <ProviderLogo logo="claude" name="Claude" />
        <span className="b-tile-text">
          <span className="b-tile-name">{W.tileName}</span>
        </span>
      </button>
    </li>
  );
}

/** What the picker draws, told whether the offer around it has Claude's tile. */
export function WithPlanTile({ children }: { children: (tile: boolean) => ReactNode }) {
  return <>{children(useContext(ClaudePlanInPicker) !== null)}</>;
}

/** The card the tile opens, as the offer has it now. */
export function ClaudePlanCard() {
  return <>{useContext(ClaudePlanInPicker)?.card ?? null}</>;
}
