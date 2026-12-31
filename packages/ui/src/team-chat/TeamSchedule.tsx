// "Schedule a message…" in the heading of a bot team's chat (#6499): the routine form, for this chat.
import { useState } from "react";
import { createPortal } from "react-dom";
import { useBridge, useClawtrateSelector, useClawtrateState } from "../bridge.tsx";
import { haptic } from "../haptics.ts";
import { ClockIcon } from "../icons.tsx";
import { MAX_NAME_CHARS, newDraft } from "../routines/draft.ts";
import { Editor, leftForTeam, type EditorTarget } from "../routines/Editor.tsx";
import { teamPlaceOf } from "./schedule.ts";

const OPEN = "Schedule a message…";

type Props = { botId: string; taskId: string; onSaved: () => void };

export function TeamSchedule({ botId, taskId, onSaved }: Props) {
  const bridge = useBridge();
  const can = useClawtrateSelector((state) => teamPlaceOf(state, botId, taskId) !== null);
  const engineId = useClawtrateSelector((state) => state.connection.gatewayId);
  const pairing = useClawtrateSelector((state) => state.connection.pairingId);
  const [target, setTarget] = useState<EditorTarget | null>(null);
  // What was left in the form is reached here also once the chat can't take it any more.
  const left = leftForTeam(engineId, botId, taskId, pairing, can);
  const open = () => {
    const state = bridge.getState();
    const team = teamPlaceOf(state, botId, taskId);
    if (left || !team) return setTarget(left);
    const { routines, omitted } = state.routines;
    const name = [...team.team.name].slice(0, MAX_NAME_CHARS).join("");
    const from = newDraft(botId, routines, Date.now(), omitted === 0);
    setTarget({
      ...{ mode: "new", botId, team },
      from: { ...from, name, when: "weekly", target: "other" },
    });
  };
  return (
    <>
      {(can || left) && (
        <button
          type="button"
          className="button team-schedule"
          aria-haspopup="dialog"
          aria-label={OPEN}
          title={OPEN}
          onClick={open}
        >
          <ClockIcon />
          <span>{OPEN}</span>
        </button>
      )}
      {target &&
        // Outside the heading, whose buttons a wallpaper draws its own way.
        createPortal(
          <Form
            target={target}
            onClose={() => setTarget(null)}
            onSaved={() => {
              setTarget(null);
              haptic("confirm");
              onSaved();
            }}
          />,
          document.querySelector(".app") ?? document.body,
        )}
    </>
  );
}

const Form = (props: { target: EditorTarget; onClose: () => void; onSaved: () => void }) => (
  <Editor state={useClawtrateState()} {...props} />
);
