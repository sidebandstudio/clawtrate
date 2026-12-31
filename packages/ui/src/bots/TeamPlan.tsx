import type { EngineLine } from "@clawtrate/core";
import { useContext, useId, useState } from "react";
import { Avatar } from "../Avatar.tsx";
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
    () => new Map(line.steps.map(({ id, botId }) => [id, { botId, kept: true }])),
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
  // Only what the engine kept of a confirmed Stop, on the run that showed the plan.
  const stopped = new Set(
    env
      .runOf(line.turnId)
      ?.handoffs?.flatMap(({ taskId, stop }) =>
        stop === "cancelled" || stop === "stopped" ? [taskId] : [],
      ),
  );
  // An older plan may no longer have all its steps in the page of history.
  if (receipt && line.steps.length < receipt.steps.length + receipt.leftOut.length) {
    const ended = receipt.steps.filter((step) => stopped.has(step.taskId)).length;
    return (
      <p className="team-card-earlier">
        Plan started with {receipt.steps.length} {receipt.steps.length === 1 ? "step" : "steps"}.
        {ended > 0 && ` ${ended} stopped.`}
      </p>
    );
  }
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
  const steps = line.steps.flatMap(({ id }) => {
    const pick = chosen.get(id);
    return pick?.kept ? [{ id, botId: pick.botId }] : [];
  });
  const change = (step: string, botId: string, kept = true) => {
    setChosen(new Map(chosen).set(step, { botId, kept }));
    setError(null);
  };
  const start = async () => {
    if (!messageId || !editable || busy) return;
    setBusy(true);
    setError(null);
    try {
      const stamp = await screenStamp(bridge, shownStamp(connection));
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
          const pick = chosen.get(step.id);
          const botId = sent?.botId ?? pick?.botId ?? step.botId;
          const helper = helpers.find((bot) => bot.id === botId);
          const name = sent?.name ?? helper?.name ?? step.name;
          const kept = receipt ? !!sent : pick?.kept;
          const briefId = `${title}-step-${index}`;
          return (
            <li key={step.id} data-removed={!kept || undefined}>
              <span>
                <span className="team-step-brief" id={briefId} dir="auto">
                  {step.brief}
                </span>
                <span className="team-step-actions">
                  {helper && (kept || !receipt) && <Avatar bot={helper} />}
                  {editable && kept ? (
                    <Select
                      label={`Step ${index + 1}`}
                      labelShown={false}
                      describedBy={briefId}
                      value={botId}
                      none={`${name} (unavailable)`}
                      choices={helpers.map((bot) => ({ value: bot.id, label: bot.name }))}
                      disabled={busy}
                      onChoose={(id) => change(step.id, id)}
                      whole
                      overPage
                    />
                  ) : (
                    <span className="team-step-name">{receipt && !kept ? "Taken out" : name}</span>
                  )}
                  {sent && stopped.has(sent.taskId) && (
                    <span className="team-card-role">Stopped</span>
                  )}
                  {editable && (
                    <button
                      type="button"
                      className="button"
                      data-variant="quiet"
                      data-size="sm"
                      aria-label={
                        kept ? `Take out step ${index + 1}` : `Put back step ${index + 1}`
                      }
                      aria-describedby={briefId}
                      disabled={busy}
                      onClick={() => change(step.id, botId, !kept)}
                    >
                      {kept ? "Take out" : "Put back"}
                    </button>
                  )}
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
          {/* The receipt and the assignments are one write. Another plan or a direct @
              may already have work running in this chat. */}
          {env.connected && !busy && !error && task?.teamChat?.atWork === false && (
            <p className="request-foot">Nothing has started yet.</p>
          )}
          <div className="request-actions">
            <button
              type="button"
              className="button"
              data-variant="primary"
              disabled={
                busy ||
                !env.connected ||
                steps.length === 0 ||
                steps.some(({ botId }) => !helpers.some((bot) => bot.id === botId))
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
