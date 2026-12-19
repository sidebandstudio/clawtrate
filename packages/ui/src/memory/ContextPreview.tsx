// Preview context (#3561): what the engine gives a bot when its next turn starts in its main
// conversation, part by part in order, each with its size, read without sending anything.
import type { ConnectionState, ContextPart, RuleStatus, TurnContext } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { knowsHeading, remembersHeading } from "../bots/file-words.ts";
import { size } from "../file-limits.ts";
import { machineName } from "../format.ts";
import { BackIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { MemoryText } from "./BotMemory.tsx";

export const previewInfo = (name: string) =>
  `What ${name} is given when its next turn starts in its main conversation, in order. Reading it sends nothing.`;

const bytes = (count: number) => (count < 1024 ? `${count} bytes` : size(count));
const lengthOf = (text: string) => new TextEncoder().encode(text).length;

/** A part's name, as the memory page names what it holds. */
export function partName(part: ContextPart, name: string): string {
  switch (part.kind) {
    case "instructions":
      return "Instructions";
    case "job":
      return "Personality";
    case "frame":
      return "Clawtrate's words";
    case "left-out":
      return "Size limit";
    case "situation":
      return "Where it is";
    case "memory":
      if (part.scope === "personal") return "Your profile";
      if (part.scope === "task") return "Notes from this conversation";
      return part.file === "USER.md" ? knowsHeading(name) : remembersHeading(name);
  }
}

const RULE_STATUS: Record<RuleStatus, string> = {
  enforced: "Enforced",
  bypassable: "Has a way around it",
  "not-enforced": "Not enforced: turns don't run",
};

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
  const part = (key: number, heading: string, text: string, grey?: string) => (
    <li key={key} className="b-note memory-item">
      <div className="ctx-head">
        <b>{heading}</b>
        <small>{bytes(lengthOf(text))}</small>
      </div>
      {grey && <small>{grey}</small>}
      <MemoryText text={text.trimEnd()} />
    </li>
  );
  const start = lengthOf(context?.parts.map((each) => each.text).join("") ?? "");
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
          Preview context
        </h3>
        <InfoTip id="context-info" about="Preview context" />
      </div>
      <InfoCard id="context-info">{previewInfo(name)}</InfoCard>
      {!online && (
        <p className="b-hint">
          Connect to {where} to preview what {name} gets.
        </p>
      )}
      {online && !context && !error && <p role="status">Reading…</p>}
      {error && (
        <p role="alert">
          Couldn't read this. {error}{" "}
          <button type="button" className="button" onClick={on.retry}>
            Try again
          </button>
        </p>
      )}
      {context && (
        <>
          <section>
            <h4 className="b-group">When its session opens, {bytes(start)}</h4>
            <ul className="memory-items">
              {context.parts.map((each, index) =>
                part(
                  index,
                  partName(each, name),
                  each.text,
                  each.cut ? "Cut to fit the size limit." : undefined,
                ),
              )}
            </ul>
          </section>
          <section>
            <h4 className="b-group">Ahead of its next message</h4>
            <ul className="memory-items">{part(0, "Clawtrate's note", context.note)}</ul>
          </section>
          {context.loads.length > 0 && (
            <section>
              <h4 className="b-group">Loaded by its agent program itself</h4>
              <dl className="facts">
                {context.loads.map((file) => (
                  <div key={file.name}>
                    <dt>{file.name}</dt>
                    <dd>{bytes(file.size)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          {context.rules && context.ruleStatus && (
            <section>
              <h4 className="b-group">Rules</h4>
              <dl className="facts">
                {context.rules.deny.map((pattern) => (
                  <div key={pattern}>
                    <dt>No {pattern}</dt>
                    <dd>{RULE_STATUS[context.ruleStatus!.deny[pattern] ?? "not-enforced"]}</dd>
                  </div>
                ))}
                {context.rules.writeOnly && (
                  <div>
                    <dt>Changes only {context.rules.writeOnly.join(", ")}</dt>
                    <dd>{RULE_STATUS[context.ruleStatus.writeOnly ?? "not-enforced"]}</dd>
                  </div>
                )}
              </dl>
            </section>
          )}
          <section>
            <h4 className="b-group">Skills</h4>
            <dl className="facts">
              {context.skills === null ? (
                <div>
                  <span>Known after {name}'s next turn.</span>
                </div>
              ) : context.skills.length === 0 ? (
                <div>
                  <span>None.</span>
                </div>
              ) : (
                context.skills.map((skill) => (
                  <div key={skill.name}>
                    <dt>{skill.name}</dt>
                    <dd>{skill.source === "bot" ? `${name}'s own` : "The program's"}</dd>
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
  }, [bridge, botId, online, revision, connection.connectedAt]);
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
