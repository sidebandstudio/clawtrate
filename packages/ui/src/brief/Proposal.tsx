// A bot's proposal of a brief on a schedule (`engineLine` `brief-proposed`), drawn as a card to
// check, change and turn on, or to cancel. Nothing is scheduled until the person presses: Turn on
// is one create, under a command id of this card's own press, so a press again after a lost answer
// is the same create; Save change is the routine's own guarded edit. Each press shows the engine
// what the card showed, and the write the engine takes keeps that on the card's line as its
// receipt: what the card says after is that receipt, the same on every app on the engine, never the
// routines now. A new brief's card reads no routines: the engine's answer to its press says what
// comes next.
import { useContext, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CardEnvContext, type CardEnv } from "../cards/context.tsx";
import { BriefShellContext } from "./shell.ts";
import { OnLine, pausedLine, RepeatCard } from "./Repeat.tsx";
import { proposalSummary, QUIET_WORDS, useProposal, type Proposed } from "./proposals.ts";
import "./brief.css";

/** A line in the card's place: a receipt of what was done, or why there is nothing to do here. */
function Said({ id, children }: { id: string; children: string }) {
  return (
    <p className="rproposal-said" data-testid={id}>
      {children}
    </p>
  );
}

function Wrap({ children }: { children: ReactNode }) {
  return (
    <div className="rproposal" data-testid="proposal">
      {children}
    </div>
  );
}

/**
 * A card a press was taken on is its receipt, wherever it is in the chat, as the engine keeps it on
 * the card: what that press wrote, never what the routines say now. Of the rest, only the newest
 * proposal in a chat is a card; an earlier one says what it proposed, and so does any in another
 * person's chat, where nobody else has it turned on.
 */
export function BriefProposal({
  line,
  bot,
  messageId,
}: {
  line: Proposed;
  bot: string;
  messageId: string | undefined;
}) {
  const env = useContext(CardEnvContext);
  if (!env) return null;
  const name = env.bots.find((each) => each.id === line.botId)?.name ?? bot;

  const summary = proposalSummary(line, name, env.othersChat ? [] : env.transcript.items);
  if (summary)
    return (
      <Wrap>
        <Said id={summary.id}>{summary.text}</Said>
      </Wrap>
    );
  return <ProposalHere env={env} line={line} name={name} messageId={messageId} />;
}

function ProposalHere({
  env,
  line,
  name,
  messageId,
}: {
  env: CardEnv;
  line: Proposed;
  name: string;
  messageId: string | undefined;
}) {
  const state = useClawtrateState();
  const bridge = useBridge();
  const shell = useContext(BriefShellContext);

  const { routines, revision } = state.routines;
  const card = useProposal(
    env,
    bridge,
    revision,
    line,
    name,
    messageId,
    "This version of the engine can't turn this on from chat.",
  );
  if (!card) return null;
  if ("id" in card) {
    const { open } = card;
    return (
      <Wrap>
        <Said id={card.id}>{card.text}</Said>
        {card.update && <Said id="proposal-update">{card.update}</Said>}
        {shell && open && (
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => shell.openRoutine(open)}
          >
            Open in Routines
          </button>
        )}
      </Wrap>
    );
  }
  const { now, routine, busy, note } = card;
  const rows = (
    <>
      <div className="rrepeat-field">
        <span className="rrepeat-label">Reads</span>
        <p className="rproposal-text" data-testid="proposal-reads">
          {card.reads}
        </p>
      </div>
      <div className="rrepeat-field">
        <span className="rrepeat-label">Nothing new</span>
        <p className="rproposal-text" data-testid="proposal-quiet">
          {QUIET_WORDS}
        </p>
      </div>
    </>
  );
  return (
    <Wrap>
      <RepeatCard
        env={env}
        start={{ ...card.start, phone: card.phone }}
        editing={routine}
        bots={env.bots}
        routines={routines}
        ownChat
        now={now}
        busy={busy}
        checking={false}
        held={busy}
        note={note}
        onClose={() => undefined}
        onTurnOn={card.submit}
        onSave={card.submit}
        onTurnOff={() => undefined}
        proposal={{
          title: card.title,
          confirm: card.confirm,
          ...(routine
            ? {
                lead: (
                  <div className="rproposal-now" data-testid="proposal-now">
                    {routine.enabled ? (
                      <OnLine routine={routine} bot={name} now={now} />
                    ) : (
                      <p>{pausedLine(name)}</p>
                    )}
                  </div>
                ),
              }
            : {}),
          rows,
          onCancel: card.cancel,
        }}
      />
    </Wrap>
  );
}
