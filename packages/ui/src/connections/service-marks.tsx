// Slack's and Discord's own marks, their files unchanged (logos/SOURCES.md), shown with <img> and
// never recoloured, cropped or redrawn. Slack asks for clear space around its mark of at least the
// length of one of its pills, a little under half the mark: in a tile the mark is drawn small
// enough to keep it.

import type { ChatServiceName } from "@clawtrate/core";
import discordLogo from "./logos/discord.svg";
import slackLogo from "./logos/slack.svg";

const FILES: Record<ChatServiceName, string> = { slack: slackLogo, discord: discordLogo };

/** A service's mark, on its own or in a tile. Decoration: the name beside it says what it is. */
export function ServiceMark({
  service,
  size,
  tile = false,
}: {
  service: ChatServiceName;
  size: number;
  tile?: boolean;
}) {
  const mark = (
    <img
      className="cx-logo"
      src={FILES[service]}
      alt=""
      width={size}
      height={size}
      draggable={false}
    />
  );
  return tile ? <span className="cx-tile">{mark}</span> : mark;
}
