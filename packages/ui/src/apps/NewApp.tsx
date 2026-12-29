import { unansweredSend, type Bot } from "@clawtrate/core";
import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { Select } from "../bots/parts.tsx";
import { unconfirmedNewTask } from "../live.ts";
import { CloseIcon } from "../icons.tsx";
import { SettingsRow } from "../settings/parts.tsx";
import { NEW_APP, newAppRequest } from "./words.ts";

export type AppRequest = { chosen: string; asked: string };
export type SetAppRequest = Dispatch<SetStateAction<AppRequest | null>>;

/** A new app: which bot makes it and what it should do, sent as the first message of its own task. */
export function NewApp({
  bots,
  request,
  onRequest,
  onClose,
  onMade,
}: {
  bots: readonly Bot[];
  request: AppRequest;
  onRequest: SetAppRequest;
  onClose: () => void;
  onMade: (botId: string, key: string) => void;
}) {
  const bridge = useBridge();
  const field = useRef<HTMLTextAreaElement>(null);
  const [sent, setSent] = useState<string | null>(null);
  const sending = sent !== null;
  const [refused, setRefused] = useState<string | null>(null);
  const { chosen, asked } = request;
  const bot = bots.find((each) => each.id === chosen);
  const available = !!bot;
  const start = async () => {
    if (!available || sending || asked.trim() === "") return field.current?.focus();
    setSent(asked);
    onRequest({ chosen, asked: "" });
    setRefused(null);
    try {
      const { key } = await bridge.invoke({
        type: "createTask",
        botId: chosen,
        text: newAppRequest(asked),
        label: null,
      });
      onMade(chosen, key);
    } catch (failure) {
      setSent(null);
      if (unansweredSend(failure)) {
        const { title, reason } = unconfirmedNewTask(failure, bot.name);
        setRefused(`${title} ${reason}`);
        return;
      }
      // A notification may have closed the sheet, or new words taken their place.
      onRequest((current) =>
        current && current.asked.trim() === "" ? { ...current, asked } : current,
      );
      setRefused(failure instanceof Error ? failure.message : String(failure));
    }
  };
  return (
    <Dialog
      kind="create"
      labelledBy="a-new-title"
      onClose={() => {
        if (!sending) onClose();
      }}
      testId="new-app-sheet"
    >
      <form
        className="b-sheet a-new"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <header className="b-head">
          <h2 id="a-new-title" tabIndex={-1}>
            {NEW_APP.title}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            data-variant="quiet"
            aria-label="Close"
            title="Close (Esc)"
            disabled={sending}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body">
          {(bots.length > 1 || !available) && (
            <SettingsRow title={NEW_APP.bot}>
              <Select
                label={NEW_APP.bot}
                labelShown={false}
                value={chosen}
                none={NEW_APP.choose}
                disabled={sending}
                choices={bots.map((each) => ({
                  value: each.id,
                  label: each.name,
                  icon: <Avatar bot={each} />,
                }))}
                onChoose={(chosen) => onRequest({ ...request, chosen })}
              />
            </SettingsRow>
          )}
          {!available && (
            <p className="form-error" role="alert">
              {NEW_APP.unavailable}
            </p>
          )}
          <label className="b-field">
            <span>{NEW_APP.field}</span>
            <textarea
              ref={field}
              className="input b-job"
              data-b-focus=""
              data-keeps-words=""
              rows={5}
              readOnly={sending}
              value={sent ?? asked}
              maxLength={2000}
              placeholder={NEW_APP.hint}
              onChange={(event) => onRequest({ ...request, asked: event.target.value })}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
                event.preventDefault();
                void start();
              }}
            />
          </label>
          <div className="a-examples">
            {NEW_APP.examples.map(([name, words]) => (
              <button
                key={name}
                disabled={sending}
                type="button"
                className="button"
                data-size="sm"
                aria-label={`Use the ${name} example`}
                onClick={() => {
                  onRequest({ ...request, asked: words });
                  field.current?.focus();
                }}
              >
                {name}
              </button>
            ))}
          </div>
          {refused && (
            <p className="form-error" role="alert">
              {refused}
            </p>
          )}
        </div>
        <footer className="b-foot">
          <button
            type="submit"
            className="button"
            data-variant="primary"
            data-size="lg"
            disabled={!available || sending || asked.trim() === ""}
          >
            {sending ? "Starting…" : NEW_APP.start}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
