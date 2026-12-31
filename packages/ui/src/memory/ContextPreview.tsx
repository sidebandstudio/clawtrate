// Preview context (#3561): what the engine gives a bot when its next turn starts in its main
// conversation, part by part in order, each with its size, read without sending anything.
import type { ConnectionState, TurnContext } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { machineName } from "../format.ts";
import { BackIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { MemoryText } from "./BotMemory.tsx";
import {
  AHEAD,
  LOADED,
  PREVIEW_CONTEXT,
  SKILLS,
  contextPreview,
  previewError,
  previewInfo,
  previewOffline,
} from "./context-preview.ts";

export function ContextView({
  name,
  where,
  online,
  context,
  error,
  on,
}: {
  name: string;
  where: string;
  online: boolean;
  context: TurnContext | null;
  error: string | null;
  on: { back: () => void; retry: () => void };
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const placeholder = context?.placeholder;
  const preview = context && contextPreview(context, name);
  const part = (
    { heading, size, line, text }: ReturnType<typeof contextPreview>["parts"][number],
    key: number,
  ) => (
    <li key={key} className="b-note memory-item">
      <div className="ctx-head">
        <b>{heading}</b>
        <small>{size}</small>
      </div>
      {line && <small>{line}</small>}
      <MemoryText text={text.trimEnd()} placeholder={placeholder} />
    </li>
  );
  return (
    <div data-testid="context-page">
      <div className="b-subhead">
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Back to memory"
          onClick={on.back}
        >
          <BackIcon />
        </button>
        <h3 ref={title} tabIndex={-1}>
          {PREVIEW_CONTEXT}
        </h3>
        <InfoTip id="context-info" about={PREVIEW_CONTEXT} />
      </div>
      <InfoCard id="context-info">{previewInfo(name)}</InfoCard>
      {!online && <p className="b-hint">{previewOffline(where, name)}</p>}
      {online && !context && !error && <p role="status">Reading…</p>}
      {error && (
        <p role="alert">
          {previewError(error)}{" "}
          <button type="button" className="button" onClick={on.retry}>
            Try again
          </button>
        </p>
      )}
      {preview && (
        <>
          {placeholder && (
            <p className="b-hint">
              {preview.before}
              <span className="ctx-placeholder">{placeholder}</span>
              {preview.after}
            </p>
          )}
          <section>
            <h4 className="b-group">{preview.opening}</h4>
            <ul className="memory-items">{preview.parts.map(part)}</ul>
          </section>
          <section>
            <h4 className="b-group">{AHEAD}</h4>
            <ul className="memory-items">{part(preview.note, 0)}</ul>
          </section>
          {preview.loads.length > 0 && (
            <section>
              <h4 className="b-group">{LOADED}</h4>
              <dl className="facts">
                {preview.loads.map((file) => (
                  <div key={file.name}>
                    <dt>{file.name}</dt>
                    <dd>{file.value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          <section>
            <h4 className="b-group">{SKILLS}</h4>
            <dl className="facts">
              {preview.skillsLine ? (
                <div>
                  <span>{preview.skillsLine}</span>
                </div>
              ) : (
                preview.skills.map((skill) => (
                  <div key={skill.name}>
                    <dt>{skill.name}</dt>
                    <dd>{skill.value}</dd>
                  </div>
                ))
              )}
            </dl>
          </section>
        </>
      )}
    </div>
  );
}

export function ContextPreview({
  botId,
  name,
  connection,
  onBack,
}: {
  botId: string;
  name: string;
  connection: ConnectionState;
  onBack: () => void;
}) {
  const bridge = useBridge();
  const [context, setContext] = useState<TurnContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const online = connection.status === "connected";
  // Read again when what it is made of changes, by a run or on any device.
  const { instructionsRev, filesRev } =
    useClawtrateState().bots.find((bot) => bot.id === botId) ?? {};
  const { profileRev } = connection;
  useEffect(() => {
    if (!online) return;
    let active = true;
    setError(null);
    bridge.invoke({ type: "readTurnContext", botId }).then(
      (read) => active && setContext(read),
      (failed: unknown) =>
        active && setError(failed instanceof Error ? failed.message : String(failed)),
    );
    return () => {
      active = false;
    };
  }, [
    bridge,
    botId,
    online,
    revision,
    connection.connectedAt,
    instructionsRev,
    filesRev,
    profileRev,
  ]);
  return (
    <ContextView
      name={name}
      where={machineName(connection)}
      online={online}
      context={context}
      error={error}
      on={{ back: onBack, retry: () => setRevision((value) => value + 1) }}
    />
  );
}
