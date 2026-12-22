// A bot's Knowledge page in its Settings, on the engine (#3857): a person gives the bot a
// reference, a text file or a passage, and chooses how the bot takes it. Use this file puts it in
// the bot's files, Remember this saves it to its memory in the scope chosen, and Follow these steps
// makes one of its skills; each says where it came from. Below, what the bot has of what it was
// given, each with whom it is for and where it came from. Removing a file leaves what was
// remembered from it, and the other way round. Someone who may only read sees the list, with
// nothing to give or remove. Nothing here grants anything: what the bot may do is its
// Permissions, which the engine enforces.
import type { BotReferences, ConnectionState, MemoryScope, ReferenceOrigin } from "@clawtrate/core";
import { useEffect, useId, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import {
  BackIcon,
  BookmarkIcon,
  CheckIcon,
  CloseIcon,
  EyeIcon,
  FileIcon,
  MoreIcon,
  RepeatIcon,
  TrashIcon,
  UploadIcon,
} from "../icons.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import {
  ADD_FILE,
  CAME_WITH_IMPORT,
  CANCEL,
  CLOSE_FILE,
  clearFile,
  FILE_GONE_NEXT,
  FILE_KIND,
  FILE_NAME,
  FILE_TOO_LARGE,
  FILE_UNREAD,
  fileGoneLine,
  fileGoneTitle,
  giveButton,
  givenLine,
  giveHeading,
  hasHeading,
  KEEP_IN,
  KNOWLEDGE,
  listFailed,
  LOADING,
  MEMORY_KIND,
  MEMORY_REMOVED,
  NO_TEXT,
  NOT_TEXT_FILE,
  NOTHING_GIVEN,
  OPTIONS,
  READ_FAILED_NEXT,
  readFailedTitle,
  REMOVE,
  REMOVE_FILE,
  REMOVE_MEMORY,
  REMOVE_STEPS,
  REMOVE_THIS_MEMORY,
  removedLine,
  removeFileLine,
  removeMemoryLine,
  removeMissingLine,
  removeStepsLine,
  removeTitle,
  rowLine,
  scopeChoices,
  STEPS_KIND,
  STEPS_NAME,
  STEPS_WHEN,
  STEPS_WHEN_PLACEHOLDER,
  TEXT_LABEL,
  TEXT_PLACEHOLDER,
  TOO_LONG_TO_REMEMBER,
  TRY_AGAIN,
  useLimit,
  uses,
  VIEW_FILE,
  type ReferenceUse,
} from "./knowledge-words.ts";
import "./knowledge.css";

/** The longest file a bot is given here, and the longest memory item, as the engine takes them. */
const FILE_MAX_BYTES = 1024 * 1024;
const MEMORY_MAX_CHARS = 2000;

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** The longest name the page gives a file or steps. */
const NAME_MAX = 120;

/** Only letters, digits, dots, dashes and underscores, without accents, from a letter or digit. */
const plainPart = (part: string) =>
  part
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/-+/g, "-");

/**
 * A plain file name from a person's own: what the engine takes as a name in `references/`. A name
 * with nothing plain before its extension takes the fallback's, and keeps its own extension.
 */
export function plainName(name: string, fallback: string): string {
  const extension = /\.[A-Za-z0-9]{1,16}$/.exec(name)?.[0] ?? "";
  const own = plainPart(name.slice(0, name.length - extension.length));
  if (own === "" && extension === "") return fallback;
  const base = own === "" ? fallback.replace(/\.[^.]*$/, "") : own;
  return `${base.slice(0, NAME_MAX - extension.length)}${extension}`;
}

/** A skill's name from a file's: its name without its extension, lower case. */
const stepsNameOf = (name: string | null) =>
  plainName((name ?? "").replace(/\.[^.]*$/, "").toLowerCase(), "steps");

/** The first line of the text, for a skill's "when to use it", cut to fit. */
const firstLine = (text: string) =>
  (text.split("\n").find((line) => line.trim() !== "") ?? "").trim().slice(0, 120);

type Open =
  | { name: string; text: string }
  | { name: string; failed: "gone" | "other" }
  | { name: string; reading: true };
/** A file's Remove card keeps the file as it was listed when the card opened. */
type Confirm =
  | { kind: "file"; name: string; addedAt: number; missing: boolean }
  | { kind: "memory"; id: string; from: ReferenceOrigin }
  | { kind: "steps"; name: string };

/** Whether the file listed now is the one a Remove card was opened for. */
const sameFile = (
  now: BotReferences["files"][number] | undefined,
  then: { addedAt: number; missing: boolean },
) => now !== undefined && now.addedAt === then.addedAt && (now.missing === true) === then.missing;

export function KnowledgePage({
  botId,
  name,
  usesProfile,
  admin,
  connection,
  announce,
  onBack,
  activity,
}: {
  botId: string;
  name: string;
  /** Whether the bot gets the person's profile: About you is offered only then. */
  usesProfile: boolean;
  admin: boolean;
  connection: ConnectionState;
  announce: (text: string) => void;
  onBack: () => void;
  /**
   * The bot's tasks, each by its status and its last message: a turn starting or answering
   * changes it, and each change reads the list again, so what is listed follows the chat beside it.
   */
  activity: string;
}) {
  const bridge = useBridge();
  const ids = useId().replace(/[^\w-]/g, "");
  const picker = useRef<HTMLInputElement>(null);
  const listHead = useRef<HTMLHeadingElement>(null);
  const [use, setUse] = useState<ReferenceUse>("file");
  const [text, setText] = useState("");
  const [file, setFile] = useState<string | null>(null);
  const [fileName, setFileName] = useState("notes.txt");
  const [scope, setScope] = useState<Extract<MemoryScope, "bot" | "personal">>("bot");
  const [stepsName, setStepsName] = useState<string | null>(null);
  const [stepsWhen, setStepsWhen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ use: ReferenceUse; text: string } | null>(null);
  const [read, setRead] = useState<BotReferences | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const [options, setOptions] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  // Each pick, edit, clear and give counts: a file's read is used only if nothing came after it.
  const draft = useRef(0);
  const edited = () => {
    draft.current += 1;
  };

  useEffect(() => {
    let live = true;
    bridge.invoke({ type: "listBotReferences", botId }).then(
      (answer) => live && (setRead(answer), setReadError(null)),
      (failure: unknown) => live && setReadError(message(failure)),
    );
    return () => {
      live = false;
    };
  }, [bridge, botId, reads, activity]);
  // A file's confirmation says it goes with the next message, so it goes when the bot's tasks
  // next change.
  useEffect(() => setDone((was) => (was?.use === "file" ? null : was)), [activity]);
  // About you is the shared profile: written only while the bot uses it. Once the bot stops, its
  // own memory is chosen, and stays chosen if it uses the profile again: a new choice is needed.
  useEffect(() => {
    if (!usesProfile) setScope("bot");
  }, [usesProfile]);
  const keptIn = usesProfile ? scope : "bot";
  // A Remove card for a file closes once the list shows that file changed or gone.
  useEffect(() => {
    if (confirm?.kind !== "file" || read === null) return;
    if (
      !sameFile(
        read.files.find((each) => each.name === confirm.name),
        confirm,
      )
    )
      setConfirm(null);
  }, [read, confirm]);

  const stamp = () => screenStamp(bridge, shownStamp(connection));
  const origin: ReferenceOrigin =
    file === null ? { kind: "passage" } : { kind: "file", name: file };
  const shownStepsName = stepsName ?? stepsNameOf(file);
  const shownWhen = stepsWhen ?? firstLine(text);
  // What the chosen way can't do. A word, not a hook, but named like one: the lint's rules of
  // hooks want it called on every render, not only when the give form is drawn.
  const limit = useLimit(use, name);

  const choose = async (picked: File | undefined) => {
    edited();
    const mine = draft.current;
    setError(null);
    setDone(null);
    if (picked === undefined) return;
    if (picked.size > FILE_MAX_BYTES) return setError(FILE_TOO_LARGE);
    let words: string;
    try {
      words = await picked.text();
    } catch {
      if (mine === draft.current) setError(FILE_UNREAD);
      return;
    }
    // Something came after this pick: its read changes nothing.
    if (mine !== draft.current) return;
    // A file whose bytes aren't text reads with replacement characters or control characters
    // other than a tab and line breaks.
    const notText = [...words].some((char) => {
      const code = char.codePointAt(0)!;
      return code === 0xfffd || (code < 0x20 && code !== 9 && code !== 10 && code !== 13);
    });
    if (notText) return setError(NOT_TEXT_FILE);
    setText(words);
    setFile(plainName(picked.name, "notes.txt"));
    setStepsName(null);
    setStepsWhen(null);
  };

  const give = async () => {
    edited();
    setError(null);
    setDone(null);
    if (text.trim() === "") return setError(NO_TEXT);
    if (use === "memory" && [...text.trim()].length > MEMORY_MAX_CHARS) {
      return setError(TOO_LONG_TO_REMEMBER);
    }
    setBusy(true);
    try {
      if (use === "file") {
        await bridge.invoke({
          type: "addBotReference",
          botId,
          name: file ?? plainName(fileName, "notes.txt"),
          text,
          stamp: await stamp(),
        });
      } else if (use === "memory") {
        await bridge.invoke({
          type: "addMemoryItem",
          botId,
          scope: keptIn,
          text: text.trim(),
          from: origin,
          stamp: await stamp(),
        });
      } else {
        await bridge.invoke({
          type: "addBotSkill",
          botId,
          name: shownStepsName,
          description: shownWhen,
          text,
          from: origin,
          stamp: await stamp(),
        });
      }
      const said = givenLine(use, name);
      setDone({ use, text: said });
      announce(said);
      setText("");
      setFile(null);
      setStepsName(null);
      setStepsWhen(null);
      if (picker.current) picker.current.value = "";
    } catch (failure) {
      setError(message(failure));
    } finally {
      // Refused or not, the list is what the engine has now.
      setReads((n) => n + 1);
      setBusy(false);
    }
  };

  const view = async (fileShown: string) => {
    setOptions(null);
    setOpen({ name: fileShown, reading: true });
    try {
      const answer = await bridge.invoke({ type: "readBotReference", botId, name: fileShown });
      setOpen({ name: fileShown, text: answer.text });
    } catch {
      // Whether it is gone is the engine's list, read again, never the refusal's words.
      try {
        const now = await bridge.invoke({ type: "listBotReferences", botId });
        setRead(now);
        const there = now.files.some((each) => each.name === fileShown && !each.missing);
        setOpen({ name: fileShown, failed: there ? "other" : "gone" });
      } catch {
        setOpen({ name: fileShown, failed: "other" });
      }
    }
  };

  const remove = async (what: Confirm) => {
    setBusy(true);
    setError(null);
    try {
      if (what.kind === "file") {
        // The file is read again first: one changed or put back since the card opened stays.
        const now = await bridge.invoke({ type: "listBotReferences", botId });
        setRead(now);
        if (
          !sameFile(
            now.files.find((each) => each.name === what.name),
            what,
          )
        ) {
          setConfirm(null);
          return;
        }
        await bridge.invoke({
          type: "removeBotReference",
          botId,
          name: what.name,
          stamp: await stamp(),
        });
        if (open?.name === what.name) setOpen(null);
      } else if (what.kind === "memory") {
        await bridge.invoke({
          type: "changeMemoryItem",
          botId,
          id: what.id,
          text: null,
          stamp: await stamp(),
        });
      } else {
        await bridge.invoke({
          type: "removeBotSkill",
          botId,
          name: what.name,
          stamp: await stamp(),
        });
      }
      announce(what.kind === "memory" ? MEMORY_REMOVED : removedLine(what.name));
      setConfirm(null);
      setOptions(null);
      listHead.current?.focus();
    } catch (failure) {
      setError(message(failure));
    } finally {
      // Refused or not, the list is what the engine has now.
      setReads((n) => n + 1);
      setBusy(false);
    }
  };

  const files = read?.files ?? [];
  // About you only while the bot uses the profile.
  const memory = (read?.memory ?? []).filter((each) => usesProfile || each.scope !== "personal");
  const steps = read?.steps ?? [];
  // A file listed as missing is gone or changed: the bot doesn't have it.
  const present = new Set(files.filter((each) => !each.missing).map((each) => each.name));
  // What this bot remembers from a file of its own: an About you item names a file, which may have
  // been another bot's.
  const rememberedFrom = (fileShown: string) =>
    memory.filter(
      (each) =>
        each.scope !== "personal" && each.from.kind === "file" && each.from.name === fileShown,
    ).length;
  const empty = read !== null && files.length + memory.length + steps.length === 0;

  const optionsButton = (key: string, label: string) => (
    <button
      type="button"
      className="icon-button"
      data-variant="quiet"
      aria-label={OPTIONS(label)}
      aria-expanded={options === key}
      onClick={() => setOptions(options === key ? null : key)}
    >
      <MoreIcon />
    </button>
  );
  const confirmCard = (what: Confirm, title: string, line: string, button: string) => (
    <div className="b-note kn-confirm" role="group" aria-label={title}>
      <div className="kn-grow">
        <p>
          <b>{title}</b>
        </p>
        <p>{line}</p>
        {error && (
          <p className="b-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="b-actions kn-end">
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={busy}
            onClick={() => setConfirm(null)}
          >
            {CANCEL}
          </button>
          <button
            type="button"
            className="button"
            data-variant="danger"
            data-size="sm"
            disabled={busy}
            onClick={() => void remove(what)}
          >
            {button}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div data-testid="knowledge-page" className="kn">
      <div className="b-subhead">
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Back to settings"
          disabled={busy}
          onClick={onBack}
        >
          <BackIcon />
        </button>
        <h3 tabIndex={-1} data-bs-focus="">
          {KNOWLEDGE}
        </h3>
      </div>

      {admin && (
        <section aria-labelledby={`${ids}-give`}>
          <h4 className="b-group" id={`${ids}-give`}>
            {giveHeading(name)}
          </h4>
          <ul className="b-choices kn-uses" role="radiogroup" aria-labelledby={`${ids}-give`}>
            {uses(name).map((each) => (
              <li key={each.use}>
                <button
                  type="button"
                  className="b-choice"
                  role="radio"
                  aria-checked={use === each.use}
                  data-use={each.use}
                  onClick={() => {
                    setUse(each.use);
                    setError(null);
                    setDone(null);
                  }}
                >
                  <span className="kn-badge" aria-hidden="true">
                    {each.use === "file" ? (
                      <FileIcon />
                    ) : each.use === "memory" ? (
                      <BookmarkIcon />
                    ) : (
                      <RepeatIcon />
                    )}
                  </span>
                  <span className="b-choice-text">
                    <span className="b-choice-title">{each.title}</span>
                    <span className="b-choice-sub">{each.line}</span>
                  </span>
                  <CheckIcon className="b-tick" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>

          <div className="kn-form">
            <div className="b-actions">
              <input
                ref={picker}
                type="file"
                className="kn-picker"
                accept=".txt,.md,.markdown,.csv,.json,.text,text/plain,text/markdown,text/csv"
                aria-label={ADD_FILE}
                aria-hidden="true"
                tabIndex={-1}
                onChange={(event) => void choose(event.target.files?.[0])}
              />
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={busy}
                onClick={() => picker.current?.click()}
              >
                <UploadIcon aria-hidden="true" />
                {ADD_FILE}
              </button>
              {file !== null && (
                <span className="kn-chip" data-testid="knowledge-chosen">
                  <FileIcon aria-hidden="true" />
                  <span>{file}</span>
                  <button
                    type="button"
                    className="icon-button"
                    data-variant="quiet"
                    data-size="sm"
                    aria-label={clearFile(file)}
                    onClick={() => {
                      edited();
                      setFile(null);
                      setText("");
                      if (picker.current) picker.current.value = "";
                    }}
                  >
                    <CloseIcon />
                  </button>
                </span>
              )}
            </div>
            <label className="b-field">
              <span>{TEXT_LABEL}</span>
              <textarea
                className="input kn-text"
                value={text}
                placeholder={TEXT_PLACEHOLDER}
                disabled={busy}
                onChange={(event) => {
                  edited();
                  setText(event.target.value);
                  setDone(null);
                }}
              />
            </label>
            {use === "file" && file === null && (
              <label className="b-field">
                <span>{FILE_NAME}</span>
                <input
                  className="input"
                  type="text"
                  value={fileName}
                  maxLength={120}
                  disabled={busy}
                  onChange={(event) => {
                    edited();
                    setFileName(event.target.value);
                  }}
                />
              </label>
            )}
            {use === "memory" && (
              <div role="radiogroup" aria-labelledby={`${ids}-scope`}>
                <h4 className="b-group" id={`${ids}-scope`}>
                  {KEEP_IN}
                </h4>
                <ul className="b-choices">
                  {scopeChoices(name)
                    .filter((each) => each.scope === "bot" || usesProfile)
                    .map((each) => (
                      <li key={each.scope}>
                        <button
                          type="button"
                          className="b-choice"
                          role="radio"
                          aria-checked={keptIn === each.scope}
                          onClick={() => setScope(each.scope)}
                        >
                          <span className="b-choice-text">
                            <span className="b-choice-title">{each.title}</span>
                            <span className="b-choice-sub">{each.line}</span>
                          </span>
                          <CheckIcon className="b-tick" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                </ul>
              </div>
            )}
            {use === "steps" && (
              <>
                <label className="b-field">
                  <span>{STEPS_NAME}</span>
                  <input
                    className="input"
                    type="text"
                    value={shownStepsName}
                    maxLength={120}
                    disabled={busy}
                    onChange={(event) => {
                      edited();
                      setStepsName(event.target.value);
                    }}
                  />
                </label>
                <label className="b-field">
                  <span>{STEPS_WHEN}</span>
                  <input
                    className="input"
                    type="text"
                    value={shownWhen}
                    maxLength={1024}
                    placeholder={STEPS_WHEN_PLACEHOLDER}
                    disabled={busy}
                    onChange={(event) => {
                      edited();
                      setStepsWhen(event.target.value);
                    }}
                  />
                </label>
              </>
            )}
            <p className="b-hint">{limit}</p>
            <div className="b-actions kn-give">
              <button
                type="button"
                className="button"
                data-variant="primary"
                data-size="sm"
                disabled={busy}
                onClick={() => void give()}
              >
                {giveButton(use, name)}
              </button>
            </div>
            {error && confirm === null && (
              <p className="b-field-error" role="alert">
                {error}
              </p>
            )}
            {done && (
              <p className="b-hint kn-done" role="status">
                <CheckIcon aria-hidden="true" />
                {done.text}
              </p>
            )}
          </div>
        </section>
      )}

      <section aria-labelledby={`${ids}-has`} data-testid="knowledge-has">
        <h4 className="b-group" id={`${ids}-has`} ref={listHead} tabIndex={-1}>
          {hasHeading(name)}
        </h4>
        {read === null && !readError && <p role="status">{LOADING}</p>}
        {readError && (
          <div className="b-note" data-tone="warn">
            <div className="kn-grow">
              <p>{listFailed(readError)}</p>
              <div className="b-actions">
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  onClick={() => setReads((n) => n + 1)}
                >
                  {TRY_AGAIN}
                </button>
              </div>
            </div>
          </div>
        )}
        {empty && <p className="b-hint">{NOTHING_GIVEN}</p>}
        {read !== null && !empty && (
          <ul className="kn-list">
            {files.map((each) => {
              const key = `file:${each.name}`;
              const shown = open?.name === each.name ? open : null;
              return (
                <li
                  key={key}
                  className="kn-item"
                  data-kind="file"
                  data-name={each.name}
                  data-missing={each.missing ? "" : undefined}
                >
                  <div className="kn-row">
                    <span className="kn-badge" aria-hidden="true">
                      <FileIcon />
                    </span>
                    <span className="kn-words">
                      <b>{each.name}</b>
                      <span className="kn-line">
                        {rowLine(FILE_KIND, name, null)}
                        {each.imported && ` · ${CAME_WITH_IMPORT}`}
                      </span>
                      {each.missing && (
                        <span className="kn-line" data-tone="warn">
                          {fileGoneTitle(each.name, name)}
                        </span>
                      )}
                    </span>
                    {(admin || !each.missing) && optionsButton(key, each.name)}
                  </div>
                  {options === key && (
                    <div className="b-actions kn-end kn-options">
                      {!each.missing && (
                        <button
                          type="button"
                          className="button"
                          data-size="sm"
                          onClick={() => void view(each.name)}
                        >
                          <EyeIcon aria-hidden="true" />
                          {VIEW_FILE}
                        </button>
                      )}
                      {admin && (
                        <button
                          type="button"
                          className="button"
                          data-size="sm"
                          onClick={() => {
                            setError(null);
                            setConfirm({
                              kind: "file",
                              name: each.name,
                              addedAt: each.addedAt,
                              missing: each.missing === true,
                            });
                          }}
                        >
                          <TrashIcon aria-hidden="true" />
                          {REMOVE}
                        </button>
                      )}
                    </div>
                  )}
                  {confirm?.kind === "file" &&
                    confirm.name === each.name &&
                    confirmCard(
                      confirm,
                      removeTitle(each.name),
                      each.missing
                        ? removeMissingLine(name)
                        : removeFileLine(name, rememberedFrom(each.name)),
                      REMOVE_FILE,
                    )}
                  {shown && (
                    <FileView
                      open={shown}
                      bot={name}
                      onClose={() => setOpen(null)}
                      onRetry={() => void view(each.name)}
                    />
                  )}
                </li>
              );
            })}
            {memory.map((each) => {
              const key = `memory:${each.id}`;
              const fromFile = each.from.kind === "file" ? each.from.name : null;
              // Said only of the bot's own memory: an About you item may name another bot's file.
              const gone =
                fromFile !== null && each.scope !== "personal" && !present.has(fromFile)
                  ? fromFile
                  : null;
              return (
                <li key={key} className="kn-item" data-kind="memory">
                  <div className="kn-row">
                    <span className="kn-badge" aria-hidden="true">
                      <BookmarkIcon />
                    </span>
                    <span className="kn-words">
                      <b className="kn-clip">{each.text}</b>
                      <span className="kn-line">
                        {rowLine(MEMORY_KIND, name, each.from, each.scope === "personal")}
                      </span>
                      {gone !== null && <span className="kn-line">{fileGoneLine(gone)}</span>}
                    </span>
                    {admin && optionsButton(key, each.text.slice(0, 40))}
                  </div>
                  {options === key && (
                    <div className="b-actions kn-end kn-options">
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        onClick={() => {
                          setError(null);
                          setConfirm({ kind: "memory", id: each.id, from: each.from });
                        }}
                      >
                        <TrashIcon aria-hidden="true" />
                        {REMOVE}
                      </button>
                    </div>
                  )}
                  {confirm?.kind === "memory" &&
                    confirm.id === each.id &&
                    confirmCard(
                      confirm,
                      REMOVE_THIS_MEMORY,
                      removeMemoryLine(
                        name,
                        fromFile !== null && present.has(fromFile) ? fromFile : null,
                      ),
                      REMOVE_MEMORY,
                    )}
                </li>
              );
            })}
            {steps.map((each) => {
              const key = `steps:${each.name}`;
              return (
                <li key={key} className="kn-item" data-kind="steps">
                  <div className="kn-row">
                    <span className="kn-badge" aria-hidden="true">
                      <RepeatIcon />
                    </span>
                    <span className="kn-words">
                      <b>{each.name}</b>
                      <span className="kn-line">{rowLine(STEPS_KIND, name, each.from)}</span>
                    </span>
                    {admin && optionsButton(key, each.name)}
                  </div>
                  {options === key && (
                    <div className="b-actions kn-end kn-options">
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        onClick={() => {
                          setError(null);
                          setConfirm({ kind: "steps", name: each.name });
                        }}
                      >
                        <TrashIcon aria-hidden="true" />
                        {REMOVE}
                      </button>
                    </div>
                  )}
                  {confirm?.kind === "steps" &&
                    confirm.name === each.name &&
                    confirmCard(
                      confirm,
                      removeTitle(each.name),
                      removeStepsLine(name),
                      REMOVE_STEPS,
                    )}
                </li>
              );
            })}
          </ul>
        )}
        {open !== null && !files.some((each) => each.name === open.name) && "failed" in open && (
          <FileView
            open={open}
            bot={name}
            onClose={() => setOpen(null)}
            onRetry={() => void view(open.name)}
          />
        )}
      </section>
    </div>
  );
}

/** A file's text as the bot has it now, or why it couldn't be read and what the person can do. */
function FileView({
  open,
  bot,
  onClose,
  onRetry,
}: {
  open: Open;
  bot: string;
  onClose: () => void;
  onRetry: () => void;
}) {
  if ("reading" in open) return <p role="status">{LOADING}</p>;
  if ("failed" in open) {
    const gone = open.failed === "gone";
    return (
      <div className="b-note kn-view" data-tone="warn" role="alert" data-testid="knowledge-failed">
        <div className="kn-grow">
          <p>
            <b>{gone ? fileGoneTitle(open.name, bot) : readFailedTitle(open.name)}</b>
          </p>
          <p>{gone ? FILE_GONE_NEXT : READ_FAILED_NEXT}</p>
          <div className="b-actions">
            {!gone && (
              <button type="button" className="button" data-size="sm" onClick={onRetry}>
                {TRY_AGAIN}
              </button>
            )}
            <button type="button" className="button" data-size="sm" onClick={onClose}>
              {CLOSE_FILE}
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="b-note kn-view" data-testid="knowledge-file">
      <div className="kn-grow">
        <div className="kn-between">
          <b>{open.name}</b>
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            data-size="sm"
            aria-label={CLOSE_FILE}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <pre className="kn-original">{open.text}</pre>
      </div>
    </div>
  );
}
