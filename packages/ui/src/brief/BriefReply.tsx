// A bot's reply that is a brief a brief routine published (`TranscriptItem.routineBrief`), drawn
// as the brief in its bot's chat: its head, the line saying what it read, what needs the person,
// today and overnight. Everything shown comes from the brief and the record; nothing is taken
// from the reply's words. A brief the state did not keep whole is drawn as its words instead
// (`drawnBrief`), where the reply is drawn.
import { useContext, useId, useMemo, type ReactNode } from "react";
import type { Bot, BriefRow, ClawtrateState, RoutineBrief } from "@clawtrate/core";
import { Avatar } from "../Avatar.tsx";
import { useClawtrateState } from "../bridge.tsx";
import { CardEnvContext } from "../cards/context.tsx";
import { clockTime, longDay } from "../format.ts";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { readLine } from "./words.ts";
import "./brief.css";

const botOf = (state: ClawtrateState, botId: string) => state.bots.find((bot) => bot.id === botId);

/** A routine source's time, which places its row in the day; null for a row with none. */
function dueAt(row: BriefRow): number | null {
  const times = row.sources.flatMap((source) => (source.kind === "routine" ? [source.at] : []));
  return times.length ? Math.min(...times) : null;
}

/** Today's rows in time order: a routine's at its time, then the rest as the brief gave them. */
function inTimeOrder(rows: readonly BriefRow[]): { row: BriefRow; at: number | null }[] {
  const timed = rows.map((row) => ({ row, at: dueAt(row) }));
  return [
    ...timed.filter((each) => each.at !== null).sort((a, b) => a.at! - b.at!),
    ...timed.filter((each) => each.at === null),
  ];
}

/** Use the first source whose bot is still here for the row's Clawling. */
function rowBot(state: ClawtrateState, row: BriefRow): Bot | undefined {
  for (const source of row.sources) {
    if (!("botId" in source)) continue;
    const bot = botOf(state, source.botId);
    if (bot) return bot;
  }
  return undefined;
}

function Section({
  name,
  count = 0,
  children,
}: {
  name: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section className="rbrief-section" aria-label={name}>
      <h3 className="rbrief-section-name">
        {name}
        {count > 0 && <span className="rbrief-count">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

function Rows({ rows }: { rows: readonly { row: BriefRow; lead: ReactNode }[] }) {
  return (
    <ul className="rbrief-rows">
      {rows.map(({ row, lead }, index) => (
        <li key={index} className="rbrief-row" data-testid="brief-row">
          <span className="rbrief-lead">{lead}</span>
          <span className="rbrief-row-text">{row.text}</span>
        </li>
      ))}
    </ul>
  );
}

export function BriefReply({ brief, sentAt }: { brief: RoutineBrief; sentAt: number | null }) {
  const state = useClawtrateState();
  const env = useContext(CardEnvContext);
  const infoId = useId();
  // The chat's own bot; else the bot whose routine published it.
  const bot: Bot | undefined =
    env?.bot ??
    botOf(state, state.routines.routines.find((each) => each.id === brief.routineId)?.botId ?? "");
  const today = useMemo(
    () =>
      inTimeOrder(brief.today).map(({ row, at }) => ({
        row,
        lead: at === null ? null : clockTime(at),
      })),
    [brief.today],
  );
  const since =
    brief.read.since > 0
      ? `Since ${longDay(brief.read.since)}, ${clockTime(brief.read.since)}.`
      : null;
  return (
    <article className="rbrief" data-testid="brief" aria-label={brief.title}>
      <header className="rbrief-head">
        <div className="rbrief-from">
          {bot && <Avatar bot={bot} className="rbrief-avatar" />}
          <span>
            {bot && <b>{bot.name}</b>}
            {sentAt !== null && (
              <>
                {bot && " · "}
                {longDay(sentAt)}
                {" · "}
                {clockTime(sentAt)}
              </>
            )}
          </span>
        </div>
        <h2 className="rbrief-title">{brief.title}</h2>
        <p className="rbrief-read" data-testid="brief-read">
          {readLine(brief.read)}
          {since && <InfoTip id={infoId} about="what it read" describes={false} />}
        </p>
        {since && <InfoCard id={infoId}>{since}</InfoCard>}
      </header>
      <Section name="Needs you" count={brief.needsYou.length}>
        {brief.needsYou.length === 0 ? (
          <p className="rbrief-empty">Nothing needs you.</p>
        ) : (
          <div className="rbrief-cards">
            {brief.needsYou.map((row, index) => (
              <div key={index} className="rbrief-card" data-testid="brief-card">
                <p className="rbrief-card-text">{row.text}</p>
              </div>
            ))}
          </div>
        )}
      </Section>
      {today.length > 0 && (
        <Section name="Today">
          <Rows rows={today} />
        </Section>
      )}
      {brief.overnight.length > 0 && (
        <Section name="Overnight">
          <Rows
            rows={brief.overnight.map((row) => {
              const by = rowBot(state, row);
              return { row, lead: by ? <Avatar bot={by} className="rbrief-avatar" /> : null };
            })}
          />
        </Section>
      )}
    </article>
  );
}
