// Settings › Skills: the skills bots share, first, then each bot's own. A skill's page turns it on
// for a bot, reads it and changes it; turning a bot's own on for another bot shares it. Everything
// comes from the engine, which places shared skills when a bot starts a run while idle.

import {
  MAX_SKILL_DESCRIPTION_CHARS,
  refusedOwnSkill,
  type Bot,
  type ConnectionState,
  type DeletedSkill,
  type OwnSkill,
  type SharedSkill,
  type SkillLibrary,
  type SkillPlace,
  type WaitingSkill,
} from "@clawtrate/core";
import type { SettingLink } from "@clawtrate/engine/wire";
import {
  Fragment,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { OpenSettings } from "../settings-close.ts";
import { skillRemovalUpdate } from "../feature-update.tsx";
import { canOperate } from "../access.ts";
import { Avatar } from "../Avatar.tsx";
import type { SectionView } from "../bots/AccountsSection.tsx";
import { SKILL_DRAFT } from "../bots/BotSkills.tsx";
import { Confirm, Dialog } from "../bots/Dialog.tsx";
import { movePageDraft, NOT_KEPT, usePageDraft } from "../bots/page-drafts.ts";
import { NextDraft } from "../bots/parts.tsx";
import { requestBotSettings } from "../bots/settings-request.ts";
import {
  EDIT_DRAFT,
  overRead,
  pick,
  sameWords,
  type Edit,
  type Read,
  type Typed,
} from "../bots/skill-edit.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { ChevronIcon, SearchIcon } from "../icons.tsx";
import { SKILLS_TITLE } from "../settings-meta.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import {
  BackTo,
  PageAction,
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
  SettingsSwitchRow,
} from "./parts.tsx";
import { SkillDiffView } from "./SkillDiff.tsx";
import { Says, SaysNow } from "./SkillSays.tsx";
import { skillDiff, type Sides, type SkillDiff } from "./skills-diff.ts";
import {
  botsNamed,
  changedIds,
  followerIds,
  foundBy,
  inOrder,
  joinedRows,
  onIds,
  ownKey,
  sameName,
  skillNameError,
  skillStanding,
  SKILL_NAME_MAX,
  sharedKey,
  skillRows,
  type SkillRow,
} from "./skills-list.ts";
import { SKILLS_WORDS as W, waitingBeside } from "./skills-words.ts";
import "./skills.css";

/** From this many skills on, the list has a search field. */
const FIND_FROM = 10;
/** The most faces on a row; the row's line counts the rest. */
const FACES = 6;
/** How soon the list is read once more when the engine didn't know yet what a bot changed. */
const AGAIN_MS = 2_000;

/** Settings lists Skills: the engine in use keeps the skills bots share. */
export const skillsShown = (connection: ConnectionState): boolean =>
  connection.engine === true && connection.library === true;
/** The engine in use has answered, and keeps none. */
export const skillsGone = (connection: ConnectionState): boolean =>
  connection.status === "connected" && !skillsShown(connection);

type At =
  | { page: "list" }
  | { page: "new" }
  /** With `diff`, What's different: between the skill and that bot's own. */
  | { page: "skill"; row: SkillRow; diff?: string | undefined };
const pageKey = (at: At) => (at.page === "skill" ? at.row.key : at.page);
/** Where on which page something is said: `of` is the page, with its engine. */
type Place = { of: string; at: "list" | "top" | "bots" | "text" | "ask" | "diff" };
/** What a press just did, until the next press on that page. `undo` answers the page it leaves. */
type Told = Place & {
  text: string;
  undo?: (() => Promise<string | void | null>) | undefined;
  while?: While;
};
/**
 * What Undo needs: the bot it gives something back to, and the skill as the press left it; or the
 * skill it brings back.
 */
type While = { botId: string; skillId?: string; versionId?: string } | { deletedId: string };
/** On which page a bot is asked about, over which skill's row. */
type Asked = { of: string; key: string; bot: Bot };
/** A skill and a bot's own of that name, read whole: `versionId` is the shared one's. */
type Compared = {
  of: string;
  /** The skill as it was listed when both were read. */
  row: SkillRow;
  versionId: string;
  /** The bot's own, in every file. */
  hash: string | null;
  sides: Sides;
  diff: SkillDiff;
};
type Refused = Place & { text: string; own?: Bot | undefined };

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

const skillText = () =>
  document.querySelector<HTMLTextAreaElement>('[data-testid="settings"] .b-skill-text');

/** Focus on a part of the page just drawn, else on its title. */
const focusOn = (selector: string) => {
  const page = document.querySelector('[data-testid="settings"]');
  const found = page?.querySelector<HTMLElement>(selector);
  (found ?? page?.querySelector<HTMLElement>("#b-section-title"))?.focus();
};

function Faces({ bots }: { bots: readonly Bot[] }) {
  return (
    <span className="sk-faces" aria-hidden="true">
      {bots.slice(0, FACES).map((bot) => (
        <Avatar key={bot.id} bot={bot} />
      ))}
    </span>
  );
}

function ToldLine({ told, busy, onUndo }: { told: Told; busy: boolean; onUndo: () => void }) {
  return (
    <div className="sk-told" role="group" aria-label={W.told}>
      <span>{told.text}</span>
      {told.undo && (
        <button
          type="button"
          className="button"
          data-size="sm"
          aria-disabled={busy || undefined}
          onClick={onUndo}
        >
          {W.undo}
        </button>
      )}
    </div>
  );
}

/** Name the bot next to its removal failure, including when a deleted name is in use again. */
function removalLines(skill: SharedSkill | DeletedSkill, bots: readonly Bot[]) {
  return (skill.bots ?? []).flatMap(({ botId, on, left }) => {
    if (on || !left) return [];
    const bot = bots.find((each) => each.id === botId);
    return bot
      ? [
          <span key={botId}>
            <strong>{bot.name}</strong> {left}{" "}
          </span>,
        ]
      : [];
  });
}

/** The bots' own that wait for the deleted skill `name`'s copy to go, each beside its bot's name. */
const waitingLines = (waiting: readonly WaitingSkill[], name: string, bots: readonly Bot[]) =>
  waiting.flatMap((each, at) => {
    const bot = bots.find(({ id }) => id === each.botId);
    return bot
      ? [
          <span key={`waits-${at}`}>
            <strong>{bot.name}</strong> {waitingBeside(each, name)}{" "}
          </span>,
        ]
      : [];
  });

/** One row of the list; the same skill on several bots is one row, on the first of them. */
function ListRow({
  row,
  bots,
  single,
  onOpen,
  joining,
  onJoin,
}: {
  row: SkillRow;
  bots: readonly Bot[];
  /** With one bot there is nobody to share with: a row says what the skill is for. */
  single: boolean;
  onOpen: () => void;
  joining: true | undefined;
  /** Makes the same skill on several bots one that they share, where it can be. */
  onJoin?: (() => void) | undefined;
}) {
  const open = { title: row.skill.name, page: row.key, onOpen };
  const failed = row.kind === "shared" ? removalLines(row.skill, bots) : [];
  if (single)
    return (
      <SettingsOpenRow
        {...open}
        line={failed.length ? failed : row.skill.description || undefined}
      />
    );
  if (row.kind === "shared") {
    const on = onIds(row.skill);
    const changed = changedIds(row.skill);
    const line = (
      <>
        {(on.length > 0 || failed.length === 0) && W.on(botsNamed(bots, on))}
        {changed.length > 0 && (
          <span className="sk-look">
            {" · "}
            {W.changed(botsNamed(bots, changed), changed.length)}
          </span>
        )}
        {on.length > 0 && failed.length > 0 && <br />}
        {failed}
      </>
    );
    return (
      <SettingsOpenRow
        {...open}
        line={line}
        value={<Faces bots={bots.filter((bot) => on.includes(bot.id))} />}
      />
    );
  }
  const { skill, twins, alike, shared } = row;
  if (alike) {
    const names = botsNamed(
      bots,
      [skill, ...twins].map((each) => each.botId),
    );
    if (!onJoin) return <SettingsOpenRow {...open} line={W.alike(names)} />;
    return (
      <div className="sp-row sk-join">
        <button type="button" className="sk-open" data-page={row.key} onClick={onOpen}>
          <span className="sp-title">{skill.name}</span>
          <span className="sp-line">{W.alike(names)}</span>
        </button>
        <button
          type="button"
          className="button"
          data-size="sm"
          aria-label={W.joinOf(skill.name, names)}
          aria-disabled={joining}
          onClick={() => !joining && onJoin()}
        >
          {W.join}
        </button>
      </div>
    );
  }
  // Said only where it is known: both read whole, and not the same.
  const known = (other: { hash: string | null }) =>
    skill.hash !== null && other.hash !== null && other.hash !== skill.hash;
  const others = twins.filter(known).map((each) => W.whose(botsNamed(bots, [each.botId])));
  const line =
    others.length > 0
      ? W.differs(others.join(", "))
      : shared && known(shared)
        ? W.differs(W.theShared)
        : undefined;
  return (
    <SettingsOpenRow
      {...open}
      line={line}
      value={<span className="sk-whose">{W.whose(botsNamed(bots, [skill.botId]))}</span>}
    />
  );
}

/** The two fields of a skill's text, on New skill and while it is changed. */
function TextFields({ typed, onType }: { typed: Typed; onType: (next: Partial<Typed>) => void }) {
  return (
    <>
      <label className="b-field">
        <span>{W.when}</span>
        <input
          className="input"
          type="text"
          value={typed.description}
          maxLength={MAX_SKILL_DESCRIPTION_CHARS}
          placeholder={W.whenHint}
          onChange={(event) => onType({ description: event.target.value })}
        />
      </label>
      <label className="b-field">
        <span>{W.instructions}</span>
        <textarea
          className="input b-skill-text"
          value={typed.text}
          onChange={(event) => onType({ text: event.target.value })}
        />
      </label>
    </>
  );
}

function SaveRow({ line, children }: { line: string; children: ReactNode }) {
  return (
    <div className="sk-save">
      <p>{line}</p>
      {children}
    </div>
  );
}

export function useSkillsSection({
  initial,
  bots,
  toNav,
  announce,
  shown,
  onClose,
}: {
  bots: readonly Bot[];
  toNav: ReactNode;
  announce: (text: string) => void;
  shown: boolean;
  initial?: SettingLink | null;
  /** Leaves Settings, for a bot's own. */
  onClose: () => void;
}): SectionView {
  const bridge = useBridge();
  const openSettings = useContext(OpenSettings);
  const { connection, tasksByBot } = useClawtrateState();
  const { gatewayId: engineId, hello, canManage } = connection;
  const [library, setLibrary] = useState<(SkillLibrary & { of: string | null }) | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [at, setAt] = useState<At>({ page: "list" });
  const [query, setQuery] = useState("");
  /** The rows as the list has them since it opened. */
  const [order, setOrder] = useState<readonly string[] | null>(null);
  /** The texts read, by the page of each skill. */
  const [texts, setTexts] = useState<Readonly<Record<string, Read>>>({});
  const [compared, setCompared] = useState<Compared | null>(null);
  const [uncompared, setUncompared] = useState<{ of: string; text: string } | null>(null);
  /** The bots asked about, one after another: each has its own skill of the name turned on for it. */
  const [asked, setAsked] = useState<readonly Asked[]>([]);
  /** The skill as the person saw it when the question opened. */
  const [deleting, setDeleting] = useState<{ place: string; read: Read } | null>(null);
  const [textUnread, setTextUnread] = useState<{ of: string; text: string } | null>(null);
  /** The presses still on their way, one after another. */
  const [busy, setBusy] = useState<readonly string[]>([]);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [said, setSaid] = useState<Told | null>(null);
  const [draft, changeDraft, , nextDraft] = usePageDraft(NEW_SKILL, connection, "");
  const key = at.page === "skill" ? at.row.key : null;
  const [kept, changeEdit, isUnkept, nextEdit] = usePageDraft(EDIT_DRAFT, connection, editOf(at));
  // Another engine's skills: nothing of the one before stays.
  const [engine, setEngine] = useState(engineId);
  if (engine !== engineId) {
    setEngine(engineId);
    setLibrary(null);
    setAt({ page: "list" });
    setQuery("");
    setOrder(null);
    setTexts({});
    setAsked([]);
    setDeleting(null);
  }
  const placeOf = useCallback((page: string) => `${engineId ?? ""} ${page}`, [engineId]);
  const place = placeOf(pageKey(at));
  /** The page on the screen as an answer comes, which may not be the one its press was on. */
  const here = useRef(place);
  /** The engine in use as an answer comes. */
  const inUse = useRef(engineId);
  useEffect(() => {
    here.current = place;
    inUse.current = engineId;
  }, [place, engineId]);
  const error = refused?.of === place ? refused : null;

  // ---------- Reading ----------
  const latest = useRef<Promise<SkillLibrary | null>>(undefined);
  /** The skills as they are now; asked for again meanwhile, the newer answer is everyone's. */
  const load = useCallback((): Promise<SkillLibrary | null> => {
    // For a press on the engine before: this one's own read stays the newest.
    if (inUse.current !== engineId) return Promise.resolve(null);
    const mine: Promise<SkillLibrary | null> = bridge.invoke({ type: "listSharedSkills" }).then(
      (answer) => {
        if (mine !== latest.current) return latest.current ?? null;
        setLibrary({ ...answer, of: engineId });
        setUnread(null);
        return answer;
      },
      (failure: unknown) => {
        if (mine !== latest.current) return latest.current ?? null;
        setUnread(message(failure));
        return null;
      },
    );
    latest.current = mine;
    return mine;
  }, [bridge, engineId]);
  // Nothing says when a skill changes elsewhere: read as the page opens, as the window comes back,
  // and as a bot's run starts or ends, which is when its folder follows.
  const running = useMemo(
    () =>
      Object.values(tasksByBot)
        .flat()
        .filter((task) => task.status === "running")
        .map((task) => task.key)
        .sort()
        .join(),
    [tasksByBot],
  );
  useEffect(() => {
    if (!shown) return;
    let again: ReturnType<typeof setTimeout> | undefined;
    let open = true;
    const look = () =>
      void load().then((answer) => {
        // The engine's first look after a start stops at its limits, and the next one goes on.
        const unsure =
          answer?.own.some((skill) => skill.hash === null) ||
          answer?.shared.some((skill) =>
            skill.bots.some((each) => each.on && each.changed === null),
          );
        if (open && unsure) again ??= setTimeout(() => void load(), AGAIN_MS);
      });
    look();
    window.addEventListener("focus", look);
    return () => {
      open = false;
      clearTimeout(again);
      window.removeEventListener("focus", look);
    };
  }, [shown, load, hello, running]);

  const listed = library?.of === engineId ? library : null;
  const ownSkills = listed?.own ?? [];
  /** A deleted skill can't come back while another shared one has its name. */
  const nameTaken = (skill: DeletedSkill) => listed?.shared.some((each) => sameName(each, skill));
  /** What was just said, without its Undo once that can't be done any more. */
  const asItIs = (was: Told): Told => {
    if (!was.while) return was;
    if ("deletedId" in was.while) {
      const { deletedId } = was.while;
      const skill = listed?.deleted.find((each) => each.id === deletedId);
      if (skill?.canRestore === false) return { ...was, undo: undefined };
      if (skill && !nameTaken(skill)) return was;
      const text = skill ? `${was.text} ${W.nameTaken(skill.name)}` : was.text;
      return { ...was, text, undo: undefined };
    }
    const { botId, skillId, versionId } = was.while;
    const holds =
      bots.some((bot) => bot.id === botId) &&
      (skillId === undefined ||
        listed?.shared.some((skill) => skill.id === skillId && skill.versionId === versionId));
    return holds ? was : { ...was, undo: undefined };
  };
  const told = said?.of === place ? asItIs(said) : null;
  const rows = useMemo(() => (listed ? skillRows(listed, bots) : null), [listed, bots]);
  // A link in a reply opens one shared skill once, after the library arrives.
  const requested = useRef(initial);
  const [linked, setLinked] = useState<string | null>(null);
  useEffect(() => {
    const link = requested.current;
    if (!link) return;
    if (!shown || engineId !== link.engine || link.part !== "shared-skill") {
      requested.current = null;
      return;
    }
    if (!rows) return;
    const bot = bots.find((each) => each.id === link.botId);
    const found = rows.shared.find((each) => each.skill.name === link.skill);
    if (!bot || !found) {
      requested.current = null;
      return;
    }
    if (at.page === "list") {
      setLinked(found.key);
      setAt({ page: "skill", row: found });
      return;
    }
    requested.current = null;
    if (at.page === "skill" && at.row.key === found.key)
      focusOn(`[data-testid="skill-bot-${CSS.escape(bot.id)}"]`);
  }, [shown, rows, engineId, at, bots]);
  const all: SkillRow[] = rows ? [...rows.shared, ...rows.own] : [];
  const single = bots.length === 1 && bots[0]!.worksOn === undefined ? bots[0]! : null;
  // Once shown, a row keeps its place until the list is opened again.
  const listing = order ?? [];
  const inList = inOrder(
    single ? all.sort((a, b) => a.skill.name.localeCompare(b.skill.name)) : all,
    listing,
  );
  if (!shown && order !== null) setOrder(null);
  if (shown && rows && at.page === "list") {
    const keys = (single ? inList : joinedRows(inList, listing)).map((each) => each.key);
    const more = keys.filter((each) => !listing.includes(each));
    if (order === null || more.length > 0) setOrder([...listing, ...more]);
  }
  // The open skill as it is now. One that isn't there any more stays only while a change is typed.
  const now = all.find((each) => each.key === key);
  const row = at.page === "skill" ? (now ?? at.row) : null;
  // The bot whose own is read beside it: one that changed the skill, or has another of that name.
  const beside = at.page === "skill" ? bots.find((bot) => bot.id === at.diff) : undefined;
  const standing =
    now?.kind === "shared" && beside
      ? now.skill.bots.find((each) => each.on && each.botId === beside.id)
      : undefined;
  const hasOwn =
    beside !== undefined &&
    now !== undefined &&
    ownSkills.some((each) => each.botId === beside.id && sameName(each, now.skill));
  const changedIt = standing !== undefined && !hasOwn;
  const differs = hasOwn || (standing !== undefined && standing.changed !== false);
  useEffect(() => {
    // Settled elsewhere meanwhile: the skill's page says how it is now.
    if (at.page === "skill" && at.diff !== undefined && now && !differs && busy.length === 0)
      setAt({ page: "skill", row: now });
  }, [at, now, differs, busy]);
  useEffect(() => {
    if (at.page !== "skill" || !rows || now || busy.length > 0) return;
    const { row: was } = at;
    // A bot's own that was shared since goes on as the shared one, with what is typed over it.
    const as =
      was.kind === "own" &&
      rows.shared.find(
        ({ skill }) => sameName(skill, was.skill) && onIds(skill).includes(was.skill.botId),
      );
    if (as) {
      const next: At = { ...at, row: as };
      movePageDraft(EDIT_DRAFT, connection, editOf(at), editOf(next));
      setAt(next);
    } else if (!EDIT_DRAFT.typed(kept)) {
      setAt({ page: "list" });
      setSaid({ of: placeOf("list"), at: "list", text: W.gone(was.skill.name) });
    }
  }, [at, rows, now, busy, kept, connection, placeOf]);

  const lastRead = useRef(new Map<string, number>());
  /** The skill's text as it is now, for its page; of two reads the later one asked for counts. */
  const readText = useCallback(
    async (of: SkillRow): Promise<Read> => {
      const its = placeOf(of.key);
      const turn = (lastRead.current.get(its) ?? 0) + 1;
      lastRead.current.set(its, turn);
      const isLast = () => lastRead.current.get(its) === turn;
      try {
        let read: Read;
        if (of.kind === "shared") {
          const { skill } = of;
          const answer = await bridge.invoke({ type: "readSharedSkill", skillId: skill.id });
          read = { revision: answer.versionId, ...pick(answer) };
        } else {
          const { botId, name } = of.skill;
          const answer = await bridge.invoke({ type: "readBotSkill", botId, name });
          read = { revision: answer.hash, made: answer.made, ...pick(answer) };
        }
        if (isLast()) {
          setTexts((was) => ({ ...was, [its]: read }));
          setTextUnread((was) => (was?.of === its ? null : was));
        }
        return read;
      } catch (failure) {
        if (isLast()) setTextUnread({ of: its, text: message(failure) });
        throw failure;
      }
    },
    [bridge, placeOf],
  );
  /** For the page alone, which says why when it can't. */
  const showText = useCallback((of: SkillRow) => void readText(of).catch(() => {}), [readText]);
  useEffect(() => {
    if (shown && now) showText(now);
  }, [shown, now, showText]);
  const read = texts[place] ?? null;
  // A change over a bot's own skill is kept by the bot and the name. Another skill made there since
  // may have that name: the change is shown once the page has read which it is, and says so.
  const which = now?.kind === "own" ? kept?.base.made : undefined;
  const typed = which !== undefined && read === null ? null : kept;
  const comparing = beside && differs ? `${place} ${beside.id}` : null;
  const besideId = comparing === null ? undefined : beside!.id;
  const leftName = now?.kind === "own" ? W.whose(botsNamed(bots, [now.skill.botId])) : W.theShared;
  const rightName = beside ? W.whose(beside.name) : "";
  useEffect(() => {
    if (!deleting || deleting.place !== place || !read) return;
    if (deleting.read.revision !== read.revision || deleting.read.made !== read.made)
      setDeleting(null);
  }, [deleting, place, read]);
  const [lookAgain, setLookAgain] = useState(0);
  /** The engine gives a skill's files to a device that may open a bot's files, and to no other. */
  const opensFiles = canOperate(connection);
  useEffect(() => {
    if (!opensFiles || !shown || !now || comparing === null || besideId === undefined) return;
    let open = true;
    const filesOf = (of: SkillPlace) => bridge.invoke({ type: "readSkillFiles", of });
    const { skill } = now;
    const [base, its]: [SkillPlace, SkillPlace] =
      now.kind === "shared"
        ? [
            { skillId: now.skill.id, versionId: now.skill.versionId },
            changedIt
              ? { skillId: now.skill.id, botId: besideId }
              : { botId: besideId, name: skill.name },
          ]
        : [
            { botId: now.skill.botId, name: skill.name },
            { botId: besideId, name: skill.name },
          ];
    Promise.all([filesOf(base), filesOf(its)]).then(
      ([left, right]) => {
        if (!open) return;
        const versionId = now.kind === "shared" ? now.skill.versionId : "";
        const sides = { left: leftName, right: rightName };
        const diff = skillDiff(left, right, sides);
        setCompared({ of: comparing, row: now, versionId, hash: right.hash, sides, diff });
        setUncompared(null);
      },
      (failure: unknown) => {
        if (!open) return;
        setCompared(null);
        setUncompared({ of: comparing, text: message(failure) });
      },
    );
    return () => {
      open = false;
    };
  }, [
    opensFiles,
    shown,
    now,
    comparing,
    besideId,
    changedIt,
    bridge,
    lookAgain,
    leftName,
    rightName,
  ]);
  const { edit, since: later, another, settled } = overRead(typed, read);
  const saving = busy.includes(`${place} save`);
  const undoing = busy.includes(`${place} undo`);
  const since = saving ? null : later;
  useEffect(() => {
    // Saved after all, by a press whose answer never came.
    if (saving || undoing || !settled) return;
    changeEdit(() => null);
    setRefused((was) => (was?.of === place ? null : was));
    setSaid({ of: place, at: "text", text: W.saved("", 0) });
    announce(W.saved("", 0));
  }, [saving, undoing, settled, changeEdit, place, announce]);

  // ---------- Moving between pages ----------
  /** What this page says of the last press goes with the next one, or with the page. */
  const hush = () => {
    setRefused((was) => (was?.of === place ? null : was));
    setSaid((was) => (was?.of === place ? null : was));
  };
  const go = (next: At, focus = "#b-section-title") => {
    flushSync(() => {
      setAt(next);
      setOrder(null);
      hush();
    });
    focusOn(focus);
  };
  const back = () =>
    go(
      { page: "list" },
      at.page === "new" ? '[data-new-skill=""]' : `[data-page="${CSS.escape(key ?? "")}"]`,
    );
  /** The row of `rowKey` in what was just read. */
  const rowIn = (answer: SkillLibrary | null, rowKey: string): SkillRow | undefined => {
    if (!answer) return undefined;
    const { shared, own } = skillRows(answer, bots);
    return [...shared, ...own].find((each) => each.key === rowKey);
  };
  /**
   * The page `was` goes on as another skill's: a bot's own that is shared now, or a new one. Any
   * other page the person is on by then stays.
   */
  const became = (was: string, answer: SkillLibrary | null, rowKey: string) => {
    const next = rowIn(answer, rowKey);
    if (next)
      setAsked((asks) =>
        asks.map((ask) =>
          ask.of === placeOf(was) ? { of: placeOf(rowKey), key: rowKey, bot: ask.bot } : ask,
        ),
      );
    setAt((open) => {
      if (![was, rowKey].includes(pageKey(open))) return open;
      if (!next) return was === "new" ? { page: "list" } : open;
      return { ...(open.page === "skill" && open), page: "skill", row: next };
    });
  };

  // ---------- What a press does ----------
  const stamp = () => screenStamp(bridge, shownStamp(connection));
  const line = useRef(Promise.resolve());
  const waiting = useRef(new Set<string>());
  /** The shared skill a bot's own became, for the presses made on it before the page followed. */
  const sharedAs = useRef(new Map<string, string>());
  /**
   * Presses go one after another, each waiting visibly; `what` once at a time. A refusal is said
   * where it was pressed, with the bot it is over.
   */
  const press = (what: string, where: Told["at"], work: () => Promise<void>, over?: Bot) => {
    if (waiting.current.has(what)) return;
    waiting.current.add(what);
    setBusy([...waiting.current]);
    if (waiting.current.size === 1) hush();
    line.current = line.current.then(async () => {
      try {
        await work();
      } catch (failure) {
        const own = refusedOwnSkill(failure) ? over : undefined;
        // A bot's own that was shared since its press is said on the page it is now.
        const skillId = key === null ? undefined : sharedAs.current.get(key);
        const of = skillId === undefined ? place : placeOf(sharedKey(skillId));
        if (own && connection.libraryOwn && here.current === of) {
          const its = skillId === undefined ? key! : sharedKey(skillId);
          setAsked((was) => [...was, { of, key: its, bot: own }]);
          return;
        }
        setRefused({ of, at: where, text: message(failure), own });
        announce(
          skillRemovalUpdate(message(failure), connection.computer)?.line ?? message(failure),
        );
      } finally {
        waiting.current.delete(what);
        if (waiting.current.size === 0) sharedAs.current.clear();
        setBusy([...waiting.current]);
      }
    });
  };
  /** A bot's switch, the same one once the skill is shared. */
  const switchOf = ({ skill }: SkillRow, botId: string) =>
    placeOf(`${skill.name.toLowerCase()} ${botId}`);
  const tell = (next: Told) => {
    setSaid(next);
    announce(next.text);
  };
  const undo = () => {
    if (!told?.undo) return;
    const { undo: put, at: where } = told;
    press(`${place} undo`, where, async () => {
      const result = await put();
      if (result === null) return; // The page shows a conflict instead.
      const now = result ?? place;
      announce(W.undone);
      if (here.current === now) focusOn("#b-section-title");
    });
  };

  const turnOn = (of: SkillRow, bot: Bot) => {
    const work = async () => {
      let skillId = of.kind === "shared" ? of.skill.id : sharedAs.current.get(of.key);
      if (of.kind === "shared" || skillId !== undefined) {
        const to = { skillId: skillId!, botId: bot.id, on: true, stamp: await stamp() };
        await bridge.invoke({ type: "switchSharedSkill", ...to });
      } else {
        const from = { botId: of.skill.botId };
        const to = { name: of.skill.name, from, botIds: [bot.id], stamp: await stamp() };
        ({ skillId } = await bridge.invoke({ type: "shareSkill", ...to }));
        sharedAs.current.set(of.key, skillId);
      }
      became(of.key, await load(), sharedKey(skillId!));
      announce(W.turnedOn(bot.name));
    };
    press(switchOf(of, bot.id), "bots", work, bot);
  };
  /** What a bot would use in place of its own: "the shared one", "Wren's". */
  const otherOf = (of: SkillRow) =>
    of.kind === "shared" ? W.theShared : W.others(botsNamed(bots, [of.skill.botId]));
  /** Where What's different is still open on that bot, back to the skill's page. */
  const leaveDiff = (botId: string, focus: string) => {
    let left = false;
    flushSync(() =>
      setAt((open) => {
        left = open.page === "skill" && open.diff === botId;
        return left ? { ...open, diff: undefined } : open;
      }),
    );
    if (left) focusOn(focus);
  };
  const rowFor = (rowKey: string) => `[data-page="${CSS.escape(rowKey)}"]`;
  const switchFor = (bot: Bot) => `[data-testid="skill-bot-${CSS.escape(bot.id)}"]`;
  /** The question about that bot goes, and the keyboard is back on its switch. */
  const answered = (bot: Bot) => {
    const ask = asked.find((each) => each.bot.id === bot.id);
    flushSync(() => setAsked((was) => was.filter((each) => each.bot.id !== bot.id)));
    if (ask) focusOn(at.page === "list" ? rowFor(ask.key) : switchFor(bot));
  };
  /** The bot uses this skill from its next run while idle, and its own goes to its archive. */
  const takeOther = (of: SkillRow, bot: Bot, where: "ask" | "diff") =>
    press(switchOf(of, bot.id), where, async () => {
      const archive = { archiveOwn: true as const, stamp: await stamp() };
      const known = of.kind === "shared" ? of.skill.id : sharedAs.current.get(of.key);
      let skillId: string;
      let its: While = { botId: bot.id };
      if (known !== undefined) {
        skillId = known;
        const to = { skillId, botId: bot.id, on: true, ...archive };
        await bridge.invoke({ type: "switchSharedSkill", ...to });
      } else {
        const from = { botId: (of.skill as OwnSkill).botId };
        const to = { name: of.skill.name, from, botIds: [bot.id], ...archive };
        const made = await bridge.invoke({ type: "shareSkill", ...to });
        ({ skillId } = made);
        its = { ...from, ...made };
        sharedAs.current.set(of.key, skillId);
      }
      const answer = await load();
      flushSync(() => became(of.key, answer, sharedKey(skillId)));
      if (where === "ask") answered(bot);
      leaveDiff(bot.id, switchFor(bot));
      tell({
        ...(at.page === "list"
          ? { of: place, at: "list" as const }
          : { of: placeOf(sharedKey(skillId)), at: "bots" as const }),
        text: W.uses(bot.name, otherOf(of)),
        while: its,
        undo: async () => {
          const what = known === undefined ? ("share" as const) : { botId: bot.id };
          await bridge.invoke({ type: "undoSharedSkill", skillId, what, stamp: await stamp() });
          const left = await load();
          if (known !== undefined) return;
          // It is that bot's own again, and so is the page.
          sharedAs.current.delete(of.key);
          flushSync(() => became(sharedKey(skillId), left, of.key));
          return placeOf(of.key);
        },
      });
    });
  const keepOwn = (of: SkillRow, bot: Bot, where: "ask" | "diff") => {
    const kept = () => {
      answered(bot);
      leaveDiff(bot.id, switchFor(bot));
      announce(W.kept(bot.name, of.skill.name));
    };
    if (of.kind === "own" || !onIds(of.skill).includes(bot.id)) return kept();
    // The skill came back on for it, and it is to go on with its own.
    press(switchOf(of, bot.id), where, async () => {
      const to = { skillId: of.skill.id, botId: bot.id, on: false, stamp: await stamp() };
      await bridge.invoke({ type: "switchSharedSkill", ...to });
      await load();
      kept();
    });
  };
  /** The same skill on several bots is one that they share. */
  const join = ({ skill, twins, key: rowKey }: SkillRow & { kind: "own" }) =>
    press(`${place} join ${rowKey}`, "list", async () => {
      const botIds = twins.map((each) => each.botId);
      const to = { name: skill.name, from: { botId: skill.botId }, botIds, stamp: await stamp() };
      const made = await bridge.invoke({ type: "shareSkill", ...to });
      const { skillId } = made;
      // A switch pressed meanwhile on the page of what was the bot's own turns this one on.
      sharedAs.current.set(rowKey, skillId);
      const answer = await load();
      flushSync(() => became(rowKey, answer, sharedKey(skillId)));
      if (here.current === place) focusOn(rowFor(sharedKey(skillId)));
      tell({
        of: place,
        at: "list",
        text: W.joined(skill.name, botsNamed(bots, [skill.botId, ...botIds])),
        while: { botId: skill.botId, ...made },
        undo: async () => {
          const what = "share" as const;
          await bridge.invoke({ type: "undoSharedSkill", skillId, what, stamp: await stamp() });
          sharedAs.current.delete(rowKey);
          await load();
        },
      });
    });
  /** Closed without an answer: nothing is written, and a skill that is on stays on. */
  const leaveAsk = (of: SkillRow, bot: Bot) => {
    if (of.kind === "shared" && onIds(of.skill).includes(bot.id)) answered(bot);
    else keepOwn(of, bot, "ask");
  };
  /**
   * A bot a skill came back on for that has its own of the name by now goes on with its own, until
   * a person says which.
   */
  const askOver = ({ id, name, wasOn }: DeletedSkill, answer: SkillLibrary | null) => {
    if (!answer || !connection.libraryOwn) return;
    const theirs = answer.own.filter((each) => sameName(each, { name }));
    const asks = bots.filter(
      (bot) => wasOn.includes(bot.id) && theirs.some((each) => each.botId === bot.id),
    );
    const of = placeOf("list");
    setAsked((was) => [...was, ...asks.map((bot) => ({ of, key: sharedKey(id), bot }))]);
  };
  const remove = (of: SkillRow, seen: Read) =>
    press(`${place} delete`, "ask", async () => {
      let undoIt: () => Promise<void>;
      let gone: DeletedSkill | undefined;
      let line = W.deletedNow(of.skill.name);
      const refused = async (failure: unknown): Promise<never> => {
        await load();
        await readText(of).catch(() => null);
        throw failure;
      };
      if (of.kind === "shared") {
        const { id: skillId, name } = of.skill;
        gone = { id: skillId, name, wasOn: onIds(of.skill) };
        await bridge
          .invoke({
            type: "deleteSharedSkill",
            skillId,
            versionId: seen.revision,
            stamp: await stamp(),
          })
          .catch(refused);
        undoIt = async () =>
          bridge.invoke({ type: "restoreSharedSkill", skillId, stamp: await stamp() });
      } else {
        const { botId, name } = of.skill;
        const to = { botId, name, stamp: await stamp() };
        const { archived, keptOther } = await bridge
          .invoke({
            type: "removeBotSkill",
            ...to,
            hash: seen.revision,
            ...(seen.made !== undefined && { made: seen.made }),
          })
          .catch(refused);
        if (keptOther) line = W.keptOther(name);
        undoIt = async () =>
          bridge.invoke({ type: "restoreBotSkill", botId, archived, stamp: await stamp() });
      }
      await load();
      const list = placeOf("list");
      const open = here.current === place;
      flushSync(() => {
        setDeleting(null);
        if (!open) return;
        setAt({ page: "list" });
        setOrder(null);
      });
      if (open) focusOn("#b-section-title");
      tell({
        of: list,
        at: "list",
        text: line,
        while: of.kind === "own" ? { botId: of.skill.botId } : { deletedId: of.skill.id },
        undo: async () => {
          await undoIt();
          const answer = await load();
          if (gone) askOver(gone, answer);
        },
      });
    });
  const bringBack = (skill: DeletedSkill) =>
    press(`${place} back ${skill.id}`, "list", async () => {
      const { id: skillId, name, wasOn } = skill;
      await bridge.invoke({ type: "restoreSharedSkill", skillId, stamp: await stamp() });
      const answer = await load();
      if (here.current === place) focusOn(rowFor(sharedKey(skillId)));
      tell({ of: place, at: "list", text: W.isBack(name, botsNamed(bots, wasOn)) });
      askOver(skill, answer);
    });
  /** A bot that changed the skill for itself follows the shared one again. */
  const followAgain = ({ skill }: SkillRow & { kind: "shared" }, bot: Bot) =>
    press(`${place} settle`, "diff", async () => {
      const to = { skillId: skill.id, botId: bot.id };
      const on = { on: true, archiveOwn: true as const, stamp: await stamp() };
      await bridge.invoke({ type: "switchSharedSkill", ...to, ...on });
      await load();
      leaveDiff(bot.id, "#b-section-title");
      tell({
        of: place,
        at: "top",
        text: W.followsAgain(bot.name),
        while: { botId: bot.id },
        undo: async () => {
          const what = { botId: bot.id };
          const back = { skillId: skill.id, what, stamp: await stamp() };
          await bridge.invoke({ type: "undoSharedSkill", ...back });
          await load();
        },
      });
    });
  /** What a bot changed for itself is the shared skill, as it was read beside it. */
  const shareChange = ({ skill }: SkillRow & { kind: "shared" }, bot: Bot, seen: Compared) =>
    press(`${place} settle`, "diff", async () => {
      const to = { skillId: skill.id, versionId: seen.versionId, botId: bot.id };
      const as = { hash: seen.hash!, stamp: await stamp() };
      const { versionId } = await bridge
        .invoke({ type: "shareBotsChange", ...to, ...as })
        .catch((failure: unknown) => {
          // It changed since it was read: the page shows how it is now.
          void load();
          throw failure;
        });
      await load();
      const ids = followerIds(skill, ownSkills);
      leaveDiff(bot.id, "#b-section-title");
      tell({
        of: place,
        at: "top",
        text: W.usesNow(botsNamed(bots, ids), ids.length, bot.name),
        while: { botId: bot.id, skillId: skill.id, versionId },
        undo: async () => {
          const back = { skillId: skill.id, what: { versionId }, stamp: await stamp() };
          await bridge.invoke({ type: "undoSharedSkill", ...back });
          await load();
        },
      });
    });
  const turnOff = (of: SkillRow & { kind: "shared" }, bot: Bot) =>
    press(switchOf(of, bot.id), "bots", async () => {
      const { skill } = of;
      const changed = changedIds(skill).includes(bot.id);
      await bridge.invoke({
        type: "switchSharedSkill",
        skillId: skill.id,
        botId: bot.id,
        on: false,
        stamp: await stamp(),
      });
      await load();
      if (changed) tell({ of: place, at: "bots", text: W.offChanged(skill.name, bot.name) });
      else announce(W.turnedOff(bot.name));
    });

  /** A refresh is for the page. Only the write names the version we can undo or build on. */
  const write = async (
    of: SkillRow,
    over: Read,
    typed: Typed,
  ): Promise<{ saved: Read } | { there: Read }> => {
    const to = { ...pick(typed), stamp: await stamp() };
    // Older engines can identify the folder on read but don't check it on write.
    if (of.kind === "own" && over.made !== undefined) {
      const there = await readText(of);
      if (there.made !== over.made) return { there };
    }
    let revision: string | undefined;
    try {
      if (of.kind === "shared") {
        const saved = await bridge.invoke({
          type: "saveSharedSkill",
          skillId: of.skill.id,
          versionId: over.revision,
          ...to,
        });
        revision = saved?.versionId;
      } else {
        const { botId, name } = of.skill;
        const saved = await bridge.invoke({
          type: "saveBotSkill",
          botId,
          name,
          hash: over.revision,
          ...(over.made !== undefined && { made: over.made }),
          ...to,
        });
        if (saved) revision = saved.hash;
      }
    } catch (failure) {
      if (inUse.current !== engineId) throw failure;
      // It changed since, or it was saved and the answer was lost.
      const there = await readText(of).catch(() => null);
      if (!there || (there.revision === over.revision && there.made === over.made)) throw failure;
      void load();
      return { there };
    }
    if (revision) {
      // Refresh the page even if the list can't be read. A failed refresh leaves the receipt intact.
      await readText(of).catch(() => null);
      void load();
      return { saved: { revision, made: over.made, ...pick(typed) } };
    }
    // Older engines may not give a version. Don't offer Undo over somebody else's words.
    const there = await readText(of);
    void load();
    return { there };
  };
  /** Saves what is typed over `over`, the text the person has seen. */
  const save = (of: SkillRow, sent: Edit, over: Read) =>
    press(`${place} save`, "text", async () => {
      const result = await write(of, over, sent);
      const ids = of.kind === "shared" ? followerIds(of.skill, ownSkills) : [of.skill.botId];
      const text = W.saved(botsNamed(bots, ids), ids.length, of.kind);
      if ("there" in result) {
        // A match can settle the draft, but it can't tell us whose write it was.
        const { there } = result;
        let settled = false;
        changeEdit((was) => {
          if (!was) return null;
          if (there.made === over.made && sameWords(there, was)) {
            settled = true;
            return null;
          }
          return was.stage === "afterSave" ? { ...was, stage: "compare" } : was;
        });
        if (settled) tell({ of: place, at: "text", text });
        return;
      }
      const { saved } = result;
      // What was typed since then stays, over what was just saved.
      let open = false;
      flushSync(() =>
        changeEdit((was) => {
          open = was !== null && (was.text !== sent.text || was.description !== sent.description);
          return open ? { ...was!, base: saved, stage: "afterSave" } : null;
        }),
      );
      if (!open && here.current === place) focusOn('[data-edit-skill=""]');
      tell({
        of: place,
        at: "text",
        text,
        undo: async () => {
          // Leave the restoration in the editor unless there are still unsaved words there.
          const restore = (there?: Read) =>
            changeEdit((was) => ({
              base: saved,
              ...pick(was && (!there || !sameWords(was, there)) ? was : over),
              stage: "refusedUndo",
            }));
          try {
            const answer = await write(of, saved, over);
            if ("saved" in answer) return;
            restore(answer.there);
            return null;
          } catch (failure) {
            restore();
            throw failure;
          }
        },
      });
    });

  // ---------- The pages ----------
  const toldAt = (where: Told["at"]) =>
    told?.at === where && <ToldLine told={told} busy={busy.length > 0} onUndo={undo} />;
  const update = skillRemovalUpdate(
    error?.text,
    connection.computer,
    openSettings
      ? () => {
          setDeleting(null);
          openSettings("updates");
        }
      : undefined,
  );
  const errorAt = (where: Told["at"]) =>
    error?.at === where &&
    (update ? (
      <span className="b-field-error" role="alert">
        {" "}
        {update.line} {update.button}
      </span>
    ) : (
      <p className="b-field-error" role="alert">
        {error.text}
        {error.own && (
          <>
            {" "}
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                onClose();
                requestBotSettings(error.own!.id, "skills");
              }}
            >
              {W.openSkills(error.own.name)}
            </button>
          </>
        )}
      </p>
    ));
  const frame = (body: ReactNode) => (
    <div className="sk-page" data-testid="skills-page">
      <SettingsPage>{body}</SettingsPage>
    </div>
  );
  const waits = busy.length > 0 || undefined;
  /** Which of two skills of one name the bot is to use. */
  const askDialog = (row: SkillRow, bot: Bot) => (
    <Dialog
      key={bot.id}
      kind="confirm"
      labelledBy="skill-ask-title"
      describedBy="skill-ask-text"
      onClose={() => !waits && leaveAsk(row, bot)}
      testId="skill-ask"
    >
      <div className="b-confirm">
        <h2 id="skill-ask-title">{W.which(row.skill.name, bot.name)}</h2>
        <p id="skill-ask-text">
          {W.whichText(bot.name, otherOf(row))}{" "}
          <button
            type="button"
            className="link-button"
            aria-disabled={waits}
            onClick={() => {
              if (waits) return;
              setAsked((was) => was.filter((each) => each.bot.id !== bot.id));
              go({ page: "skill", row, diff: bot.id });
            }}
          >
            {W.see}
          </button>
        </p>
        {errorAt("ask")}
        <div className="b-actions">
          <button
            type="button"
            className="button"
            data-b-focus=""
            aria-disabled={waits}
            onClick={() => !waits && keepOwn(row, bot, "ask")}
          >
            {W.keep(bot.name)}
          </button>
          <button
            type="button"
            className="button"
            data-variant="primary"
            aria-disabled={waits}
            onClick={() => !waits && takeOther(row, bot, "ask")}
          >
            {W.takeOf(otherOf(row))}
          </button>
        </div>
      </div>
    </Dialog>
  );
  const upButton = (to: string, onClick: () => void) => <BackTo name={to} onClick={onClick} />;
  const upTo: Omit<SectionView, "title" | "body"> = {
    back: upButton(SKILLS_TITLE, back),
    foot: null,
  };

  if (at.page === "new") {
    const name = draft.skill.trim();
    const nameError = skillNameError(name, listed?.shared ?? []);
    const ready = !nameError && name !== "" && draft.description.trim() !== "";
    const add = () =>
      press(`${place} add`, "text", async () => {
        const words = { description: draft.description.trim(), text: draft.text };
        let added: string;
        if (single) {
          const to = { botId: single.id, name, ...words, stamp: await stamp() };
          await bridge.invoke({ type: "addBotSkill", ...to });
          added = ownKey(single.id, name);
        } else {
          const to = { name, from: words, botIds: [], stamp: await stamp() };
          added = sharedKey((await bridge.invoke({ type: "shareSkill", ...to })).skillId);
        }
        changeDraft((was) => (was === draft ? NEW_SKILL.blank : was));
        const answer = await load();
        flushSync(() => became("new", answer, added));
        if (here.current === placeOf(added)) focusOn('[role="switch"]:not(:disabled)');
        announce(W.added(name));
      });
    return {
      ...upTo,
      title: W.fresh,
      body: frame(
        <div className="sk-edit" data-keeps-words="" data-testid="skill-new">
          <label className="b-field">
            <span>{W.name}</span>
            <input
              className="input"
              type="text"
              value={draft.skill}
              maxLength={SKILL_NAME_MAX}
              placeholder={W.nameHint}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              data-new-name=""
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? "skill-name-error" : undefined}
              onChange={(event) => {
                const { value } = event.target;
                changeDraft((was) => ({ ...was, skill: value }));
              }}
            />
          </label>
          {nameError && (
            <p className="b-field-error" id="skill-name-error" role="alert">
              {nameError}
            </p>
          )}
          <TextFields
            typed={draft}
            onType={(next) => changeDraft((was) => ({ ...was, ...next }))}
          />
          <SaveRow line={single ? W.followsNext(single.name) : W.nextBots}>
            <NextDraft
              announce={announce}
              field={skillText}
              show={nextDraft}
              busy={busy.length > 0}
            />
            <button
              type="button"
              className="button"
              data-variant="primary"
              disabled={!ready || !canManage}
              aria-disabled={busy.includes(`${place} add`) || undefined}
              onClick={add}
            >
              {W.add}
            </button>
          </SaveRow>
          {errorAt("text")}
        </div>,
      ),
    };
  }

  if (row && beside) {
    const seen = opensFiles && compared?.of === comparing ? compared : null;
    /** The skill that bot changed, or null where it has another of the name. */
    const its = changedIt && row.kind === "shared" ? row : null;
    /** Listed anew since it was read: what is on the screen may not be what would be taken. */
    const again = seen !== null && seen.row !== now;
    const off = again || waits === true;
    const button = (label: string, onClick: () => void, primary = false, no = off) => (
      <button
        type="button"
        className="button"
        data-variant={primary ? "primary" : undefined}
        aria-disabled={no || undefined}
        onClick={() => !no && onClick()}
      >
        {label}
      </button>
    );
    let foot: ReactNode = null;
    if (seen && canManage) {
      const script = seen.diff.runs === "script";
      const followers = its ? followerIds(its.skill, ownSkills) : [];
      const keepers = its ? changedIds(its.skill).filter((id) => id !== beside.id) : [];
      const alone = its !== null && onIds(its.skill).length === 1;
      foot = (
        <div className="sk-foot" data-testid="skill-diff-foot">
          {errorAt("diff")}
          <p>
            {again
              ? W.comparing
              : !its
                ? W.clashFoot(beside.name, otherOf(row))
                : [
                    ...(followers.length > 0
                      ? [
                          W.everyFoot(
                            botsNamed(bots, followers),
                            followers.length,
                            beside.name,
                            script,
                          ),
                        ]
                      : alone
                        ? [W.noOther]
                        : []),
                    ...(keepers.length > 0
                      ? [W.keepOwn(botsNamed(bots, keepers), keepers.length)]
                      : []),
                  ].join(" ")}
          </p>
          <div className="b-actions">
            {its ? (
              <>
                {button(W.takeOf(W.theShared), () => followAgain(its, beside))}
                {seen.hash !== null &&
                  // More than text to read changed: neither answer is the likely one.
                  button(W.useEvery, () => shareChange(its, beside, seen), seen.diff.runs === null)}
              </>
            ) : (
              <>
                {button(
                  W.keep(beside.name),
                  () => keepOwn(row, beside, "diff"),
                  false,
                  waits === true,
                )}
                {button(W.takeOf(otherOf(row)), () => takeOther(row, beside, "diff"), true)}
              </>
            )}
          </div>
        </div>
      );
    }
    return {
      ...upTo,
      title: W.different,
      back: upButton(row.skill.name, () =>
        go(
          { page: "skill", row },
          its ? `[data-diff="${CSS.escape(beside.id)}"]` : switchFor(beside),
        ),
      ),
      foot,
      body: frame(
        !opensFiles ? (
          <p>{W.cantOpen}</p>
        ) : (
          <>
            {seen && <SkillDiffView diff={seen.diff} sides={seen.sides} />}
            {!seen && uncompared?.of !== comparing && <p role="status">{W.comparing}</p>}
            {uncompared?.of === comparing && (
              <p className="b-field-error" role="alert">
                {uncompared.text}{" "}
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  onClick={() => setLookAgain((n) => n + 1)}
                >
                  {W.again}
                </button>
              </p>
            )}
          </>
        ),
      ),
    };
  }

  if (row) {
    const { skill } = row;
    const ask = asked.find((each) => each.of === place);
    const confirming = deleting?.place === place;
    const sharedNow = row.kind === "shared" ? row.skill : null;
    const own = row.kind === "own" ? row.skill : null;
    const editable = canManage && (own === null || own.editable);
    const followers = sharedNow ? followerIds(sharedNow, ownSkills) : [own!.botId];
    const changed = sharedNow ? changedIds(sharedNow) : [];
    const users = sharedNow ? onIds(sharedNow) : [own!.botId];
    const unknown = sharedNow?.bots.some((each) => each.on && each.changed === null) === true;
    const over = edit?.stage === "afterSave" ? edit.base : (read ?? edit?.base);
    return {
      ...upTo,
      title: skill.name,
      body: frame(
        <>
          {ask && askDialog(row, ask.bot)}
          {confirming && (
            <Confirm
              title={W.deleteAsk(skill.name)}
              text={
                <>
                  {[
                    W.stops(botsNamed(bots, users), users.length, row.kind),
                    own ? W.canUndoOwn(botsNamed(bots, users)) : W.canUndo,
                    ...(changed.length > 0
                      ? [W.changesGo(botsNamed(bots, changed), changed.length)]
                      : []),
                  ].join(" ")}
                  {errorAt("ask")}
                </>
              }
              action={W.deleteIt}
              busy={busy.includes(`${place} delete`)}
              onAction={() => remove(row, deleting.read)}
              onCancel={() => setDeleting(null)}
            />
          )}
          {toldAt("top")}
          {errorAt("diff")}
          {!ask && !confirming && errorAt("ask")}
          {connection.libraryOwn && changed.length > 0 && (
            <div className="sk-changed">
              <SettingsCard testId="skill-changed">
                {bots
                  .filter((bot) => changed.includes(bot.id))
                  .map((bot) => (
                    <SettingsRow
                      key={bot.id}
                      icon={<Avatar bot={bot} />}
                      title={W.changedItself(bot.name)}
                    >
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        data-variant="primary"
                        data-diff={bot.id}
                        aria-label={`${W.see}: ${bot.name}`}
                        onClick={() => go({ page: "skill", row, diff: bot.id })}
                      >
                        {W.see}
                      </button>
                    </SettingsRow>
                  ))}
              </SettingsCard>
            </div>
          )}
          {(!single || linked === row.key) && (
            <SettingsGroup
              heading={W.onBots}
              foot={
                own && !own.editable
                  ? W.onlyIts(botsNamed(bots, [own.botId]))
                  : told?.at === "bots" || !canManage
                    ? null
                    : own && edit
                      ? W.editFirst
                      : hintOf(sharedNow, followers, unknown, bots)
              }
            >
              <SettingsCard testId="skill-bots">
                {bots.map((bot) => (
                  <BotRow
                    key={bot.id}
                    bot={bot}
                    row={row}
                    theirs={listed?.own.find(
                      (each) => each.botId === bot.id && sameName(each, skill),
                    )}
                    waits={
                      sharedNow
                        ? (listed?.waiting?.filter(
                            (each) => each.botId === bot.id && each.skillId === sharedNow.id,
                          ) ?? [])
                        : []
                    }
                    mayChange={editable && !(own && edit)}
                    readOnly={!editable}
                    busy={busy.includes(switchOf(row, bot.id))}
                    onToggle={(on) => {
                      if (on) turnOn(row, bot);
                      else if (row.kind === "shared") turnOff(row, bot);
                    }}
                  />
                ))}
              </SettingsCard>
              {toldAt("bots")}
              {errorAt("bots")}
            </SettingsGroup>
          )}
          <SettingsGroup
            heading={W.says}
            action={
              editable && read && !edit ? (
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  data-edit-skill=""
                  aria-label={`${W.edit} ${skill.name}`}
                  aria-disabled={(own && busy.length > 0) || undefined}
                  onClick={() => {
                    // A bot's own that is being shared is another skill's page in a moment.
                    if (own && busy.length > 0) return;
                    flushSync(() => {
                      changeEdit(() => ({ base: read, ...pick(read) }));
                      hush();
                    });
                    focusOn(".b-skill-text");
                  }}
                >
                  {W.edit}
                </button>
              ) : undefined
            }
          >
            {edit ? (
              <div className="sk-edit" data-keeps-words="" data-testid="skill-edit">
                {since && <SaysNow read={since} another={another} />}
                <TextFields
                  typed={edit}
                  onType={(next) =>
                    changeEdit((was) => ({
                      ...(was && EDIT_DRAFT.typed(was) ? was : edit),
                      ...next,
                      ...(saving && { stage: "compare" as const }),
                    }))
                  }
                />
                {isUnkept && (
                  <p className="b-hint" role="status">
                    {NOT_KEPT}
                  </p>
                )}
                <SaveRow
                  line={[
                    ...(since && over === since ? [W.overIt] : []),
                    ...(followers.length > 0
                      ? [W.follow(botsNamed(bots, followers), followers.length, row.kind)]
                      : unknown
                        ? []
                        : [W.followsNone]),
                    ...(changed.length > 0
                      ? [W.keepOwn(botsNamed(bots, changed), changed.length)]
                      : []),
                  ].join(" ")}
                >
                  <NextDraft
                    announce={announce}
                    field={skillText}
                    show={nextEdit}
                    busy={busy.length > 0}
                  />
                  <button
                    type="button"
                    className="button"
                    data-variant="quiet"
                    onClick={() => {
                      flushSync(() => {
                        changeEdit(() => null);
                        hush();
                      });
                      focusOn('[data-edit-skill=""]');
                    }}
                  >
                    {W.cancel}
                  </button>
                  <button
                    type="button"
                    className="button"
                    data-variant="primary"
                    disabled={
                      !editable ||
                      edit.description.trim() === "" ||
                      (edit.description === over!.description && edit.text === over!.text)
                    }
                    aria-disabled={saving || undefined}
                    onClick={() => save(row, edit, over!)}
                  >
                    {W.save}
                  </button>
                </SaveRow>
              </div>
            ) : read ? (
              <Says read={read} files={sharedNow?.files ?? []} />
            ) : (
              textUnread?.of !== place && <p role="status">{W.loading}</p>
            )}
            {textUnread?.of === place && (
              <p className="b-field-error" role="alert">
                {textUnread.text}{" "}
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  onClick={() => showText(row)}
                >
                  {W.again}
                </button>
              </p>
            )}
            {toldAt("text")}
            {errorAt("text")}
          </SettingsGroup>
          {canManage && !edit && (
            <button
              type="button"
              className="button sk-delete"
              data-variant="quiet"
              data-tone="danger"
              aria-disabled={waits || !read || textUnread?.of === place}
              onClick={() => {
                if (waits || !read || textUnread?.of === place) return;
                hush();
                setDeleting({ place, read });
              }}
            >
              {W.delete}
            </button>
          )}
        </>,
      ),
    };
  }

  const asking = asked.find((each) => each.of === place);
  const askingOver = all.find((each) => each.key === asking?.key);
  const deleted = listed?.deleted ?? [];
  const found = (each: SkillRow) => foundBy(each, bots, query);
  const allFound = inList.filter(found);
  const sharedFound = allFound.filter((each) => each.kind === "shared");
  // The same skill on several bots is one row, found by any of them.
  const ownFound = joinedRows(
    allFound.filter((each) => each.kind === "own"),
    listing,
  );
  const list = (of: SkillRow[]) => (
    <SettingsCard>
      {of.map((each) => (
        <ListRow
          key={each.key}
          row={each}
          bots={bots}
          single={single !== null}
          onOpen={() => go({ page: "skill", row: each })}
          joining={waits}
          onJoin={
            canManage && connection.libraryOwn && each.kind === "own" && joinable(each)
              ? () => join(each)
              : undefined
          }
        />
      ))}
    </SettingsCard>
  );
  return {
    title: SKILLS_TITLE,
    back: toNav,
    foot: null,
    body: frame(
      <>
        {canManage && rows && (
          <PageAction>
            <button
              type="button"
              className="button"
              data-size="sm"
              data-new-skill=""
              onClick={() => go({ page: "new" }, '[data-new-name=""]')}
            >
              {W.fresh}
            </button>
          </PageAction>
        )}
        {(all.length >= FIND_FROM || query !== "") && (
          <div className="sk-find">
            <SearchIcon />
            <input
              className="input"
              type="search"
              aria-label={W.find}
              placeholder={single ? W.find : W.findHint}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || query === "") return;
                event.preventDefault();
                setQuery("");
              }}
            />
          </div>
        )}
        {toldAt("list")}
        {errorAt("list")}
        {asking && askingOver && askDialog(askingOver, asking.bot)}
        {!asking && errorAt("ask")}
        {!rows && !unread && <p role="status">{W.loading}</p>}
        {rows && all.length === 0 && <p className="b-hint">{W.none}</p>}
        {all.length > 0 && allFound.length === 0 && (
          <p className="b-hint" role="status">
            {single ? W.notFoundHere : W.notFound}
          </p>
        )}
        {single ? (
          allFound.length > 0 && list(allFound)
        ) : (
          <>
            {canManage && rows?.shared.length === 0 && all.length > 0 && (
              <p className="sk-lead">{W.lead}</p>
            )}
            {sharedFound.length > 0 && (
              <SettingsGroup heading={W.shared}>{list(sharedFound)}</SettingsGroup>
            )}
            {ownFound.length > 0 && <SettingsGroup heading={W.own}>{list(ownFound)}</SettingsGroup>}
          </>
        )}
        {canManage && deleted.length > 0 && (
          <details className="b-disclosure" data-testid="skills-deleted">
            <summary>
              <ChevronIcon />
              {W.deleted}
            </summary>
            <div className="b-disclosure-body">
              <SettingsGroup foot={deleted.some((each) => each.canRestore !== false) && W.keptFor}>
                <SettingsCard>
                  {deleted.map((each) => {
                    const restorable = each.canRestore !== false;
                    const taken = restorable && nameTaken(each);
                    const failed = [
                      ...removalLines(each, bots),
                      ...waitingLines(
                        listed?.waiting?.filter(({ skillId }) => skillId === each.id) ?? [],
                        each.name,
                        bots,
                      ),
                    ];
                    const line = taken
                      ? W.nameTaken(each.name)
                      : W.wasOn(botsNamed(bots, each.wasOn));
                    return (
                      <SettingsRow
                        key={each.id}
                        title={each.name}
                        line={
                          failed.length ? (
                            <>
                              {line}
                              <br />
                              {failed}
                            </>
                          ) : (
                            line
                          )
                        }
                      >
                        {restorable && !taken ? (
                          <button
                            type="button"
                            className="button"
                            data-size="sm"
                            aria-label={W.bringBackOf(each.name)}
                            aria-disabled={waits}
                            onClick={() => !waits && bringBack(each)}
                          >
                            {W.bringBack}
                          </button>
                        ) : null}
                      </SettingsRow>
                    );
                  })}
                </SettingsCard>
              </SettingsGroup>
            </div>
          </details>
        )}
        {unread && (
          <p className="b-field-error" role="alert">
            {unread}{" "}
            <button type="button" className="button" data-size="sm" onClick={() => void load()}>
              {W.again}
            </button>
          </p>
        )}
      </>,
    ),
  };
}

/** One skill for all of them: alike in every file, each theirs to share, and the name is free. */
const joinable = ({ skill, twins, alike, shared }: SkillRow & { kind: "own" }) =>
  alike && shared === undefined && [skill, ...twins].every((each) => each.editable);
const NEW_SKILL = { ...SKILL_DRAFT, page: "shared-skill" as const };
/** What a change is kept by: the shared skill, or the bot and its skill's name. */
const editOf = (at: At): string =>
  at.page !== "skill"
    ? ""
    : at.row.kind === "shared"
      ? `/${at.row.skill.id}`
      : `${at.row.skill.botId}/${at.row.skill.name}`;

/** The one sentence under the bots of a skill, or none where what they follow isn't known. */
function hintOf(
  skill: SharedSkill | null,
  followers: readonly string[],
  unknown: boolean,
  bots: readonly Bot[],
): string | null {
  if (skill === null) return W.followNext;
  if (followers.length < onIds(skill).length)
    return followers.length > 0
      ? W.reaches(botsNamed(bots, followers))
      : unknown
        ? null
        : W.noneFollows;
  return followers.length > 1 ? W.followOne : followers.length > 0 ? W.followNext : W.followFirst;
}

/** One bot on a skill's page: whether it has it, and what the engine knows of how it follows it. */
function BotRow({
  bot,
  row,
  theirs,
  waits,
  mayChange,
  readOnly,
  busy,
  onToggle,
}: {
  bot: Bot;
  row: SkillRow;
  /** Its own skill of the same name. */
  theirs: OwnSkill | undefined;
  /** Its own that this skill put aside and that are still in its archive. */
  waits: readonly WaitingSkill[];
  mayChange: boolean;
  /** No switches at all: this device only reads, or only the bot changes the skill. */
  readOnly: boolean;
  busy: boolean;
  onToggle: (on: boolean) => void;
}) {
  const standing =
    row.kind === "shared" ? row.skill.bots.find((each) => each.botId === bot.id) : undefined;
  const on = standing?.on === true;
  const away = bot.worksOn !== undefined;
  const stands = skillStanding(away, standing, theirs, row.skill);
  // Beside how it stands with this skill, whether that is on, off or under a new name. With nothing
  // to report, what the bot is for.
  const said = [
    ...(stands ? [stands] : []),
    ...waits.map((each) => waitingBeside(each, row.skill.name)),
  ];
  const line =
    said.length < 2
      ? (said[0] ?? bot.theme)
      : said.map((each, at) => (
          <Fragment key={at}>
            {at > 0 && <br />}
            {each}
          </Fragment>
        ));
  const look = { icon: <Avatar bot={bot} />, title: bot.name, testId: `skill-bot-${bot.id}` };
  // The bot whose own it is has it already: there is nothing to turn on or off.
  if (row.kind === "own" && row.skill.botId === bot.id)
    return (
      <SettingsRow {...look} line={bot.theme}>
        <span>{W.itsOwn}</span>
      </SettingsRow>
    );
  if (readOnly)
    return (
      <SettingsRow {...look} line={line}>
        {on || !standing?.left ? <span>{on ? W.isOn : W.isOff}</span> : null}
      </SettingsRow>
    );
  return (
    <SettingsSwitchRow
      {...look}
      line={line}
      on={on}
      onToggle={() => onToggle(!on)}
      disabled={away || !mayChange}
      busy={busy}
    />
  );
}
