// A bot's skills in its Settings, on the engine (#3651): its own skills, from its folder, and its
// agent program's, as the agent last reported them, each saying whose it is with the "/" menu's
// words. One of its own opens on a page of Settings to read, edit and save, or remove; Remove
// archives it on the engine, and Undo puts it back. The agent program's skills are only listed:
// nothing here reads or writes the agent program's own home.
import {
  MAX_SKILL_DESCRIPTION_CHARS,
  nameInWords,
  type BotSkills,
  type ConnectionState,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { skillRemovalUpdate } from "../feature-update.tsx";
import { useBridge } from "../bridge.tsx";
import { BackIcon, ChevronIcon } from "../icons.tsx";
import { mouseWasLast } from "../kept-focus.ts";
import { OWN_MARK } from "../menu-rows.ts";
import { SaysNow } from "../settings/SkillSays.tsx";
import { SKILL_NAME_MAX } from "../settings/skills-list.ts";
import { SKILLS_WORDS, waitingLine } from "../settings/skills-words.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { NOT_KEPT, usePageDraft, type DraftKind } from "./page-drafts.ts";
import { NextDraft } from "./parts.tsx";
import { Confirm } from "./Dialog.tsx";
import { DISCARD_WORDS } from "../kept-sheets.ts";
import { SkillSample } from "./SkillSample.tsx";
import { SKILLS_GROUP } from "./settings-sections.ts";
import {
  EDIT_DRAFT,
  overRead,
  pick,
  sameWords,
  type Edit,
  type Read,
  type Typed,
} from "./skill-edit.ts";
import type { ShownChanges } from "./use-changes.ts";
import { unusedLine } from "./words.ts";

/** A skill Remove archived, and the name Undo puts it back by, of the bot on its engine `on`. */
export type RemovedSkill = {
  name: string;
  archived: string;
  keptOther?: true;
  botId: string;
  on: string | null;
};

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export const notReported = (agent: string, bot: string) =>
  `${agent} hasn't listed its skills yet. They show here after ${bot}'s next run.`;

/**
 * The names of the skills in the bot's folder that it works without while it asks first, looked for
 * again with each new `when`, and the way to look again. A look that fails says nothing.
 */
export function useUnusedSkills(
  botId: string,
  asksFirst: boolean,
  when: string,
): [names: readonly string[], lookAgain: () => void] {
  const bridge = useBridge();
  const [found, setFound] = useState<{ botId: string; names: readonly string[] } | null>(null);
  const [looks, setLooks] = useState(0);
  useEffect(() => {
    if (!asksFirst) return;
    let live = true;
    bridge.invoke({ type: "listUnusedSkills", botId }).then(
      ({ names }) => live && setFound({ botId, names }),
      () => live && setFound(null),
    );
    return () => {
      live = false;
    };
  }, [bridge, botId, asksFirst, when, looks]);
  const names = asksFirst && found?.botId === botId ? found.names : [];
  return [names, () => setLooks((n) => n + 1)];
}

/** The Skills group: its rows, Add skill, and Undo of the last Remove. */
export function SkillsSection({
  botId,
  name,
  agent,
  unused,
  commandsRev,
  filesRev,
  runs,
  admin,
  connection,
  removed,
  changes,
  onOpen,
  onAdd,
  onUndo,
  onUndone,
  onReread,
  announce,
}: {
  botId: string;
  name: string;
  /** The agent program's name, as the app shows it: "Claude Code". */
  agent: string;
  /** The skills it works without while it asks first (`useUnusedSkills`). */
  unused: readonly string[];
  /** The bot's `commandsRev`: the list is read again when its agent reports a new one. */
  commandsRev: number;
  /** The bot's `filesRev`: another once a skill of its own changed, on any device. */
  filesRev?: number | undefined;
  /** The bot's running tasks: read again as one starts or ends, which is when shared skills come. */
  runs: string;
  admin: boolean;
  connection: ConnectionState;
  removed: RemovedSkill | null;
  changes: ShownChanges;
  onOpen: (skill: string) => void;
  onAdd: () => void;
  /** Undo was pressed. */
  onUndo: () => void;
  onUndone: () => void;
  /** Try again was pressed: the list is read again. */
  onReread: () => void;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const [skills, setSkills] = useState<BotSkills | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [undoError, setUndoError] = useState<{ skill: RemovedSkill; text: string } | null>(null);
  const retry = undoError?.skill === removed ? undoError : null;
  const [undoing, setUndoing] = useState(false);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let live = true;
    bridge.invoke({ type: "listBotSkills", botId }).then(
      (answer) => live && (setSkills(answer), setError(null)),
      (failure: unknown) => live && setError(message(failure)),
    );
    return () => {
      live = false;
    };
  }, [bridge, botId, commandsRev, filesRev, runs, removed, reads]);

  const undo = async (skill: RemovedSkill) => {
    setUndoing(true);
    onUndo();
    setUndoError(null);
    try {
      await bridge.invoke({
        type: "restoreBotSkill",
        botId,
        archived: skill.archived,
        stamp: await screenStamp(bridge, shownStamp(connection)),
      });
      announce(`${skill.name} is back`);
      onUndone();
    } catch (failure) {
      setUndoError({ skill, text: message(failure) });
    } finally {
      setUndoing(false);
    }
  };

  const own = skills?.own ?? [];
  const theirs = skills?.agent ?? [];
  // A renamed copy and a new shared skill can both be waiting on the old name.
  const reasons = new Map<string, Set<string>>();
  for (const { name, why } of skills?.left ?? []) {
    const lines = reasons.get(name) ?? new Set<string>();
    lines.add(why);
    reasons.set(name, lines);
  }
  const warnings = (skill: string) =>
    [...(reasons.get(skill) ?? [])].map((line) => <small key={line}>{line}</small>);
  const missing = [...reasons.keys()].filter((name) => !own.some((skill) => skill.name === name));
  const waiting = skills?.waiting ?? [];
  const count = own.length + theirs.length + missing.length + waiting.length;
  return (
    // A heading and its rows, as More and Manage are: not one of the six sections.
    <div className="b-skills" data-testid="bot-skills">
      <h3 className="b-tabgroup" tabIndex={-1} data-bs-skills="">
        {SKILLS_GROUP}
      </h3>
      {skills === null && !error && <p role="status">Loading skills…</p>}
      {skills !== null && count > 0 && (
        <dl className="facts">
          {own.map((skill) => (
            <div key={`own-${skill.name}`}>
              <button
                type="button"
                className="b-open"
                data-bs={`skill-${skill.name}`}
                onClick={() => onOpen(skill.name)}
              >
                <span className="b-open-body">
                  <span className="b-row-main">
                    <span>{nameInWords(skill.name)}</span>
                    {warnings(skill.name)}
                    {unused.includes(skill.name) && <small>{unusedLine(name)}</small>}
                    {changes.by("skill", skill.name) && (
                      <small>{changes.by("skill", skill.name)}</small>
                    )}
                  </span>
                  <span className="b-open-value">
                    <span>{skill.shared ? SKILLS_WORDS.shared : `${name}${OWN_MARK}`}</span>
                  </span>
                </span>
                <ChevronIcon />
              </button>
            </div>
          ))}
          {missing.map((skill) => (
            <div key={`left-${skill}`} className="b-row" data-skill-source="shared">
              <dt className="b-row-main">
                <span>{skill}</span>
                {warnings(skill)}
              </dt>
              <dd>{SKILLS_WORDS.shared}</dd>
            </div>
          ))}
          {/* Each its own row, by its own name: a newer one of that name can stand above. */}
          {waiting.map((skill, at) => (
            <div key={`waits-${at}`} className="b-row" data-skill-source="archive">
              <dt className="b-row-main">
                <span>
                  {skill.name === undefined ? SKILLS_WORDS.ownUnnamed : nameInWords(skill.name)}
                </span>
                <small>{waitingLine(skill)}</small>
              </dt>
              <dd>{`${name}${OWN_MARK}`}</dd>
            </div>
          ))}
          {theirs.map((skill) => (
            <div key={`agent-${skill.name}`} className="b-row" data-skill-source="agent">
              <dt className="b-row-main">
                <span>{skill.name}</span>
                {skill.description && <small>{skill.description}</small>}
              </dt>
              <dd>{`${agent}${OWN_MARK}`}</dd>
            </div>
          ))}
        </dl>
      )}
      {skills !== null && count === 0 && <p className="b-hint">No skills yet.</p>}
      {skills !== null && skills.agent === null && (
        <p className="b-hint">{notReported(agent, name)}</p>
      )}
      {/* One just removed here says so itself, with Undo. */}
      {skills !== null &&
        changes.gone("skill", [...own.map((each) => each.name), removed?.name]).map((line) => (
          <p key={line} className="b-hint">
            {line}
          </p>
        ))}
      {removed && (
        <p
          className={retry ? "b-field-error" : "b-hint b-skill-removed"}
          role={retry ? "alert" : "status"}
        >
          {removed.keptOther
            ? SKILLS_WORDS.keptOther(nameInWords(removed.name))
            : SKILLS_WORDS.removed(nameInWords(removed.name), name)}{" "}
          {retry && `${retry.text} `}
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={
              !admin || undoing || removed.on !== connection.gatewayId || removed.botId !== botId
            }
            onClick={() => void undo(removed)}
          >
            {retry ? "Try again" : "Undo"}
          </button>
        </p>
      )}
      {error && (
        <p className="b-field-error" role="alert">
          {error}{" "}
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => (setReads(reads + 1), onReread())}
          >
            Try again
          </button>
        </p>
      )}
      <div className="b-actions">
        <button type="button" className="button" data-size="sm" disabled={!admin} onClick={onAdd}>
          {SKILLS_WORDS.add}
        </button>
      </div>
    </div>
  );
}

function SubHead({ title, onBack, busy }: { title: string; onBack: () => void; busy: boolean }) {
  return (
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
        {title}
      </h3>
    </div>
  );
}

/** A skill as its page has read it. `folder`: which folder it is, a shared skill's copy as well. */
type Shown = Read & { editable: boolean; folder: string | undefined };

type SkillPageProps = {
  botId: string;
  name: string;
  agent: string;
  skill: string;
  /** The bot's `filesRev`: another once a skill of its own changed, on any device. */
  filesRev?: number | undefined;
  visible?: boolean;
  /** The bot works without it while it asks first. */
  unused: boolean;
  admin: boolean;
  connection: ConnectionState;
  announce: (text: string) => void;
  onBack: () => void;
  onRemoved: (removed: RemovedSkill) => void;
};

// The sample belongs to this page. Each connection still gets a fresh read and question.
export function SkillPage(props: SkillPageProps) {
  const { connection, visible = true, admin, onBack } = props;
  const [sample, setSample] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const clear = useCallback(() => {
    setSample("");
    setDiscarding(false);
  }, []);
  if (
    (sample || discarding) &&
    (!visible ||
      (connection.status === "connected" &&
        (!admin || !connection.canOperate || !connection.skillSamples)))
  )
    clear();
  useEffect(() => {
    window.addEventListener("pagehide", clear);
    return () => window.removeEventListener("pagehide", clear);
  }, [clear]);
  return (
    <>
      <SkillEditor
        key={JSON.stringify([shownStamp(connection), connection.hello])}
        {...props}
        sample={sample}
        setSample={setSample}
        onBack={() => (sample ? setDiscarding(true) : onBack())}
      />
      {discarding && (
        <Confirm
          {...DISCARD_WORDS}
          text="Your sample will be lost."
          onCancel={() => setDiscarding(false)}
          onAction={() => {
            clear();
            onBack();
          }}
        />
      )}
    </>
  );
}

/** One of the bot's own skills: its description and instructions to edit and save, as Add takes them, or remove. */
function SkillEditor({
  sample,
  setSample,
  visible = true,
  botId,
  name,
  agent,
  skill,
  filesRev,
  unused,
  admin,
  connection,
  announce,
  onBack,
  onRemoved,
}: SkillPageProps & { sample: string; setSample: (value: string) => void }) {
  const bridge = useBridge();
  const [read, setRead] = useState<Shown | null>(null);
  // The same draft follows the person between this page and Settings › Skills.
  const [kept, changeEdit, isUnkept, nextDraft] = usePageDraft(
    EDIT_DRAFT,
    connection,
    `${botId}/${skill}`,
  );
  const [working, setWorking] = useState<"save" | "remove" | null>(null);
  const busy = working !== null;
  const [error, setError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const textField = useRef<HTMLTextAreaElement>(null);
  const load = useCallback(async () => {
    const [answer, listed] = await Promise.all([
      bridge.invoke({ type: "readBotSkill", botId, name: skill }),
      bridge.invoke({ type: "listBotSkills", botId }).catch(() => null),
    ]);
    const { hash, editable, made: folder } = answer;
    // A new version of a shared skill comes as a new folder: `made` says another skill only of the
    // bot's own.
    const isOwn = listed?.own.some((each) => each.name === skill && !each.shared);
    const made = isOwn ? folder : undefined;
    const now = { revision: hash, made, folder, editable, ...pick(answer) };
    setRead(now);
    return now;
  }, [bridge, botId, skill]);
  useEffect(() => {
    let live = true;
    load().then(
      () => live && setError(null),
      (failure: unknown) => live && setError(message(failure)),
    );
    return () => {
      live = false;
    };
  }, [load, reads]);
  // Changed since, here or elsewhere. Quietly: what a press here couldn't do stays said.
  const readAt = useRef(filesRev);
  useEffect(() => {
    if (readAt.current === filesRev) return;
    readAt.current = filesRev;
    load().catch(() => {});
  }, [load, filesRev]);

  const run = async (what: "save" | "remove", work: () => Promise<void>) => {
    setWorking(what);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setWorking(null);
    }
  };
  /** Saves what is typed over `over`, the text the person has seen. */
  const save = (sent: Edit, over: Shown) =>
    run("save", async () => {
      let saved: Read;
      try {
        await bridge.invoke({
          type: "saveBotSkill",
          ...{ botId, name: skill, ...pick(sent), hash: over.revision },
          ...(over.folder !== undefined && { made: over.folder }),
          stamp: await screenStamp(bridge, shownStamp(connection)),
        });
        saved = await load();
        // The bot changed it in that moment: the page shows both.
        if (!sameWords(saved, sent)) return;
      } catch (failure) {
        // It changed since, or it was saved and the answer was lost: what is there now says which.
        const there = await load().catch(() => null);
        if (!there || there.revision === over.revision || sameWords(there, over)) throw failure;
        if (!sameWords(there, sent)) return; // The page shows both.
        saved = there;
      }
      // What was typed since then stays, over what was just saved.
      changeEdit((was) =>
        was !== null && (was.text !== sent.text || was.description !== sent.description)
          ? { ...was, base: saved, stage: undefined }
          : null,
      );
      announce("Skill saved");
      // Save stays off with nothing left to save: the keyboard goes back to the text.
      if (!mouseWasLast() && document.activeElement === document.body)
        textField.current?.focus({ preventScroll: true });
    });
  /** Archives the skill as the person has seen it: the engine refuses one that changed since. */
  const remove = ({ revision, folder }: Shown) =>
    run("remove", async () => {
      const { archived, keptOther } = await bridge
        .invoke({
          type: "removeBotSkill",
          ...{ botId, name: skill, hash: revision },
          ...(folder !== undefined && { made: folder }),
          stamp: await screenStamp(bridge, shownStamp(connection)),
        })
        .catch(async (failure: unknown) => {
          // The page shows what is there now, beside what is typed.
          await load().catch(() => null);
          throw failure;
        });
      announce(
        keptOther ? SKILLS_WORDS.keptOther(nameInWords(skill)) : `Removed ${nameInWords(skill)}`,
      );
      onRemoved({
        name: skill,
        archived,
        ...(keptOther && { keptOther }),
        botId,
        on: connection.gatewayId,
      });
    });

  const update = skillRemovalUpdate(error, connection.computer);
  const { edit, since: later, another, settled } = overRead(kept, read);
  const since = working === "save" ? null : later;
  const { text, description } = edit ?? read ?? { text: "", description: "" };
  const editable = admin && read?.editable === true;
  const changed = read !== null && (text !== read.text || description !== read.description);
  const isTyped = EDIT_DRAFT.typed(edit);
  const type = (next: Partial<Typed>) =>
    changeEdit((was) => ({
      ...(was && EDIT_DRAFT.typed(was) ? was : { base: read!, ...pick(read!) }),
      ...next,
      // Even the original words are a new edit while Save is replacing them.
      ...(working === "save" && { stage: "compare" as const }),
    }));
  useEffect(() => {
    // Saved after all, by a press whose answer never came.
    if (!busy && settled) changeEdit(() => null);
  }, [busy, settled, changeEdit]);
  return (
    <div data-testid="skill-page" data-keeps-words="">
      <SubHead title={nameInWords(skill)} onBack={onBack} busy={busy} />
      {!read && !error && <p role="status">Loading skill…</p>}
      {read && (
        <>
          {unused && <p className="b-hint">{unusedLine(name)}</p>}
          {!read.editable && <p className="b-hint">{SKILLS_WORDS.botOnly(name, agent)}</p>}
          {since && <SaysNow read={since} another={another} />}
          <label className="b-field">
            <span>{SKILLS_WORDS.description}</span>
            <input
              className="input"
              type="text"
              value={description}
              maxLength={MAX_SKILL_DESCRIPTION_CHARS}
              placeholder={SKILLS_WORDS.whenHint}
              readOnly={!editable}
              disabled={working === "remove"}
              onChange={(event) => type({ description: event.target.value })}
            />
          </label>
          <label className="b-field">
            <span>{SKILLS_WORDS.instructions}</span>
            <textarea
              ref={textField}
              className="input b-skill-text"
              value={text}
              readOnly={!editable}
              disabled={working === "remove"}
              spellCheck={false}
              onChange={(event) => type({ text: event.target.value })}
            />
          </label>
          {isUnkept && (
            <p className="b-hint" role="status">
              {NOT_KEPT}
            </p>
          )}
          {since && editable && <p className="b-hint">{SKILLS_WORDS.overIt}</p>}
          <div className="b-actions" style={{ marginTop: 8 }}>
            <NextDraft
              announce={announce}
              field={() => textField.current}
              show={nextDraft}
              busy={busy}
            />
            {isTyped && (
              <button
                type="button"
                className="button"
                data-variant="quiet"
                data-size="sm"
                disabled={busy}
                onClick={() => {
                  changeEdit(() => null);
                  setError(null);
                  textField.current?.focus();
                }}
              >
                {SKILLS_WORDS.cancel}
              </button>
            )}
            {read.editable && (
              <button
                type="button"
                className="button"
                data-variant="primary"
                data-size="sm"
                disabled={!editable || busy || !changed}
                onClick={() => void save(edit!, read)}
              >
                {SKILLS_WORDS.save}
              </button>
            )}
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={!admin || busy}
              onClick={() => void remove(read)}
            >
              {SKILLS_WORDS.remove}
            </button>
          </div>
          {visible && admin && connection.skillSamples && (
            <SkillSample
              sample={sample}
              setSample={setSample}
              botId={botId}
              skill={skill}
              revision={read.revision}
              folder={read.folder}
              changed={changed}
              busy={busy}
            />
          )}
        </>
      )}
      {error && (
        <p className="b-field-error" role="alert">
          {update?.line ?? error} {update?.button}
          {!read && !update && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => setReads(reads + 1)}
            >
              Try again
            </button>
          )}
        </p>
      )}
    </div>
  );
}

/** A new skill as typed so far, kept until it is added. */
export const SKILL_DRAFT: DraftKind<{ skill: string; description: string; text: string }> = {
  page: "skill",
  blank: { skill: "", description: "", text: "" },
  typed: ({ skill, description, text }) => skill !== "" || description !== "" || text !== "",
  parse: ({ skill, description, text }) =>
    typeof skill === "string" && typeof description === "string" && typeof text === "string"
      ? { skill, description, text }
      : null,
};

/** A new skill of the bot's own: a name, a description and instructions. */
export function AddSkillPage({
  botId,
  admin,
  connection,
  announce,
  onBack,
  onAdded,
}: {
  botId: string;
  admin: boolean;
  connection: ConnectionState;
  announce: (text: string) => void;
  onBack: () => void;
  onAdded: (skill: string) => void;
}) {
  const bridge = useBridge();
  const textField = useRef<HTMLTextAreaElement>(null);
  const [draft, change, , nextDraft] = usePageDraft(SKILL_DRAFT, connection, botId);
  const { skill, description, text } = draft;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await bridge.invoke({
        type: "addBotSkill",
        botId,
        name: skill.trim(),
        description: description.trim(),
        text,
        stamp: await screenStamp(bridge, shownStamp(connection)),
      });
      change((was) => (was === draft ? SKILL_DRAFT.blank : was));
      announce(`Added ${skill.trim()}`);
      onAdded(skill.trim());
    } catch (failure) {
      setError(message(failure));
      setBusy(false);
    }
  };
  const ready = admin && !busy && skill.trim() !== "" && description.trim() !== "";
  return (
    <div data-testid="skill-add" data-keeps-words="">
      <SubHead title={SKILLS_WORDS.fresh} onBack={onBack} busy={busy} />
      <label className="b-field">
        <span>{SKILLS_WORDS.name}</span>
        <input
          className="input"
          type="text"
          autoFocus
          value={skill}
          maxLength={SKILL_NAME_MAX}
          placeholder={SKILLS_WORDS.nameHint}
          disabled={busy}
          spellCheck={false}
          autoCapitalize="off"
          onChange={(event) => {
            const { value } = event.target;
            change((was) => ({ ...was, skill: value }));
            setError(null);
          }}
        />
      </label>
      <label className="b-field">
        <span>{SKILLS_WORDS.description}</span>
        <input
          className="input"
          type="text"
          value={description}
          maxLength={MAX_SKILL_DESCRIPTION_CHARS}
          placeholder={SKILLS_WORDS.whenHint}
          disabled={busy}
          onChange={(event) => {
            const { value } = event.target;
            change((was) => ({ ...was, description: value }));
          }}
        />
      </label>
      <label className="b-field">
        <span>{SKILLS_WORDS.instructions}</span>
        <textarea
          ref={textField}
          className="input b-skill-text"
          value={text}
          disabled={busy}
          onChange={(event) => {
            const { value } = event.target;
            change((was) => ({ ...was, text: value }));
          }}
        />
      </label>
      <div className="b-actions" style={{ marginTop: 8 }}>
        <NextDraft
          announce={announce}
          field={() => textField.current}
          show={nextDraft}
          busy={busy}
        />
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="sm"
          disabled={!ready}
          onClick={() => void add()}
        >
          {SKILLS_WORDS.add}
        </button>
      </div>
      {error && (
        <p className="b-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
