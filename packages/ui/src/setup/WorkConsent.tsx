// The work invitation in the setup code field is local to this Mac. Nothing here adds a bot
// home, answers an SSH question or retries a pairing in progress.
import { computerOf, type WorkInvitation, type WorkJoinResult } from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { useRef, useState } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge } from "../bridge.tsx";

const outcomes = {
  joined: "Keep Clawtrate open so the bots can work here.",
  unconfirmed:
    "Clawtrate couldn’t confirm the connection. Check the computer list on the other computer before making another code.",
  leaving:
    "This Mac is still leaving another computer. Try again once that computer is on and connected.",
  occupied: "This Mac has already joined a computer. Its connection hasn’t changed.",
  unavailable: "This Mac can’t accept a work code right now.",
  failed:
    "Clawtrate couldn’t use this code. Check the connection and make a new code on the other computer.",
} satisfies Record<WorkJoinResult, string>;

export function WorkConsent({
  text,
  invitation,
  onClose,
}: {
  text: string;
  invitation: WorkInvitation;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const name = shownComputer(computerOf(invitation.host));
  const sent = useRef(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WorkJoinResult | null>(null);
  const accept = async () => {
    if (sent.current) return;
    sent.current = true;
    setBusy(true);
    try {
      setResult(bridge.joinWork ? await bridge.joinWork(text) : "unavailable");
    } catch {
      setResult("unconfirmed");
    } finally {
      setBusy(false);
      // The Computers list can still be open behind this sheet.
      globalThis.dispatchEvent?.(new Event("clawtrate-work-changed"));
    }
  };
  return (
    <Dialog
      kind="confirm"
      labelledBy="work-title"
      describedBy="work-access"
      testId="work-consent"
      onClose={onClose}
      focusSelf
    >
      <div className="b-confirm">
        <h2 id="work-title">
          {result === "joined"
            ? `This Mac joined ${name}.`
            : `Let bots from ${name} work on this Mac?`}
        </h2>
        <p id="work-access">
          {result
            ? outcomes[result]
            : `Bots use this Mac’s agent programs and sign-ins. Whoever controls ${name} could do anything you can on this Mac.`}
        </p>
        <div className="b-actions">
          {result ? (
            <button type="button" className="button" onClick={onClose}>
              Done
            </button>
          ) : (
            <>
              {!busy && (
                <button type="button" className="button" onClick={onClose}>
                  Cancel
                </button>
              )}
              <button
                type="button"
                className="button"
                data-variant="primary"
                aria-disabled={busy || undefined}
                onClick={(event) => {
                  // A second click on Paste must never answer the new question.
                  if (event.detail < 2) void accept();
                }}
              >
                {busy ? "Joining…" : "Let bots work here"}
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
