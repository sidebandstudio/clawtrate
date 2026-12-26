// A bot's skills in its Settings, on the engine (#3651): its own skills, from its folder, and its
// agent program's, as the agent last reported them, each saying whose it is with the "/" menu's
// words. One of its own opens on a page of Settings to read, edit and save, or remove; Remove
// archives it on the engine, and Undo puts it back. The agent program's skills are only listed:
// nothing here reads or writes the agent program's own home.
import {
  nameInWords,
  type BotSkillRead,
  type BotSkills,
  type ConnectionState,
} from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { BackIcon, ChevronIcon } from "../icons.tsx";
import { OWN_MARK } from "../menu-rows.ts";
import { SKILLS_WORDS } from "../settings/skills-words.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { anotherSkill, SKILL_EDIT, usePageDraft, type DraftKind } from "./page-drafts.ts";
import { SKILLS_GROUP } from "./settings-sections.ts";
import type { ShownChanges } from "./use-changes.ts";

/** A skill Remove archived, and the name Undo puts it back by, of the bot on its engine `on`. */
export type RemovedSkill = { name: string; archived: string; botId: string; on: string | null };

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export const notReported = (agent: string, bot: string) =>
  `${agent} hasn't listed its skills yet. They show here after ${bot}'s next run.`;

/** Under a skill in a bot's folder that the bot works without while it asks first. */
export const unusedLine = (bot: string) => `Not used while ${bot} asks first.`;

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
  }, [bridge, botId, commandsRev, runs, removed, reads]);

  const undo = async (skill: RemovedSkill) => {
    setUndoing(true);
    onUndo();
    setError(null);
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
      setError(message(failure));
    } finally {
      setUndoing(false);
    }
  };

  const own = skills?.own ?? [];
  const theirs = skills?.agent ?? [];
  const left = skills?.left ?? [];
  const whyOf = (skill: string) => left.find((each) => each.name === skill)?.why;
  const missing = left.filter((each) => !own.some((skill) => skill.name === each.name));
  return (
    // A heading and its rows, as More and Manage are: not one of the six sections.
    <div className="b-skills" data-testid="bot-skills">
      <h3 className="b-tabgroup" tabIndex={-1} data-bs-skills="">
        {SKILLS_GROUP}
      </h3>
      {skills === null && !error && <p role="status">Loading skills…</p>}
      {skills !== null && own.length + theirs.length + missing.length > 0 && (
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
                    {whyOf(skill.name) && <small>{whyOf(skill.name)}</small>}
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
            <div key={`left-${skill.name}`} className="b-row" data-skill-source="shared">
              <dt className="b-row-main">
                <span>{skill.name}</span>
                <small>{skill.why}</small>
              </dt>
              <dd>{SKILLS_WORDS.shared}</dd>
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
      {skills !== null && own.length + theirs.length + missing.length === 0 && (
        <p className="b-hint">No skills yet.</p>
      )}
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
        <p className="b-hint b-skill-removed" role="status">
          {`Removed ${nameInWords(removed.name)}. It's in ${name}'s archive.`}{" "}
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={!admin || undoing}
            onClick={() => void undo(removed)}
          >
            Undo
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
          Add skill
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

const baseOf = ({ hash, made, description, text }: BotSkillRead) => ({
  revision: hash,
  made,
  description,
  text,
});

/** One of the bot's own skills: its description and instructions to edit and save, as Add takes them, or remove. */
export function SkillPage({
  botId,
  name,
  agent,
  skill,
  unused,
  admin,
  connection,
  announce,
  onBack,
  onRemoved,
}: {
  botId: string;
  name: string;
  agent: string;
  skill: string;
  /** The bot works without it while it asks first. */
  unused: boolean;
  admin: boolean;
  connection: ConnectionState;
  announce: (text: string) => void;
  onBack: () => void;
  onRemoved: (removed: RemovedSkill) => void;
}) {
  const bridge = useBridge();
  const [read, setRead] = useState<BotSkillRead | null>(null);
  const [draft, change] = usePageDraft(SKILL_EDIT, connection, `${botId}/${skill}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let live = true;
    bridge.invoke({ type: "readBotSkill", botId, name: skill }).then(
      (answer) => {
        if (!live) return;
        const base = baseOf(answer);
        change((was) => {
          if (!was || anotherSkill(was.base, base)) return null;
          // A change begun just after Save already sits on the saved words. Take their new
          // hash, never the hash of a change someone else made in the meantime.
          if (
            was.base.revision !== base.revision &&
            was.base.description.trim() === base.description.trim() &&
            was.base.text.trimEnd() === base.text.trimEnd()
          )
            return { ...was, base };
          return was;
        });
        setRead(answer);
        setError(null);
      },
      (failure: unknown) => live && setError(message(failure)),
    );
    return () => {
      live = false;
    };
  }, [bridge, botId, skill, reads, change]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      if (!draft || !read) return;
      const { description, text } = draft;
      await bridge.invoke({
        type: "saveBotSkill",
        botId,
        name: skill,
        description,
        text,
        hash: draft.base.revision,
        stamp: await screenStamp(bridge, shownStamp(connection)),
      });
      // Let the person go on editing the saved words while their new revision is read.
      setRead({ ...read, description, text });
      change((was) => (was === draft ? null : was));
      announce("Skill saved");
      setReads((n) => n + 1);
    });
  const remove = () =>
    run(async () => {
      const { archived } = await bridge.invoke({
        type: "removeBotSkill",
        botId,
        name: skill,
        stamp: await screenStamp(bridge, shownStamp(connection)),
      });
      announce(`Removed ${nameInWords(skill)}`);
      onRemoved({ name: skill, archived, botId, on: connection.gatewayId });
    });

  const editable = admin && read?.editable === true;
  const edit = editable && SKILL_EDIT.typed(draft) ? draft : null;
  const type = (over: BotSkillRead, next: { text?: string; description?: string }) =>
    change((was) => {
      const base = was?.base ?? baseOf(over);
      const now = {
        base,
        text: was?.text ?? over.text,
        description: was?.description ?? over.description,
        ...next,
      };
      return SKILL_EDIT.typed(now) ? now : null;
    });
  return (
    <div data-testid="skill-page" data-keeps-words="">
      <SubHead title={nameInWords(skill)} onBack={onBack} busy={busy} />
      {!read && !error && <p role="status">Loading skill…</p>}
      {read && (
        <>
          {unused && <p className="b-hint">{unusedLine(name)}</p>}
          {!read.editable && (
            <p className="b-hint">
              {`${name} wrote this skill where ${agent} keeps skills, so only ${name} changes it.`}
            </p>
          )}
          <label className="b-field">
            <span>Description</span>
            <input
              className="input"
              type="text"
              value={edit?.description ?? read.description}
              maxLength={1024}
              placeholder="What it does and when to use it"
              readOnly={!editable}
              disabled={busy}
              onChange={(event) => type(read, { description: event.target.value })}
            />
          </label>
          <label className="b-field">
            <span>Instructions</span>
            <textarea
              className="input b-skill-text"
              value={edit?.text ?? read.text}
              readOnly={!editable}
              disabled={busy}
              spellCheck={false}
              onChange={(event) => type(read, { text: event.target.value })}
            />
          </label>
          {read.editable && (
            <div className="b-actions" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="button"
                data-variant="primary"
                data-size="sm"
                disabled={busy || !edit}
                onClick={() => void save()}
              >
                Save
              </button>
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={!editable || busy}
                onClick={() => void remove()}
              >
                Remove
              </button>
            </div>
          )}
        </>
      )}
      {error && (
        <p className="b-field-error" role="alert">
          {error}{" "}
          {!read && (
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
  const [draft, change] = usePageDraft(SKILL_DRAFT, connection, botId);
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
      <SubHead title="New skill" onBack={onBack} busy={busy} />
      <label className="b-field">
        <span>Name</span>
        <input
          className="input"
          type="text"
          autoFocus
          value={skill}
          maxLength={255}
          placeholder="tide-table"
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
        <span>Description</span>
        <input
          className="input"
          type="text"
          value={description}
          maxLength={1024}
          placeholder="What it does and when to use it"
          disabled={busy}
          onChange={(event) => {
            const { value } = event.target;
            change((was) => ({ ...was, description: value }));
          }}
        />
      </label>
      <label className="b-field">
        <span>Instructions</span>
        <textarea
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
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="sm"
          disabled={!ready}
          onClick={() => void add()}
        >
          Add skill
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
