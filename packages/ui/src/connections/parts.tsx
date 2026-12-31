// Small pieces of Settings › Connections: Google's own marks, and the faces of the bots on an
// account. The marks are Google's files, unchanged (logos/SOURCES.md).

import type { Bot } from "@clawtrate/core";
import { Avatar } from "../Avatar.tsx";
import { ACCESS_WORDS, haveAccess } from "./words.ts";
import calendarLogo from "./logos/calendar.svg";
import gmailLogo from "./logos/gmail.svg";
import googleLogo from "./logos/google-g.png";

/** Google's "G", on its own or in a tile. Decoration: the name beside it says what it is. */
export function GoogleMark({ size, tile = false }: { size: number; tile?: boolean }) {
  const mark = (
    <img className="cx-logo" src={googleLogo} alt="" width={size} height={size} draggable={false} />
  );
  return tile ? <span className="cx-tile">{mark}</span> : mark;
}

export const GmailMark = () => (
  <img className="cx-logo" src={gmailLogo} alt="" width={18} height={18} draggable={false} />
);

export const CalendarMark = () => (
  <img className="cx-logo" src={calendarLogo} alt="" width={18} height={18} draggable={false} />
);

/** How many faces a row shows before it counts the rest. */
const FACES = 3;

/**
 * The bots that hold access on an account, overlapped, the rest counted; named for VoiceOver, the
 * `paused` of them as paused.
 */
export function Faces({ bots, paused = [] }: { bots: readonly Bot[]; paused?: readonly Bot[] }) {
  const named = bots.filter((bot) => !paused.includes(bot)).map((bot) => bot.name);
  const shown = bots.slice(0, FACES);
  const rest = bots.length - shown.length;
  return (
    <span
      className="cx-faces"
      role="img"
      aria-label={[
        ...(paused.length > 0 ? [ACCESS_WORDS.pausedFor(paused.map((bot) => bot.name))] : []),
        ...(named.length > 0 ? [haveAccess(named)] : []),
      ].join(". ")}
    >
      {shown.map((bot) => (
        <span className="cx-face" key={bot.id}>
          <Avatar bot={bot} className="cx-avatar" />
        </span>
      ))}
      {rest > 0 && <span className="cx-face cx-more">+{rest}</span>}
    </span>
  );
}
