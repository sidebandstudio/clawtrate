// The bot at work while the app waits for its engine: the person's own bot, as the rail draws it,
// hopping as it works beside a calm line a light crosses. Under reduced motion both hold still.

import { firstChoice, type Bot } from "@clawtrate/core";
import { Avatar, Creature } from "./Avatar.tsx";

/** Who stands in when no bot is known yet: the app's own blue Clawling. */
const STAND_IN = firstChoice("clawling", "blue");

/** The bot at work, or at rest once nothing tries (`moving` false). Decorative: its line says it. */
export function WaitFigure({ bot, moving = true }: { bot: Bot | null; moving?: boolean }) {
  const state = moving ? "working" : "idle";
  if (bot) return <Avatar bot={bot} className="wait-figure" state={state} />;
  return (
    <span className="avatar wait-figure" aria-hidden="true">
      <Creature choice={STAND_IN} state={state} />
    </span>
  );
}
