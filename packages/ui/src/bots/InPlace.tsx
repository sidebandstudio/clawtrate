// A bot's name or label edited where it is shown (bots.md section 25): the text becomes a field
// in its place. Enter or a click away saves, Escape leaves the value as it was, an unchanged value
// sends nothing. A save that doesn't land keeps the text in the field with the reason under it,
// until the text is edited.
// What a save is held to (the value the field started from) is the caller's.

import {
  LabelChangedError,
  MAX_BOT_LABEL_CHARS,
  MAX_BOT_NAME_CHARS,
  NEEDS_A_NAME,
  type Bot,
} from "@clawtrate/core";
import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { composing } from "../held-keys.ts";
import { sentence } from "../format.ts";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { keptSheet, useKeptSheet } from "../kept-sheets.ts";

/** Text as a save compares it: spaces collapsed and the ends trimmed. */
const plain = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * What a field's Enter or a click away sends: the text made plain, or null for nothing (the value
 * unchanged, or emptied where empty doesn't save).
 */
export function fieldSends(text: string, initial: string, allowEmpty: boolean): string | null {
  const next = plain(text);
  if ((!next && !allowEmpty) || next === plain(initial)) return null;
  return next;
}

/**
 * Whether a key press submits a field: Enter pressed, not held (a repeat) and not the Enter that
 * ends a text composition. "Press Enter to use yours" is always a second press of its own.
 */
export const submitsOn = (event: {
  key: string;
  repeat: boolean;
  isComposing: boolean;
  keyCode?: number;
}) => event.key === "Enter" && !event.repeat && !composing(event);

/** What was typed in a field that closed before it could save, and the value it was typed over. */
export type KeptText = { text: string; over: string };
const openEditors = new WeakMap<KeptText, () => boolean>();

/** What the hero's "i" says on a connection that can't change a bot (bots.md section 2). */
export const heroAdminWords = (bot: string) =>
  `Changing ${bot}'s name and label needs admin access.`;

export function InPlaceField({
  value,
  label,
  maxLength,
  allowEmpty = false,
  emptyWords,
  tooLong,
  placeholder,
  multiline = false,
  className,
  testId,
  saves = true,
  keptAs = null,
  onSave,
  onDone,
}: {
  /** The value shown when the field opened. */
  value: string;
  /** The field's accessible name. */
  label: string;
  /** Absent where `tooLong` says so instead: a paste is never cut unseen. */
  maxLength?: number;
  /** An emptied field saves too (a label taken away); otherwise it leaves the value as it was. */
  allowEmpty?: boolean;
  /** Said under an emptied field that can't be empty, which then stays open; absent, it closes. */
  emptyWords?: string;
  /** Why the text is longer than is kept, or null: said while it is, and nothing is sent. */
  tooLong?: (text: string) => string | null;
  placeholder?: string;
  /** A text box that wraps, with a Save under it: New bot's job field, for a job. */
  multiline?: boolean;
  className: string;
  testId: string;
  /** False while the value can't be changed here: the field keeps its text and sends nothing. */
  saves?: boolean;
  /** Its key among the kept sheets (`kept-sheets.ts`): it opens on the text left there. */
  keptAs?: string | null;
  /** Throws to keep the field open with the error's words under it. */
  onSave: (text: string) => Promise<void>;
  /** A reopened field's save finished on its earlier row, so this one needs to read it. */
  onDone: (saved: boolean, from?: "reopened") => void;
}) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [text, setText] = useState(() => (keptAs && keptSheet<KeptText>(keptAs)?.text) || value);
  const draft: KeptText | null = plain(text) === plain(value) ? null : { text, over: value };
  const over = useKeptSheet(keptAs, draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Whether the error refuses the text, as against a label changed elsewhere: only a refusal is red.
  const [refused, setRefused] = useState(false);
  const settled = useRef(false);
  const errorId = useId();
  const long = plain(text) === "" ? null : (tooLong?.(text) ?? null);
  const said = error ?? long;

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  // A save can finish after the field was reopened with the same draft. Only a mounted
  // copy can close its editor. Never keep the editor alive with the draft after it leaves.
  useEffect(() => {
    if (!keptAs || !draft) return;
    openEditors.set(draft, () => {
      if (settled.current || !ref.current) return false;
      settled.current = true;
      over();
      onDone(true, "reopened");
      return true;
    });
    return () => {
      openEditors.delete(draft);
    };
  });

  const commit = async () => {
    if (busy || settled.current || !saves) return;
    if (!allowEmpty && emptyWords && !plain(text)) {
      setRefused(true);
      setError(emptyWords);
      ref.current?.focus();
      return;
    }
    if (long !== null) return ref.current?.focus();
    const next = fieldSends(text, value, allowEmpty);
    if (next === null) {
      settled.current = true;
      over();
      onDone(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(next);
      if (settled.current || !ref.current) {
        const copy = keptAs && keptSheet<KeptText>(keptAs);
        if (copy && copy.text === text && copy.over === value && !openEditors.get(copy)?.()) over();
        return;
      }
      over();
      settled.current = true;
      onDone(true);
    } catch (failure) {
      setBusy(false);
      setRefused(!(failure instanceof LabelChangedError));
      setError(failure instanceof Error ? failure.message : String(failure));
      ref.current?.focus();
    }
  };

  const field = {
    value: text,
    maxLength,
    placeholder,
    "aria-label": label,
    "aria-invalid": said ? true : undefined,
    "data-refused": said && (refused || !error) ? "" : undefined,
    "aria-describedby": said ? errorId : undefined,
    "aria-busy": busy || undefined,
    readOnly: busy,
    spellCheck: false,
    autoComplete: "off",
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setText(event.target.value);
      // The refusal was of the text as it stood: an edit clears it.
      setError(null);
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (composing(event)) return event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        const { repeat, isComposing, keyCode } = event.nativeEvent;
        if (submitsOn({ key: event.key, repeat, isComposing, keyCode })) void commit();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        settled.current = true;
        over();
        onDone(false);
      }
      // The rail's and the pane's own keys belong to their rows, not the field.
      event.stopPropagation();
    },
    onBlur: () => {
      if (!said) void commit();
    },
  };

  return (
    <div className={`in-place ${className}`} data-testid={testId}>
      {multiline ? (
        <textarea ref={ref} className="input b-job" rows={2} {...field} />
      ) : (
        <input ref={ref} type="text" className="in-place-input" {...field} />
      )}
      {multiline && (
        <div className="in-place-actions">
          {/* Pressed, the field keeps its focus: a click away would save first. */}
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="sm"
            disabled={busy || !saves}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void commit()}
          >
            Save
          </button>
        </div>
      )}
      {busy && (
        <p className="in-place-note" role="status">
          Saving…
        </p>
      )}
      {said && (
        <p className="in-place-error" id={errorId} role="alert">
          {said}
        </p>
      )}
    </div>
  );
}

/**
 * The Work pane hero's name and label (F-038, F-039): on a live admin connection each is a button
 * that turns into a field in its place, the label's empty state "Add a label" in grey; below admin
 * they are text, with the reason behind an "i".
 */
export function HeroText({
  bot,
  canEdit,
  explain,
  why = heroAdminWords(bot.name),
  editing,
  seen,
  onOpen,
  onSave,
  onDone,
}: {
  bot: Bot;
  /** A live admin connection on a host that writes, on the bot list's own read of it. */
  canEdit: boolean;
  /** Not offered for a reason the "i" gives (below admin); false when nothing is said. */
  explain: boolean;
  /** That reason, where it isn't the access of this connection. */
  why?: string | undefined;
  /** Which of the two is a field now. */
  editing: "name" | "label" | null;
  /** The value the open field started from. */
  seen: string | null;
  onOpen: (field: "name" | "label") => void;
  onSave: (text: string) => Promise<void>;
  onDone: () => void;
}) {
  return (
    <>
      {editing === "name" ? (
        <InPlaceField
          value={seen ?? ""}
          label={`Rename ${bot.name}`}
          maxLength={MAX_BOT_NAME_CHARS}
          emptyWords={NEEDS_A_NAME}
          className="work-name-field"
          testId="work-name-field"
          onSave={(text) => onSave(text)}
          onDone={onDone}
        />
      ) : canEdit ? (
        // The heading keeps the bot's name as its own: the button's name is the heading's content.
        <h2 aria-label={bot.name}>
          <button
            type="button"
            className="work-name"
            data-hero="name"
            aria-label={`${sentence(bot.name)} Rename`}
            title="Rename"
            onClick={() => onOpen("name")}
          >
            {bot.name}
          </button>
        </h2>
      ) : explain ? (
        <div className="work-name-row">
          <h2>{bot.name}</h2>
          <InfoTip id="work-hero-admin" about={`changing ${bot.name}'s name`} />
        </div>
      ) : (
        <h2>{bot.name}</h2>
      )}
      {!canEdit && explain && <InfoCard id="work-hero-admin">{why}</InfoCard>}
      {editing === "label" ? (
        <InPlaceField
          value={seen ?? ""}
          label={`${bot.name}'s label`}
          maxLength={MAX_BOT_LABEL_CHARS}
          allowEmpty
          placeholder="Add a label"
          className="work-label-field"
          testId="work-label-field"
          onSave={(text) => onSave(text)}
          onDone={onDone}
        />
      ) : canEdit ? (
        <button
          type="button"
          className="work-label"
          data-hero="label"
          data-empty={bot.theme ? undefined : true}
          aria-label={
            bot.theme ? `Change ${bot.name}'s label, ${bot.theme}` : `Add a label to ${bot.name}`
          }
          onClick={() => onOpen("label")}
        >
          {bot.theme ?? "Add a label"}
        </button>
      ) : (
        bot.theme && <p>{bot.theme}</p>
      )}
    </>
  );
}
