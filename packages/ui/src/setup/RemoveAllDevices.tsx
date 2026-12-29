// Remove all phones and apps, on this Mac's page in Settings › Computers (#4124): on this Mac's
// background engine, which this app is a device of too, it asks first, and says who goes and how
// each comes back. The host turns that engine's sharing off (`backgroundEngineSharingOff`).
import type { BackgroundEngine, BackgroundEngineAnswer } from "@clawtrate/core";
import { useState } from "react";
import { BACKGROUND_WORDS, drawnOf } from "../background-engine.ts";
import { Dialog } from "../bots/Dialog.tsx";
import { namesInLine } from "../bots/runs-on-words.ts";
import { useBridge } from "../bridge.tsx";
import { WIFI_WORDS } from "../ThisMacPhone.tsx";

const W = BACKGROUND_WORDS.removeAll;

export function RemoveAllDevices({
  engine,
  names,
  computers,
  onOpen,
}: {
  engine: BackgroundEngine;
  /** Of its other devices, where the page has read them. */
  names: readonly string[];
  /** Of the computers its bots work on, which go too. */
  computers: readonly string[];
  /** Whether it asks now: the page then keeps it, also once that engine stops answering. */
  onOpen: (open: boolean) => void;
}) {
  const bridge = useBridge();
  const [state, setAt] = useState<"closed" | "asking" | "busy" | { failed: string }>("closed");
  const setState = (at: typeof state) => {
    setAt(at);
    onOpen(at !== "closed");
  };
  const failed = typeof state === "object" ? state.failed : null;
  const remove = () => {
    if (state === "busy") return;
    setState("busy");
    const settle = (answer: BackgroundEngineAnswer) =>
      // `changed`: nothing was sent, as the engine wasn't as the page showed it.
      setState(
        answer.kind === "done"
          ? "closed"
          : { failed: "message" in answer ? answer.message : W.failed },
      );
    bridge
      .invoke({ type: "backgroundEngineSharingOff", drawn: drawnOf(engine) })
      .then(settle, () => settle({ kind: "failed" }));
  };
  return (
    <div className="facts settings-card" data-testid="remove-all">
      <div className="settings-card-row pd-row">
        <span className="settings-card-text">
          <small>{W.line}</small>
        </span>
        <button
          type="button"
          className="button"
          data-tone="danger"
          onClick={() => setState("asking")}
        >
          {W.press}
        </button>
      </div>
      {state !== "closed" && (
        <Dialog
          kind="confirm"
          labelledBy="remove-all-title"
          describedBy="remove-all-line"
          onClose={() => {
            if (state !== "busy") setState("closed");
          }}
          testId="remove-all-asks"
          role="alertdialog"
        >
          <div className="b-confirm">
            <h2 id="remove-all-title" tabIndex={-1}>
              {W.title}
            </h2>
            <div id="remove-all-line">
              <p>{W.asks(namesInLine(names))}</p>
              {computers.length > 0 && <p>{W.computers(namesInLine(computers))}</p>}
              <p>
                {computers.length > 0 ? W.othersToo : W.others} {W.thisApp}
              </p>
            </div>
            {failed !== null && (
              <p className="phone-stop" role="alert">
                {failed}
              </p>
            )}
            <div className="b-actions">
              <button
                type="button"
                className="button"
                data-b-focus
                disabled={state === "busy"}
                onClick={() => setState("closed")}
              >
                {WIFI_WORDS.cancel}
              </button>
              <button
                type="button"
                className="button"
                data-tone="danger"
                aria-disabled={state === "busy" || undefined}
                onClick={remove}
              >
                {state === "busy" ? W.removing : failed === null ? W.all : WIFI_WORDS.tryAgain}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
