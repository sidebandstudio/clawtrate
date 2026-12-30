import type { EngineLine } from "@clawtrate/core";
import { useContext, useId, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CardEnvContext } from "../cards/context.tsx";
import { ChatsIcon, CheckIcon } from "../icons.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { Select } from "./parts.tsx";
import "./team-proposal.css";

type Plan = Extract<EngineLine, { kind: "team-plan" }>;

export function TeamPlan({ line, messageId }: { line: Plan; messageId: string | undefined }) {
  const env = useContext(CardEnvContext);
  const bridge = useBridge();
  const state = useClawtrateState();
  const title = useId();
  const [chosen, setChosen] = useState(
    () => new Map(line.steps.map((step) => [step.id, step.botId])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!env) return null;
  const { connection, transcript, taskKey } = env;
  const { receipt } = line;
  const newer = transcript.items.findLast(
    (item) => item.engineLine?.kind === "team-plan",
  )?.engineLine;
  if (!receipt && newer?.kind === "team-plan" && newer.planId !== line.planId)
    return <p className="team-card-earlier">There’s a newer plan below.</p>;
  const task = state.tasksByBot[line.botId]?.find((each) => each.key === taskKey);
  const team = state.botTeams?.find((each) => each.id === line.teamId);
  const ids = task?.teamChat?.botIds.slice(1) ?? [];
  const helpers = state.bots.filter((bot) => ids.includes(bot.id));
  const ready =
    !!messageId &&
    connection.botTeamPlans &&
    team?.planFirst &&
    task?.teamChat?.teamId === line.teamId;
  // Both a Member and an unassigned device have this restriction. An operate-only
  // Manager can still approve in a Member's chat.
  const allowed = connection.canOperate && !connection.onlyReads && !state.cantMakeBots;
  const editable = ready && allowed && !receipt;
  const change = (step: string, botId: string | null) => {
    const next = new Map(chosen);
    if (botId === null) next.delete(step);
    else next.set(step, botId);
    setChosen(next);
    setError(null);
  };
  const start = async () => {
    if (!messageId || !editable || busy) return;
    setBusy(true);
    setError(null);
    try {
      const stamp = await screenStamp(bridge, shownStamp(connection));
      const steps = line.steps.flatMap(({ id }) => {
        const botId = chosen.get(id);
        return botId ? [{ id, botId }] : [];
      });
      await env.invoke({ type: "startBotTeamPlan", planId: line.planId, messageId, steps, stamp });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };
  return (
    <section className="card request team-card" data-testid="team-plan" aria-labelledby={title}>
      <div className="team-card-head">
        {receipt ? <CheckIcon /> : <ChatsIcon />}
        <h3 className="request-title" id={title} aria-live="polite">
          {receipt ? "Plan started" : "Team plan"}
        </h3>
      </div>
      {line.open && !receipt && (
        <p className="team-card-goal">Helpers also get recent messages from this chat.</p>
      )}
      <ol className="team-card-bots">
        {line.steps.map((step, index) => {
          const sent = receipt?.steps.find((each) => each.id === step.id);
          const botId = chosen.get(step.id);
          const helper = helpers.find((bot) => bot.id === botId);
          const name = helper?.name ?? step.name;
          const kept = receipt ? !!sent : !!botId;
          return (
            <li key={step.id}>
              <span>
                <span className="team-step-actions">
                  {editable && kept ? (
                    <Select
                      label={`Step ${index + 1}`}
                      value={botId ?? ""}
                      none={`${name} (unavailable)`}
                      choices={helpers.map((bot) => ({ value: bot.id, label: bot.name }))}
                      disabled={busy}
                      onChoose={(id) => change(step.id, id)}
                      whole
                    />
                  ) : (
                    <b>{kept ? (sent?.name ?? name) : "Taken out"}</b>
                  )}
                  {editable && (
                    <button
                      type="button"
                      className="button"
                      data-size="sm"
                      aria-label={
                        kept ? `Take out step ${index + 1}` : `Put back step ${index + 1}`
                      }
                      disabled={busy}
                      onClick={() => change(step.id, kept ? null : step.botId)}
                    >
                      {kept ? "Take out" : "Put back"}
                    </button>
                  )}
                </span>
                <span className="team-step-brief" dir="auto">
                  {step.brief}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      {editable ? (
        <>
          {error && (
            <p role="alert" className="b-field-error">
              {error}
            </p>
          )}
          <div className="request-actions">
            <button
              type="button"
              className="button"
              data-variant="primary"
              disabled={
                busy ||
                !env.connected ||
                chosen.size === 0 ||
                [...chosen.values()].some((id) => !helpers.some((bot) => bot.id === id))
              }
              onClick={() => void start()}
            >
              {busy ? "Starting…" : "Start"}
            </button>
          </div>
        </>
      ) : (
        !receipt && (
          <p className="request-foot">
            {!ready
              ? "This plan is no longer available."
              : "Only an Owner or a Manager can start this plan."}
          </p>
        )
      )}
    </section>
  );
}
