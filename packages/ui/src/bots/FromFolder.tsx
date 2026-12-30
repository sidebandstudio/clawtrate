import { useLayoutEffect, useRef, useState } from "react";
import { gatewayStamp, type ClawtrateState, type ProjectFolder } from "@clawtrate/core";
import { useBridge } from "../bridge.tsx";
import { onSavedMachine } from "../OtherComputer.tsx";
import { composing } from "../held-keys.ts";

/** A native picker can only name a folder on the computer running this window. */
export function FromFolder({
  state,
  project,
  change,
  busy,
  onBusy,
  disabled,
}: {
  state: ClawtrateState;
  project: ProjectFolder | null;
  change: (value: ProjectFolder | null) => void;
  busy: boolean;
  onBusy: (value: boolean) => void;
  disabled: boolean;
}) {
  const bridge = useBridge();
  const { connection } = state;
  const computer = connection.computer ?? "this computer";
  const pick =
    !onSavedMachine(state) && connection.scopes.includes("owner")
      ? bridge.chooseFolder?.bind(bridge)
      : undefined;
  const [typed, setTyped] = useState<string | null>(null);
  const [showRead, setShowRead] = useState(false);
  const [error, setError] = useState(false);
  const turn = useRef(0);
  const field = useRef<HTMLInputElement>(null);
  const instructions = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [restore, setRestore] = useState(false);
  useLayoutEffect(
    () => () => {
      turn.current++;
      onBusy(false);
    },
    [onBusy],
  );
  const previewing = project !== null;
  const entering = typed !== null;
  useLayoutEffect(() => {
    if (restore) {
      button.current?.focus();
      setRestore(false);
    } else if (previewing) instructions.current?.focus();
    else if (entering) field.current?.focus();
  }, [previewing, entering, restore]);
  const cancel = () => {
    turn.current++;
    onBusy(false);
    setError(false);
    setTyped(null);
    setShowRead(false);
    change(null);
    setRestore(true);
  };
  const load = async () => {
    if (busy || disabled) return;
    const current = ++turn.current;
    setError(false);
    onBusy(true);
    try {
      const path = pick ? await pick() : typed;
      if (current !== turn.current || !path) return;
      const result = await bridge.invoke({
        type: "previewBotFolder",
        path,
        stamp: { ...gatewayStamp(connection), hello: connection.hello },
      });
      if (current !== turn.current) return;
      change(result);
      setTyped(null);
    } catch {
      if (current === turn.current) setError(true);
    } finally {
      if (current === turn.current) onBusy(false);
    }
  };
  return (
    <div className="b-project">
      {project ? (
        <>
          <div className="b-field">
            <label htmlFor="b-project-instructions">Instructions</label>
            <textarea
              id="b-project-instructions"
              ref={instructions}
              className="input b-job"
              rows={5}
              value={project.instructions}
              disabled={disabled}
              onChange={(event) => change({ ...project, instructions: event.target.value })}
            />
          </div>
          <p className="b-hint b-project-line">
            From <bdi>{project.path}</bdi> on {computer}. Making the bot doesn't change it.{" "}
            <span>
              <button
                type="button"
                className="link-button"
                disabled={disabled}
                aria-expanded={showRead}
                aria-controls="b-project-sources"
                onClick={() => setShowRead(!showRead)}
              >
                What was read
              </button>
              <button type="button" className="link-button" disabled={disabled} onClick={cancel}>
                Clear
              </button>
            </span>
          </p>
          <div id="b-project-sources" hidden={!showRead}>
            <p className="b-hint">
              {project.sources.length
                ? "Read " + project.sources.join(", ")
                : "No files supplied text."}
            </p>
            {project.left.map((line, i) => (
              <p className="b-hint" key={i}>
                {line}
              </p>
            ))}
          </div>
        </>
      ) : (
        <>
          {typed !== null && (
            <label className="b-field">
              Folder path on {computer}
              <input
                className="input"
                ref={field}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                value={typed}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setError(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !composing(event)) {
                    event.preventDefault();
                    if (!event.repeat && typed) void load();
                  }
                }}
              />
            </label>
          )}
          <div className="b-job-label">
            <button
              type="button"
              ref={button}
              disabled={disabled || busy || typed === ""}
              className="button"
              data-size="sm"
              onClick={() => {
                if (pick || typed !== null) void load();
                else setTyped("");
              }}
            >
              {typed === null ? "From a folder" : "Read folder"}
            </button>
            {busy && (
              <span role="status" className="b-hint">
                Checking folder…
              </span>
            )}
            {(busy || typed !== null) && (
              <button type="button" className="button" data-size="sm" onClick={cancel}>
                Cancel
              </button>
            )}
          </div>
          {error && (
            <p role="alert" className="b-field-error">
              Couldn’t read that folder. Choose a project folder on {computer}.
            </p>
          )}
        </>
      )}
    </div>
  );
}
