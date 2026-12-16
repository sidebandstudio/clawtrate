// The pictures of a bot's instructions: a clipboard for AGENTS.md, masks for Personality and a
// book for Memory, beside each one's row and at the head of its page.

import agentsArt from "./agents.svg";
import memoryArt from "./memory.svg";
import personalityArt from "./personality.svg";

/** Each part's picture: a clipboard for AGENTS.md, masks for Personality, a book for Memory. */
export const PART_ART = {
  "AGENTS.md": agentsArt,
  "SOUL.md": personalityArt,
  memory: memoryArt,
} as const;

/** A part's picture, beside its name; it adds nothing a screen reader says. */
export function PartArt({ part, size }: { part: keyof typeof PART_ART; size: number }) {
  return (
    <img
      className="ins-art"
      src={PART_ART[part]}
      alt=""
      width={size}
      height={size}
      draggable={false}
    />
  );
}
