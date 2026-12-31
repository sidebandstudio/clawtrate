// Who works in a bot team's open chat (#4322): one line at its foot that stays in view, open to
// every bot of the team and where it stands, each the way to what it said or asks.
import type { TeamMember, TeamMemberState } from "@clawtrate/core";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Avatar, Presence } from "../Avatar.tsx";
import { clockTime } from "../format.ts";
import { CheckIcon, ChevronIcon, CloseIcon } from "../icons.tsx";
import { elapsed } from "../live.ts";
import { useNow } from "../StatusLine.tsx";
import { useBotOf, useTeamChat } from "./context.ts";
import { atWorkSaid, atWorkWords, memberWord, OPEN_CHAT_WORDS as W } from "./words.ts";

const DONE: ReadonlySet<TeamMemberState> = new Set(["failed", "no-answer", "stopped"]);

export function TeamBand({
  current,
  onReview,
}: {
  /** What is shown is this connection's: otherwise it is what was last seen, and nothing moves. */
  current: boolean;
  /** To what the lead itself asks. */
  onReview: () => void;
}) {
  const { chat, lead, botIds, goTo } = useTeamChat();
  const botOf = useBotOf();
  const { atWork } = chat;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const over = atWork === null;
  // The next message's work starts folded.
  useEffect(() => {
    if (over) setOpen(false);
  }, [over]);
  // How tall the line is, open or folded, for the way back to the end that stands over it.
  const band = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const wrap = band.current?.closest<HTMLElement>(".transcript-wrap");
    if (!band.current || !wrap) return;
    const observer = new ResizeObserver(([entry]) =>
      wrap.style.setProperty("--team-line", `${entry!.contentRect.height}px`),
    );
    observer.observe(band.current);
    return () => {
      observer.disconnect();
      wrap.style.removeProperty("--team-line");
    };
  }, [over]);
  if (atWork === null) return null;
  const nameOf = (botId: string) => botOf(botId).name;
  const { needs, works, past } = atWorkWords(atWork, nameOf);
  const { members } = atWork;
  const out = members
    .filter(
      ({ botId, state }) =>
        botId !== lead.id && (state === "working" || state === "needs" || state === "paused"),
    )
    .map(({ botId }) => nameOf(botId));
  const seen = current ? "" : W.lastSeen;
  const go = (member: TeamMember) => {
    setOpen(false);
    if (member.row !== null) goTo(member.row);
    else onReview();
  };
  return (
    <div
      ref={band}
      className="team-band"
      data-testid="team-band"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <div className="team-roll" data-open={open ? "" : undefined}>
        {open && (
          <ul id={listId}>
            {members.map((member) => {
              const bot = botOf(member.botId);
              const inside = (
                <>
                  <Mark member={member} live={current} />
                  <span className="team-roll-name">
                    <bdi>{bot.name}</bdi>
                    {member.botId === lead.id && <span className="team-lead">Lead</span>}
                  </span>
                  <small data-tone={member.state === "needs" ? "warn" : undefined}>
                    {memberWord(member, out, clockTime)}
                  </small>
                </>
              );
              return (
                <li key={member.botId}>
                  {member.row !== null || member.state === "needs" ? (
                    <button type="button" onClick={() => go(member)}>
                      {inside}
                    </button>
                  ) : (
                    <div>{inside}</div>
                  )}
                </li>
              );
            })}
            {botIds
              .filter((botId) => !members.some((member) => member.botId === botId))
              .map((botId) => (
                <li key={botId}>
                  <div>
                    <span className="presence">
                      <Avatar bot={botOf(botId)} />
                    </span>
                    <span className="team-roll-name">
                      <bdi>{nameOf(botId)}</bdi>
                      {botId === lead.id && <span className="team-lead">Lead</span>}
                    </span>
                    <small>Not asked</small>
                  </div>
                </li>
              ))}
          </ul>
        )}
        <button
          ref={button}
          type="button"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-label={`${seen}${atWorkSaid(atWork, nameOf)} ${open ? W.hide : W.show}`}
          onClick={() => setOpen(!open)}
        >
          {!open && (
            <span className="team-marks" data-many={members.length > 4 ? "" : undefined}>
              {members.map((member) => (
                <Mark key={member.botId} member={member} live={current} />
              ))}
            </span>
          )}
          <span className="team-words">
            {seen}
            {needs !== null && <b data-tone="warn">{needs}</b>}
            {needs !== null && works !== null && ". "}
            {works !== null && <b>{works}</b>}
            {past.map((each, at) => (
              <span key={each}>
                {at > 0 || needs !== null || works !== null ? ". " : ""}
                {each}
              </span>
            ))}
          </span>
          {current && atWork.startedAt !== null && <Since at={atWork.startedAt} />}
          <ChevronIcon />
        </button>
      </div>
    </div>
  );
}

function Since({ at }: { at: number }) {
  const now = useNow(true);
  return <time aria-hidden="true">{elapsed(now - at)}</time>;
}

/** A bot's face with how it stands: a ring while it works, and a mark for the rest. */
function Mark({ member: { botId, state }, live }: { member: TeamMember; live: boolean }) {
  const bot = useBotOf()(botId);
  return (
    <span className="team-mark" aria-hidden="true">
      <Presence
        bot={bot}
        state={live && state === "working" ? "working" : "idle"}
        badge={state === "needs" ? "waiting" : null}
        hidden
      />
      {state === "answered" && (
        <i>
          <CheckIcon />
        </i>
      )}
      {DONE.has(state) && (
        <i data-tone="off">
          <CloseIcon />
        </i>
      )}
    </span>
  );
}
