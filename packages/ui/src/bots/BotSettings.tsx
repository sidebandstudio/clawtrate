// A bot's settings, in the Work pane's Settings page (bots.md sections 8 to 11; #3599): one
// screen in the sections of `settings-sections.ts`, opening on its instructions, then a short
// group for what is changed less often. Its sub-pages: the instructions' editor, memory, rules,
// and the Account page: the account, its kind and state, and changing it.

import {
  accountWord,
  EFFORT_CHANGED_ELSEWHERE,
  listedBots,
  modelsThere,
  withModelsOf,
  type AccountsState,
  type Bot,
  type ConnectionState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { focusUnmoved } from "../chat-focus.ts";
import { isMembers, seesProfile } from "../access.ts";
import { ACCESS_WORDS } from "../connections/words.ts";
import {
  asksForMac,
  computerUseShown,
  computerUseWords,
  macTasks,
} from "../settings/ComputerUsePage.tsx";
import { OpenSettings } from "../settings-close.ts";
import { screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";
import { BackIcon, ChevronIcon, ClockIcon } from "../icons.tsx";
import { AccountChoices } from "./AccountChoices.tsx";
import { settleBotSettingsRequest, settlement, useBotSettingsRequest } from "./settings-request.ts";
import { ModelAllowedLine } from "./ModelAllowedLine.tsx";
import { BotFastMode, FastSwitch } from "./FastModeSwitch.tsx";
import { BotAskFirst } from "./AskFirstSwitch.tsx";
import { botNotYet } from "./asks-not-yet.ts";
import { BotMessagesRow } from "./BotMessages.tsx";
import { BotRules, RulesRow } from "./BotRules.tsx";
import { hasMacLevel, MAC_LEVEL_WORDS, MacLevelChoice, useMacLevel } from "./MacLevel.tsx";
import { useMacChange } from "./mac-change.ts";
import { RunLimit } from "./RunLimit.tsx";
import { useSwitchChange } from "./switch-change.ts";
import {
  allowedRemoved,
  askOffer,
  changesAppsUnasked,
  hasAskRule,
  rulesOffered,
  rulesSeen,
} from "./rule-words.ts";
import { RUNS_ON_WORDS } from "./runs-on-words.ts";
import { KeptEffort, NotListed, RunsOnSheet, SubscriptionRow } from "./RunsOnSubscription.tsx";
import { WhereItWorks } from "./WorksOn.tsx";
import { ModelPair, ModelsUnknown, rowFor, useModelList } from "./ModelPair.tsx";
import { leftOut, movedEffort, reviewedStart } from "./reviewed-start.ts";
import { duplicateReason } from "./copy-words.ts";
import { decidesItself, decidesThere } from "./decides-itself.ts";
import { DecidesItselfRow } from "./DecidesItself.tsx";
import { ManageGroup } from "./DeleteBot.tsx";
import { BotMemory, MemoryRow } from "../memory/BotMemory.tsx";
import { EngineMemory } from "../memory/EngineMemory.tsx";
import { USES_OWNERS_PROFILE, USES_PROFILE, usesProfileLine } from "../memory/memory-groups.ts";
import { StartTasksRow } from "./StartTasks.tsx";
import { NotificationsRow } from "./NotificationsRow.tsx";
import { NameChanges } from "./NameLine.tsx";
import { JobRow } from "./JobRow.tsx";
import { useHasUnsaved } from "./Instructions.tsx";
import { InstructionsTab } from "../work/InstructionsTab.tsx";
import { forgetSkillEdit } from "./page-drafts.ts";
import {
  AddSkillPage,
  SkillPage,
  SkillsSection,
  useUnusedSkills,
  type RemovedSkill,
} from "./BotSkills.tsx";
import { KnowledgePage } from "./BotKnowledge.tsx";
import { KNOWLEDGE } from "./knowledge-words.ts";
import { useBotChanges } from "./use-changes.ts";
import {
  BOT_SETTINGS_SECTIONS,
  HOW_IT_WORKS,
  MORE_GROUP,
  PERSONALITY,
} from "./settings-sections.ts";
import { AgentUpdate } from "../setup/FirstRun.tsx";
import { Note, StateDot } from "./parts.tsx";
import {
  accountInSentence,
  accountName,
  cantAskLine,
  engineCreateLine,
  EFFORT_LABEL,
  EFFORT_SAVED,
  effortFor,
  firstModel,
  kindWord,
  levelWord,
  noFastLine,
  providerName,
  stateWord,
  inARun,
} from "./words.ts";
import { availableMac } from "../format.ts";
import { folderWords } from "../live.ts";

type View =
  | "main"
  | "account"
  | "change"
  | "memory"
  | "rules"
  | "AGENTS.md"
  | "SOUL.md"
  | "skill"
  | "skill-add"
  | "knowledge";

/** A model and an effort being saved for a bot. */
type Choosing = { model: string; effort: string | null };
/** Why a choice wasn't saved, and what the bot had then. */
type Unsaved = { text: string; model: string | null; effort: string | null };

const [INSTRUCTIONS, MEMORY, PERMISSIONS, MODEL, NOTIFICATIONS, ROUTINES] = BOT_SETTINGS_SECTIONS;

export function BotSettings({
  bot,
  accounts,
  bots,
  tasks,
  task = null,
  transcripts,
  connection,
  visible,
  announce: say,
  usagePage = null,
  extraGroups = null,
  onDeleteBot = null,
  onDuplicateBot = null,
  onExportBot = null,
  onRoutines = null,
  wide = false,
  onWide = () => {},
}: {
  bot: Bot;
  accounts: AccountsState;
  bots: readonly Bot[];
  tasks: readonly Task[];
  task?: Task | null;
  transcripts: Record<string, Transcript>;
  connection: ConnectionState;
  visible: boolean;
  announce: (text: string) => void;
  /** A page that replaces the tab's content while it is open (the Usage page). */
  usagePage?: ReactNode;
  /** Rows in the group after the sections on the first page (Usage). */
  extraGroups?: ReactNode;
  /** Opens Delete bot… for this bot; absent where the host offers no delete. */
  onDeleteBot?: (() => void) | null;
  /** Opens Duplicate <Bot> for this bot; absent where the host offers no copy. */
  onDuplicateBot?: (() => void) | null;
  /** Opens Export <Bot> for this bot. */
  onExportBot?: (() => void) | null;
  /** Unused: the Connect page it opened from was the gateway's. */
  onMessage?: (() => void) | null;
  /** Opens the Routines view on this bot's routines; absent where the host has no Routines. */
  onRoutines?: (() => void) | null;
  /** The pane is widened for the instructions' editor, and the way to widen it or give it back. */
  wide?: boolean;
  onWide?: (wide: boolean) => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const { engineAgents, workMachines = [] } = state;
  // The computers it could work on; where the engine runs no bots on one, only that it is set to
  // work on, for the way back.
  const places = state.botsElsewhere
    ? workMachines
    : workMachines.filter((each) => each.id === bot.worksOn);
  const modelGroup = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<View>("main");
  // The instructions' page was opened by "View personality": its sheet starts on the preview.
  const [previewAsked, setPreviewAsked] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [pickModel, setPickModel] = useState<string | null>(null);
  const [pickEffort, setPickEffort] = useState<string | null>(null);
  // The model picked is one the person typed, or said they had.
  const [pickTyped, setPickTyped] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [effortNote, setEffortNote] = useState<{ of: string; text: string } | null>(null);
  // The model and effort chosen, by engine and bot: shown while they are saved, one save at a time
  // for each bot; then what the record has.
  const [choosing, setChoosing] = useState<Readonly<Record<string, Choosing>>>({});
  // Why a bot's last choice wasn't saved, by the same: said on its page alone, while it has what it
  // had then.
  const [unsaved, setUnsaved] = useState<Readonly<Record<string, Unsaved>>>({});
  // The sheet that moves the bot to another subscription.
  const [moving, setMoving] = useState(false);
  // The skill its page shows, and the one Remove archived last, which Undo puts back.
  const [skill, setSkill] = useState<string | null>(null);
  const [removedSkill, setRemovedSkill] = useState<RemovedSkill | null>(null);
  // The change typed over it goes once Undo is over: another was removed, or this page closed.
  const undoneSkill = useRef<RemovedSkill | null>(null);
  useEffect(() => {
    if (removedSkill === null) return;
    const { on, botId, name } = removedSkill;
    return () => {
      if (undoneSkill.current !== removedSkill) forgetSkillEdit(on, botId, name);
    };
  }, [removedSkill]);
  // The page's clock: an account's state ages while the page stays open, and with every change of
  // the connection.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => setNow(Date.now()));
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      cancelAnimationFrame(frame);
      clearInterval(timer);
    };
  }, [visible, connection.status, connection.connectedAt]);
  // Each thing saved here is announced once it is: who changed it is read again then.
  const [saved, setSaved] = useState(0);
  const announce = useCallback(
    (text: string) => {
      say(text);
      setSaved((n) => n + 1);
    },
    [say],
  );
  const changes = useBotChanges(
    bot.id,
    connection,
    visible,
    now,
    JSON.stringify([
      view,
      saved,
      bot.instructionsRev,
      bot.commandsRev,
      bot.rules,
      bot.allowed,
      bot.permissions,
      ...tasks.map((task) => task.status),
    ]),
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const admin = connection.canManage;
  const computer = connection.computer ?? "this computer";
  const binding = accounts.bindings.find((each) => each.botId === bot.id) ?? null;
  // The bot's model, and Change account's provider: each read when opened and held by this
  // screen only.
  const mainProvider = binding?.provider ?? null;
  const changeChosen = pick ?? binding?.account ?? null;
  const changeProvider = accounts.accounts.find((a) => a.id === changeChosen)?.provider ?? null;
  // Each pair counts as shown only while its page is on screen: Settings is the tab in view, and
  // Usage isn't standing in for the page.
  const onScreen = visible && usagePage === null;
  const machine = workMachines.find((each) => each.id === bot.worksOn);
  const mainModels = useModelList(
    mainProvider ?? "",
    binding?.account ?? null,
    connection,
    onScreen && view === "main",
    machine,
  );
  const changeModels = useModelList(
    changeProvider ?? "",
    changeChosen,
    connection,
    onScreen && view === "change",
  );
  const account = binding?.account
    ? (accounts.accounts.find((a) => a.id === binding.account) ?? null)
    : null;
  const word = binding ? accountWord(binding) : null;
  // On an agent that decides by itself when it asks, a row says so in the setting's place.
  const asksFirst = !decidesItself(engineAgents, binding?.provider);
  const notYet = botNotYet({ accounts, workMachines, connection }, bot);
  const computerSwitch = bot.canUseMac === undefined ? undefined : availableMac(connection);
  const name = bot.name;
  const chat = task?.botId === bot.id ? task.key : undefined;
  const unsavedHow = useHasUnsaved(connection.gatewayId, bot, "AGENTS.md");
  const unsavedPersonality = useHasUnsaved(connection.gatewayId, bot, "SOUL.md");
  // The editor's width is the pane's only while the editor shows.
  const editing = usagePage === null && (view === "AGENTS.md" || view === "SOUL.md");
  useEffect(() => {
    if (wide && !editing) onWide(false);
  }, [wide, editing, onWide]);
  const nameChangesKey = JSON.stringify([connection.gatewayId, connection.target, bot.id]);

  // The tab reads the accounts when it is first shown, and again, once, for a bot the
  // last read did not have (one another client made since).
  const shown = visible;
  const unread = accounts.status === "ready" && !accounts.bindings.some((b) => b.botId === bot.id);
  useEffect(() => {
    if (shown && (accounts.status === "idle" || unread))
      void bridge.send({ type: "refreshAccounts" }).catch(() => {});
  }, [shown, accounts.status, unread, bot.id, bridge]);

  // Another bot: back to the tab's first page.
  const [forBot, setForBot] = useState(bot.id);
  if (forBot !== bot.id) {
    setForBot(bot.id);
    setView("main");
    setPick(null);
    setSkill(null);
    setRemovedSkill(null);
    // Another bot's save may still be out: its error and its wait are that bot's, not this one's.
    setError(null);
    setSaving(false);
  }

  // Every connect clears the connection's id until its identity read answers, the reconnect that
  // brings an access grant too. The memory page stays through that; only another one replaces it.
  const [memoryGateway, setMemoryGateway] = useState(connection.gatewayId);
  if (connection.gatewayId !== null && connection.gatewayId !== memoryGateway)
    setMemoryGateway(connection.gatewayId);

  // The page is reused for every bot (#721): focus asked for one bot never lands on the next one's.
  const drawnBot = useRef(bot.id);
  useLayoutEffect(() => {
    drawnBot.current = bot.id;
  });
  // A save answers only while it is the latest one on the bot that sent it: one sent before a
  // switch away and back would otherwise end the wait, show its error, or move the page of the
  // save after it.
  const saveAttempt = useRef<object | null>(null);
  useLayoutEffect(() => {
    saveAttempt.current = null;
  }, [bot.id]);
  // Within the page, keep focus where a key moved it. For a request from outside, the shell
  // may focus the drawer's Close button or restore focus as Settings closes before this frame.
  const focusIn = useCallback((selector: string, unmoved?: () => boolean) => {
    const forBot = drawnBot.current;
    requestAnimationFrame(() => {
      if (drawnBot.current !== forBot || (unmoved && !unmoved())) return;
      rootRef.current?.querySelector<HTMLElement>(selector)?.focus();
    });
  }, []);
  // A request's control pressed as a person would press it, in view first: what it opens (a
  // field, a menu, a page) opens there.
  const pressIn = useCallback((selector: string) => {
    const forBot = drawnBot.current;
    requestAnimationFrame(() => {
      if (drawnBot.current !== forBot) return;
      const control = rootRef.current?.querySelector<HTMLElement>(selector);
      if (!control) return;
      control.scrollIntoView?.({ block: "nearest" });
      control.focus();
      control.click();
    });
  }, []);
  // Where the accounts Change account offers were read (`AccountsState.readOn`): its choices come
  // from that read and go with its stamp. After a reconnect the accounts stay until read again, and
  // the identity that answered can be known first. When they are read on another connection, a
  // choice made from the earlier read is let go, and the new read's stamp goes with the next one.
  const [choicesRead, setChoicesRead] = useState(() => accounts.readOn ?? shownStamp(connection));
  const readKey = accounts.readOn
    ? `${accounts.readOn.gatewayId}\n${accounts.readOn.target}\n${accounts.readOn.connectedAt}`
    : null;
  const [choicesFrom, setChoicesFrom] = useState(readKey);
  if (choicesFrom !== readKey) {
    setChoicesFrom(readKey);
    setPick(null);
    setPickModel(null);
    setPickEffort(null);
    setChoicesRead(accounts.readOn ?? shownStamp(connection));
  }
  const go = (next: View, focus: string | null = "[data-bs-focus]", pick: string | null = null) => {
    // From an answer, `bot` is the bot it was asked for (#781): once another is drawn, its page stays.
    if (drawnBot.current !== bot.id) return;
    setView(next);
    setError(null);
    if (next === "change" && view !== "change")
      setChoicesRead(accounts.readOn ?? shownStamp(connection));
    setPick(pick);
    setPickModel(null);
    setPickEffort(null);
    if (focus) focusIn(focus, focusUnmoved());
  };

  // "Change model" or "Change account" under a message the bot couldn't run (#663), or "Set what
  // it's for" (#1444): the model menu or the job's field on the first page, or the Account page,
  // shown once. "Connect an account" was the gateway's sign-in: the Account page stands for it.
  const request = useBotSettingsRequest();
  const [requestShown, setRequestShown] = useState(0);
  // The file the Knowledge page opens once it is drawn, from under an answer that read it (#3867).
  const [knowledgeFile, setKnowledgeFile] = useState<{ name: string } | null>(null);
  // The Memory page asked for from outside opens afresh, not on a note or preview open in it.
  const [memoryAsked, setMemoryAsked] = useState(0);
  const [memoryItem, setMemoryItem] = useState<string | null>(null);
  const running = (state.tasksByBot[bot.id] ?? [])
    .filter((task) => task.status === "running")
    .map((task) => task.key)
    .sort()
    .join();
  // Held here for the list and a skill's page: both say the same, from the first.
  const [unusedSkills, lookAgain] = useUnusedSkills(
    bot.id,
    connection.engine === true && bot.permissions === "ask" && bot.worksOn == null,
    JSON.stringify([
      ...[mainProvider, bot.commandsRev, running, removedSkill, view === "skill"],
      connection.connectedAt,
    ]),
  );
  // Another bot: a request still open for the bot left is applied again when its page is back.
  const [requestBot, setRequestBot] = useState(bot.id);
  if (requestBot !== bot.id) {
    setRequestBot(bot.id);
    setRequestShown(0);
  }
  if (request && request.seq !== requestShown && request.botId === bot.id) {
    setRequestShown(request.seq);
    setView(
      [
        "model",
        "job",
        "runs-on",
        "run-limit",
        "skills",
        "ask-first",
        "settings",
        "mac-level",
        "fast-mode",
        "messages",
        "delete",
      ].includes(request.part)
        ? "main"
        : request.part === "personality"
          ? "SOUL.md"
          : request.part === "instructions"
            ? "AGENTS.md"
            : request.part === "rules" ||
                request.part === "knowledge" ||
                request.part === "memory" ||
                request.part === "skill"
              ? request.part
              : "account",
    );
    if (request.part === "personality") setPreviewAsked(false);
    const file = request.file ?? null;
    if (request.part === "skill") setSkill(file);
    if (request.part === "memory") setMemoryAsked(request.seq);
    setMemoryItem(request.part === "memory" ? file : null);
    setKnowledgeFile(request.part === "knowledge" && file !== null ? { name: file } : null);
    setError(null);
    setPick(null);
  }
  // Settled once its own bot's page is drawn (`settlement`): while the accounts are still read
  // there is none yet, and another bot's page never settles it.
  useEffect(() => {
    if (!request || request.seq !== requestShown) return;
    const root = rootRef.current;
    const done = settlement(request, bot.id, (selector) => {
      const found = root?.querySelector<HTMLElement>(selector);
      return !found ? null : found.matches(":disabled") ? "disabled" : "usable";
    });
    if (!done) return;
    settleBotSettingsRequest(request);
    if (done.focus) (done.press ? pressIn : focusIn)(done.focus);
  });
  // What settles a request can be drawn by a part of the page on its own (the job's row, once its
  // read comes back), with no render of this page after it: while a request waits here, a change
  // in the page draws it again, so it is checked again (#1647).
  const [, setRedrawn] = useState(0);
  const waiting = request !== null && request.seq === requestShown && request.botId === bot.id;
  useEffect(() => {
    const root = rootRef.current;
    if (!waiting || !root || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => setRedrawn((n) => n + 1));
    observer.observe(root, { subtree: true, childList: true, attributes: true });
    return () => observer.disconnect();
  }, [waiting, view]);

  if (usagePage)
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        {usagePage}
      </div>
    );
  if (view === "memory") {
    // The engine lists each item with who saved it; elsewhere, the page reads the files.
    const Memory = connection.engine ? EngineMemory : BotMemory;
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        <Memory
          key={`${bot.id}\n${connection.gatewayUrl ?? ""}\n${connection.deviceId ?? ""}\n${memoryGateway ?? ""}\n${connection.target}\n${memoryAsked}`}
          botId={bot.id}
          missingFolder={folderWords(bot)}
          visible={visible}
          name={name}
          connection={connection}
          announce={announce}
          onBack={() => go("main", "[data-bs='memory']")}
          {...(connection.engine && { asked: memoryItem, onAsked: () => setMemoryItem(null) })}
        />
      </div>
    );
  }

  // Giving the bot a reference, and what it has of each (#3857): only the engine keeps them.
  if (view === "knowledge" && connection.engine)
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        <KnowledgePage
          key={`${bot.id}\n${connection.gatewayId ?? ""}`}
          botId={bot.id}
          name={name}
          usesProfile={bot.usesProfile === true}
          visible={visible}
          activity={tasks
            .map((task) => `${task.key}:${task.status}:${task.updatedAt ?? ""}`)
            .join("\n")}
          filesRev={bot.filesRev}
          admin={admin}
          connection={connection}
          announce={announce}
          show={knowledgeFile}
          onShow={() => setKnowledgeFile(null)}
          changes={changes}
          onBack={() => go("main", "[data-bs='knowledge']")}
        />
      </div>
    );

  // The agent program the bot runs on, by the name the app shows, for the Skills group.
  const agentName = binding?.provider ? providerName(binding.provider) : "The agent";
  if (view === "skill" && skill !== null)
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        <SkillPage
          visible={onScreen}
          key={JSON.stringify([
            state.botHomeId,
            bot.id,
            bot.createdAt,
            memoryGateway,
            connection.target,
            connection.pairingId,
            connection.deviceId,
            skill,
          ])}
          botId={bot.id}
          name={name}
          agent={agentName}
          skill={skill}
          unused={unusedSkills.includes(skill)}
          admin={admin}
          connection={connection}
          announce={announce}
          onBack={() => go("main", `[data-bs='skill-${CSS.escape(skill)}']`)}
          onRemoved={(removed) => {
            setRemovedSkill(removed);
            go("main", "[data-testid='bot-skills'] h3");
          }}
        />
      </div>
    );
  if (view === "skill-add")
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        <AddSkillPage
          key={`${bot.id}\n${connection.gatewayId ?? ""}`}
          botId={bot.id}
          admin={admin}
          connection={connection}
          announce={announce}
          onBack={() => go("main", "[data-testid='bot-skills'] h3")}
          onAdded={(added) => {
            setSkill(added);
            setRemovedSkill(null);
            go("skill");
          }}
        />
      </div>
    );

  if (view === "AGENTS.md" || view === "SOUL.md")
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        <InstructionsTab
          // Another bot or connection: another editor, and no answer of this one's lands on it.
          key={[bot.id, bot.createdAt, connection.gatewayId, connection.target, view].join("\n")}
          botId={bot.id}
          name={name}
          file={view}
          connection={connection}
          visible={onScreen}
          announce={announce}
          onBack={() =>
            go(
              "main",
              view === "AGENTS.md" ? "[data-bs='instructions']" : "[data-bs='personality']",
            )
          }
          wide={wide}
          onWide={onWide}
          preview={previewAsked}
        />
      </div>
    );
  const openFile = (file: "AGENTS.md" | "SOUL.md", preview = false) => {
    go(file);
    setPreviewAsked(preview);
  };

  // The first section: what the bot is for, then its two instruction files.
  const instructions = (
    <section className="b-section" aria-label={INSTRUCTIONS}>
      <h3 className="b-tabgroup">{INSTRUCTIONS}</h3>
      <JobRow
        bot={bot}
        onPersonality={() => openFile("SOUL.md", true)}
        connection={connection}
        visible={onScreen}
        announce={announce}
        changed={changes.by("job")}
      />
      <dl className="facts">
        <OpenRow
          label={HOW_IT_WORKS}
          bs="instructions"
          value={unsavedHow ? "Draft" : null}
          changed={changes.by("instructions")}
          onOpen={() => openFile("AGENTS.md")}
        />
        <OpenRow
          label={PERSONALITY}
          bs="personality"
          value={unsavedPersonality ? "Draft" : null}
          onOpen={() => openFile("SOUL.md")}
        />
      </dl>
    </section>
  );

  // Beside the Memory row, on an engine that keeps the switch: whether the bot gets the profile.
  const profileSwitch = connection.engine && bot.usesProfile !== undefined && (
    <ProfileSwitch
      key={`uses-profile-${bot.id}`}
      name={name}
      on={bot.usesProfile}
      yours={seesProfile(connection)}
      admin={admin}
      save={async (on) => {
        await bridge.invoke({
          type: "setBotUsesProfile",
          botId: bot.id,
          on,
          stamp: await screenStamp(bridge, shownStamp(connection)),
        });
        announce(on ? "Profile on" : "Profile off");
      }}
    />
  );

  // The Memory card and the Notifications and Routines rows carry their section's name: no label
  // above them (standard.md, rule 14).
  const memory = (
    <section className="b-section" aria-label={MEMORY}>
      <MemoryRow changed={changes.by("memory")} onOpen={() => go("memory")} />
      {profileSwitch}
      {connection.engine && (
        <dl className="facts b-solo">
          <OpenRow
            label={KNOWLEDGE}
            bs="knowledge"
            value={null}
            changed={changes.by("file")}
            onOpen={() => go("knowledge")}
          />
        </dl>
      )}
    </section>
  );
  const notifications = bridge.notifications && (
    <section className="b-section" aria-label={NOTIFICATIONS}>
      <NotificationsRow botId={bot.id} name={name} announce={announce} />
    </section>
  );
  const routines = onRoutines && (
    <section className="b-section" aria-label={ROUTINES}>
      <dl className="facts b-solo">
        <OpenRow label={ROUTINES} bs="routines" value={null} onOpen={onRoutines} />
      </dl>
    </section>
  );

  const manage = (
    <ManageGroup
      bot={bot}
      onDelete={onDeleteBot}
      onDuplicate={onDuplicateBot}
      onExport={onExportBot}
      duplicateReason={duplicateReason(bot, connection, workMachines)}
    />
  );

  // The foot of the tab, above Manage: who may message this bot.
  const botMessages = connection.engine && (
    <BotMessagesRow
      key={`bot-messages-${bot.id}`}
      bot={bot}
      // The bots the sidebar lists (F-562), by the same rule.
      others={listedBots(state).filter((each) => each.id !== bot.id)}
      admin={admin}
      save={async (closedTo) => {
        await bridge.invoke({
          type: "setBotClosedTo",
          botId: bot.id,
          closedTo,
          seen: bot.closedTo ?? null,
          stamp: await screenStamp(bridge, shownStamp(connection)),
        });
      }}
    />
  );

  // The bot's own skills and its agent program's, after More and before Manage: only the engine
  // keeps them.
  const skills = connection.engine && (
    <SkillsSection
      key={`skills-${bot.id}`}
      botId={bot.id}
      name={name}
      agent={agentName}
      unused={unusedSkills}
      commandsRev={bot.commandsRev ?? 0}
      filesRev={bot.filesRev}
      runs={running}
      admin={admin}
      connection={connection}
      removed={removedSkill}
      changes={changes}
      onOpen={(opened) => {
        setSkill(opened);
        go("skill");
      }}
      onAdd={() => go("skill-add", null)}
      onUndo={() => (undoneSkill.current = removedSkill)}
      onUndone={() => setRemovedSkill(null)}
      onReread={lookAgain}
      announce={announce}
    />
  );

  // What is changed less often, after the sections.
  const more = (
    <>
      <h3 className="b-tabgroup">{MORE_GROUP}</h3>
      <StartTasksRow botId={bot.id} transcripts={transcripts} />
      {extraGroups}
      <NameChanges key={nameChangesKey} bot={bot} announce={announce} />
      {botMessages}
      {skills}
      {manage}
    </>
  );

  // The engine keeps no account binding to wait for: until the bot's is read, its other rows.
  if (!binding) {
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        {instructions}
        {memory}
        {notifications}
        {routines}
        {more}
      </div>
    );
  }

  const provider = binding.provider;
  const offer = askOffer(bot, provider, connection.askFirst);
  // Only the engine keeps a bot's rules.
  const rulesShown =
    connection.engine === true &&
    (rulesOffered(bot, provider) || bot.askFirst !== undefined || (offer?.tools.length ?? 0) > 0);
  if (view === "rules") {
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        <BotRules
          bot={bot}
          task={task}
          name={name}
          agent={provider}
          decides={decidesThere(state, bot)}
          admin={admin}
          changed={{ rules: changes.by("rules"), allowed: changes.by("allowed") }}
          save={async (rules, said, unask) => {
            await bridge.invoke({
              type: "setBotRules",
              botId: bot.id,
              rules,
              seen: rulesSeen(bot.rules),
              ...(unask && unask.length > 0 && { unask }),
              stamp: await screenStamp(bridge, accounts.readOn ?? shownStamp(connection)),
            });
            announce(said);
          }}
          {...(offer && {
            ask: {
              offer,
              t3Code: state.t3Code === true,
              save: async (change, said) => {
                await bridge.invoke({
                  type: "setBotAskFirst",
                  botId: bot.id,
                  ...change,
                  stamp: await screenStamp(bridge, accounts.readOn ?? shownStamp(connection)),
                });
                announce(said);
              },
              look: async () => {
                if (provider === null) return;
                const stamp = await screenStamp(bridge, accounts.readOn ?? shownStamp(connection));
                await bridge.invoke({ type: "refreshModels", provider, stamp });
              },
            },
          })}
          remove={async (action) => {
            await bridge.invoke({
              type: "removeAllowedAction",
              botId: bot.id,
              action,
              stamp: await screenStamp(bridge, accounts.readOn ?? shownStamp(connection)),
            });
            const decides = decidesThere(state, bot);
            announce(
              allowedRemoved(
                name,
                bot.permissions !== "full",
                decides,
                hasAskRule(bot),
                action,
                bot.rules,
              ),
            );
          }}
          onBack={() => go("main", "[data-bs='rules']")}
        />
      </div>
    );
  }
  const sub = (title: string, from: string) => (
    <div className="b-subhead">
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Back to settings"
        onClick={() => go("main", from)}
      >
        <BackIcon />
      </button>
      {/* "Connect an account" lands here, on its heading. */}
      <h3 tabIndex={-1} data-bs-focus="" data-bs-connect="">
        {title}
      </h3>
    </div>
  );

  // --- The tab's first page --------------------------------------------------------------
  if (view === "main") {
    // One that doesn't count where the bot runs now isn't shown as chosen, so it can be chosen again.
    const needed = binding.modelChoice === "needed";
    const here = `${connection.gatewayId} ${bot.id}`;
    const going = choosing[here];
    const savedModel = needed ? null : binding.model;
    const model = going ? going.model : savedModel;
    const effort = going ? going.effort : binding.effort;
    // Where the page shown was read: a restored copy has the same bot ids.
    const shownOn = accounts.readOn ?? shownStamp(connection);
    /**
     * Shows `next` while `send` saves it, and says on this bot's page why it couldn't be. Both menus
     * wait meanwhile, so each choice is made from what the bot has, never from one that may fail.
     */
    const choose = async (
      next: Choosing,
      send: () => Promise<void>,
      why: (failure: unknown) => string,
    ) => {
      if (going) return;
      setUnsaved(({ [here]: _before, ...rest }) => rest);
      setChoosing((all) => ({ ...all, [here]: next }));
      try {
        await send();
      } catch (failure) {
        // What it has by now: refused for a change made elsewhere, it has that one.
        const now = bridge.getState();
        const has =
          now.connection.gatewayId === connection.gatewayId &&
          now.accounts.bindings.find((each) => each.botId === bot.id);
        const { model, effort } = has || binding;
        setUnsaved((all) => ({ ...all, [here]: { text: why(failure), model, effort } }));
      } finally {
        setChoosing(({ [here]: _saved, ...rest }) => rest);
      }
    };
    const noted = effortNote?.of === here ? effortNote.text : null;
    const kept = unsaved[here];
    const notSaved =
      kept?.model === binding.model && kept.effort === binding.effort ? kept.text : null;
    const saveModel = (nextModel: string, nextEffort: string | null) =>
      choose(
        { model: nextModel, effort: nextEffort },
        async () => {
          await bridge.invoke({
            type: "setBotModel",
            botId: bot.id,
            model: nextModel,
            effort: nextEffort,
            shownEffort: effort,
            stamp: await screenStamp(bridge, shownOn),
          });
          announce(nextModel !== model ? "Model saved" : EFFORT_SAVED);
        },
        (failure) =>
          `Couldn't save the model: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    // The effort alone, for the model this menu was drawn for: the host doesn't look at it (#799).
    const saveEffort = (drawn: { provider: string; model: string }, nextEffort: string) =>
      choose(
        { model: drawn.model, effort: nextEffort },
        async () => {
          await bridge.invoke({
            type: "setBotEffort",
            botId: bot.id,
            ...drawn,
            effort: nextEffort,
            shownEffort: effort,
            stamp: await screenStamp(bridge, shownOn),
          });
          announce(EFFORT_SAVED);
        },
        (failure) => {
          const said = failure instanceof Error ? failure.message : String(failure);
          // Electron puts its own words before the host's: only the sentence is said.
          return `Couldn't save the effort: ${said.endsWith(EFFORT_CHANGED_ELSEWHERE) ? EFFORT_CHANGED_ELSEWHERE : said}`;
        },
      );
    // Its program's models on the machine it works on, once known; else its own subscription's.
    const there = modelsThere(workMachines, bot.worksOn, provider);
    const offered = withModelsOf(accounts, binding.account, there);
    const row = rowFor(offered, provider, model);
    // Fast mode is checked against the saved model, even while the menus preview a choice.
    const fastRow = model === savedModel ? row : rowFor(offered, provider, savedModel);
    // Fast mode left on for a model that can't run fast, where its computer's models are known.
    const known = bot.worksOn === undefined || there !== undefined;
    const fastLost =
      connection.engine && provider && savedModel && binding.fast === true && known
        ? noFastLine(offered, provider, savedModel)
        : null;
    // Changes with each run of the bot's that starts, waits or ends, and with each connection.
    const ranKey = [
      `${connection.gatewayId} ${connection.connectedAt}`,
      ...tasks
        .filter((task) => task.botId === bot.id)
        .map((task) => `${task.key} ${task.status} ${task.updatedAt}`),
    ].join("\n");
    const runsOnRow = (
      <SubscriptionRow
        botId={bot.id}
        account={account}
        bindings={accounts.bindings}
        siblings={accounts.accounts}
        onOpen={() => setMoving(true)}
      />
    );
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        {instructions}
        {memory}
        <section className="b-section" aria-label={PERMISSIONS}>
          <h3 className="b-tabgroup">{PERMISSIONS}</h3>
          {!asksFirst && <DecidesItselfRow agent={provider ?? ""} />}
          {asksFirst && (
            <BotAskFirst
              key={`ask-first-${bot.id}`}
              name={name}
              agent={mainProvider}
              permissions={bot.permissions}
              running={inARun(tasks.filter((task) => task.botId === bot.id))}
              admin={admin}
              // What is known of its program is of the one on this computer.
              cant={bot.worksOn == null ? cantAskLine(account, computer) : null}
              notYet={notYet}
              without={bot.asksWithout ?? null}
              ruled={hasAskRule(bot)}
              apps={
                connection.apps === true &&
                connection.canOperate &&
                connection.onlyReads !== true &&
                changesAppsUnasked(bot)
              }
              changed={changes.by("asking")}
              save={async (permissions) => {
                await bridge.invoke({
                  type: "setBotPermissions",
                  botId: bot.id,
                  permissions,
                  stamp: await screenStamp(bridge, shownOn),
                });
                announce(
                  permissions === "ask" ? "Ask before changes on" : "Ask before changes off",
                );
              }}
            />
          )}
          {asksFirst &&
            bot.worksOn == null &&
            notYet === null &&
            cantAskLine(account, computer) !== null && (
              <AgentUpdate agent={provider} className="fr-under-card" />
            )}
          {bot.canUseMac !== undefined && computerSwitch && (
            <ComputerSwitch
              name={computerSwitch}
              key={bot.id}
              bot={bot}
              announce={announce}
              shownOn={shownOn}
            />
          )}
          {rulesShown && (
            <RulesRow
              bot={bot}
              held={offer?.held}
              changed={changes.by(["rules", "allowed"])}
              onOpen={() => go("rules")}
            />
          )}
          {bot.runsADay !== undefined && (
            <RunLimit
              key={`run-limit-${bot.id}`}
              botId={bot.id}
              name={name}
              runsADay={bot.runsADay}
              admin={admin}
              ranKey={ranKey}
              now={now}
              read={() =>
                bridge.invoke({
                  type: "readBotRuns",
                  botId: bot.id,
                  stamp: shownStamp(connection),
                })
              }
              save={async (runsADay) => {
                await bridge.invoke({
                  type: "setBotRunLimit",
                  botId: bot.id,
                  runsADay,
                  stamp: await screenStamp(bridge, shownOn),
                });
                announce(runsADay === null ? "Daily run limit off" : "Daily run limit saved");
              }}
            />
          )}
          {isMembers(connection) && (
            <div className="facts b-notify b-fast" data-testid="bot-owner-connects">
              <div>
                <span className="b-fast-text">
                  <span>{ACCESS_WORDS.section}</span>
                  <span className="b-fast-line">{ACCESS_WORDS.askOwner(name)}</span>
                </span>
              </div>
            </div>
          )}
        </section>
        {places.length > 0 && (
          <WhereItWorks
            bot={bot}
            machines={places}
            accounts={accounts}
            connection={connection}
            announce={announce}
            homeRunsOn={runsOnRow}
            chat={chat}
            next={modelGroup}
          />
        )}
        <section className="b-section" aria-label={MODEL}>
          <h3 ref={modelGroup} className="b-tabgroup" tabIndex={-1}>
            {MODEL}
          </h3>
          {/* What it runs on and what is left there; pressing it moves the bot. A request for the
              model menu (`settlement`) waits for this group to be drawn. */}
          {places.length === 0 && (
            <dl className="facts" data-bs="account">
              {runsOnRow}
            </dl>
          )}
          {/* What is known of its program is of the one on this computer. */}
          {bot.worksOn == null && account?.programNeeds === "runs" && (
            <>
              <p className="fr-line" style={{ marginTop: 10 }}>
                {engineCreateLine(account, true, computer)}
              </p>
              <AgentUpdate agent={provider} />
            </>
          )}
          {moving && (
            <RunsOnSheet
              botId={bot.id}
              botName={name}
              binding={binding}
              accounts={accounts}
              connection={connection}
              admin={admin}
              announce={announce}
              onClose={() => setMoving(false)}
              chosen={bot.needsSubscription !== true}
              chat={chat}
            />
          )}
          {provider && (model || needed) && (
            <>
              <div style={{ marginTop: 8 }}>
                <ModelPair
                  accounts={offered}
                  provider={provider}
                  announce={announce}
                  model={model}
                  list={mainModels}
                  choiceOnly={binding.modelChoice !== undefined}
                  effort={effortFor(row, effort)}
                  savedEffort={binding.effort}
                  disabled={!admin || going !== undefined}
                  modelLabelShown={false}
                  held={bot.google?.choice}
                  onModel={(next, row) => {
                    const levels = row?.levels ?? [];
                    const kept = effortFor(row, effort);
                    if (effort && levels.length > 0 && !levels.includes(effort) && kept) {
                      const text = `${EFFORT_LABEL} is now ${levelWord(kept)}: this model doesn't offer ${levelWord(effort)}.`;
                      const note = { of: here, text };
                      setEffortNote(note);
                      setTimeout(() => setEffortNote((now) => (now === note ? null : now)), 4000);
                    } else if (noted) setEffortNote(null);
                    void saveModel(next, kept);
                  }}
                  onEffort={(effort) => {
                    if (noted) setEffortNote(null);
                    if (model) void saveEffort({ provider, model }, effort);
                  }}
                />
              </div>
              {machine && !there && (
                <ModelsUnknown key={machine.id} machine={machine} connection={connection} />
              )}
              {(notSaved ?? noted) && (
                <p className="b-hint" id="b-model-line">
                  {notSaved ?? noted}
                </p>
              )}
            </>
          )}
          {/* Only a model whose list says it can run fast shows the switch, or one it was left on for,
              which goes once it is off. */}
          {(fastRow?.supportsFast === true || fastLost !== null) && (
            <BotFastMode
              key={`fast-mode-${bot.id}`}
              binding={binding}
              gatewayDefault={null}
              admin={admin && model === savedModel}
              model={fastRow?.name || savedModel || ""}
              lost={fastLost}
              save={async (on) => {
                await bridge.invoke({
                  type: "setBotFastMode",
                  botId: bot.id,
                  on,
                  stamp: await screenStamp(bridge, shownOn),
                });
                announce(on ? "Fast mode on" : "Fast mode off");
                // The switch goes with this press: the model takes the focus it had, and no other.
                if (fastLost === null) return;
                requestAnimationFrame(() => {
                  const at = document.activeElement;
                  if (drawnBot.current === bot.id && (at === null || at === document.body))
                    focusIn("[data-testid='model-select']", focusUnmoved());
                });
              }}
            />
          )}
          {/* The model and the list that limits it (#799): what was added, or why tasks can't start. */}
          <ModelAllowedLine botId={bot.id} botName={name} />
        </section>
        {notifications}
        {routines}
        {more}
      </div>
    );
  }

  // --- Change account ----------------------------------------------------------------------
  if (view === "change") {
    const list = accounts.accounts;
    const current = binding.account;
    const chosen = pick ?? current;
    const target = accounts.accounts.find((a) => a.id === chosen) ?? null;
    const targetProvider = target?.provider ?? null;
    const changed = chosen !== current && chosen !== null;
    // Another account of the same provider keeps the model, one chosen through its menu included.
    // Another provider's never keeps or infers one: the person chooses one of its models.
    const sameProvider = targetProvider !== null && targetProvider === binding.provider;
    const needModel = changed && targetProvider !== null && !sameProvider;
    // Unless that one doesn't list it: then the person says it was typed, or chooses another.
    const left = changed && target ? leftOut(accounts, target, binding) : undefined;
    const offered = withModelsOf(accounts, chosen);
    const model =
      needModel || left
        ? pickModel
        : (binding.model ?? (targetProvider ? firstModel(offered, targetProvider) : null));
    const row = rowFor(offered, targetProvider, model);
    const effort =
      !target || model === null
        ? null
        : sameProvider && model === binding.model
          ? movedEffort(accounts, target, { model, effort: pickEffort ?? binding.effort })
          : effortFor(row, pickEffort ?? binding.effort);
    const running = tasks.some((task) =>
      transcripts[task.key]?.runs.some((run) => run.state === "running" || run.state === "waiting"),
    );
    // Only a choice in the list as it stands now: an account the last read lost cannot be saved.
    const listedNow = accounts.status === "ready" && list.some((each) => each.id === chosen);
    const ready = changed && listedNow && targetProvider !== null && model !== null;
    const save = async () => {
      if (!ready || !targetProvider || !model) return;
      const attempt = {};
      saveAttempt.current = attempt;
      setSaving(true);
      setError(null);
      const to = { account: chosen, provider: targetProvider, model, effort };
      const permissions = bot.permissions === "ask" ? "ask" : "full";
      const reviewed =
        chosen === null
          ? undefined
          : reviewedStart(
              { connection, accounts },
              { ...to, account: chosen, permissions, typed: pickModel !== null && pickTyped },
            );
      try {
        await bridge.invoke({
          type: "changeBotAccount",
          botId: bot.id,
          ...{ ...to, model: reviewed?.model ?? model },
          ...(reviewed && { reviewed }),
          stamp: await screenStamp(bridge, choicesRead),
        });
        announce(`${name} now runs on ${target ? accountInSentence(target, accounts) : chosen}`);
        if (saveAttempt.current === attempt) go("account");
      } catch (failure) {
        if (saveAttempt.current === attempt)
          setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        if (saveAttempt.current === attempt) setSaving(false);
      }
    };
    const was = account;
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        <div className="b-subhead">
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label="Back to account"
            onClick={() => go("account", "[data-bs='change']")}
          >
            <BackIcon />
          </button>
          <h3 tabIndex={-1} data-bs-focus="">
            Change account
          </h3>
        </div>
        <p className="b-lead" style={{ textAlign: "left" }}>
          Choose the account {name} runs on.
        </p>
        <AccountChoices
          label={`Accounts for ${name}`}
          list={list}
          accounts={accounts}
          bots={bots}
          chosen={chosen}
          onChoose={(value) => {
            setPick(value);
            setPickModel(null);
            setPickEffort(null);
          }}
          disabled={!admin}
          gatewayLine=""
          now={now}
          keptToo
          engine={{ computer }}
        />
        {(needModel || left) && target && targetProvider && (
          <>
            <h4 className="b-group">Model</h4>
            <ModelPair
              accounts={offered}
              provider={targetProvider}
              announce={announce}
              model={pickModel ?? (left ? binding.model : null)}
              list={changeModels}
              effort={effort}
              disabled={!admin}
              placeholder="Choose"
              onModel={(next, row) => {
                setPickModel(next);
                setPickTyped(row === undefined);
                setPickEffort(effortFor(row, binding.effort));
              }}
              onEffort={setPickEffort}
            />
            {left && pickModel === null && (
              <NotListed
                agent={agentName}
                disabled={!admin}
                onKeep={
                  left === "ask"
                    ? () => {
                        // Its button goes with the press: Save, which it lets go, takes the focus.
                        setPickModel(binding.model);
                        setPickTyped(true);
                        focusIn("[data-bs='save-account']");
                      }
                    : undefined
                }
              />
            )}
            {model !== null && row === undefined && effort && <KeptEffort effort={effort} />}
            {needModel && (
              <p className="b-hint">
                Choose one of {providerName(targetProvider)}'s models for {name}.
              </p>
            )}
            {needModel && bot.ownModels && (
              <p className="b-hint">{RUNS_ON_WORDS.chatsGoBack(name, bot.ownModels)}</p>
            )}
          </>
        )}
        {changed && running && (
          <Note icon={<ClockIcon />}>
            <p>
              {`A run in progress finishes on ${was ? accountInSentence(was, accounts) : "its account"}. The next run uses ${target ? accountInSentence(target, accounts) : chosen}.`}
            </p>
          </Note>
        )}
        {error && (
          <p className="b-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="b-actions" style={{ marginTop: 16 }}>
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="sm"
            data-bs="save-account"
            disabled={!ready || saving || !admin}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-size="sm"
            onClick={() => go("account", "[data-bs='change']")}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  // --- The Account page --------------------------------------------------------------------
  const changeButton = (label: string, primary: boolean) =>
    admin && (
      <div className="b-actions" style={{ marginTop: 14 }} key="change">
        <button
          type="button"
          className="button"
          data-variant={primary ? "primary" : undefined}
          data-size="sm"
          data-bs="change"
          onClick={() => go("change")}
        >
          {label}
        </button>
      </div>
    );
  let page: ReactNode = null;
  if (word === "no-account")
    page = (
      <>
        <Note tone="warn">
          <p>
            <b>No account.</b> {name}'s account was disconnected. Clawtrate won't start {name} until
            you choose one.
          </p>
        </Note>
        {changeButton("Choose an account", true)}
      </>
    );
  else if (account) {
    const { tone, word: state } = stateWord(account, now, computer);
    page = (
      <>
        <dl className="facts">
          <div>
            <dt>Account</dt>
            <dd className="b-wrap-value">{accountName(account, accounts)}</dd>
          </div>
          <div>
            <dt>Kind</dt>
            <dd>{kindWord(account)}</dd>
          </div>
          <div>
            <dt>State</dt>
            <dd>
              <StateDot tone={tone ?? "ok"} word={state} />
            </dd>
          </div>
        </dl>
        {account.detail && <p className="b-hint">{account.detail}</p>}
        {changeButton("Change account", false)}
      </>
    );
  }

  return (
    <div ref={rootRef} className="b-tab" data-testid="bot-settings" data-word={word ?? undefined}>
      {sub("Account", "[data-bs='subscription']")}
      {page}
      {error && (
        <p className="b-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * "Uses your profile": on while the bot's record says the owner's profile goes into its turns; to
 * anyone else (`yours` false) it is the owner's.
 */
function ProfileSwitch({
  name,
  on,
  yours,
  admin,
  save,
}: {
  name: string;
  on: boolean;
  yours: boolean;
  admin: boolean;
  save: (on: boolean) => Promise<void>;
}) {
  const { going, error, press } = useSwitchChange(on, save);
  return (
    <FastSwitch
      id="bot-uses-profile"
      testId="bot-uses-profile"
      label={yours ? USES_PROFILE : USES_OWNERS_PROFILE}
      on={going ?? on}
      line={error ?? usesProfileLine(name, going ?? on, yours)}
      disabled={!admin || going !== null}
      refused={error !== null}
      onSwitch={press}
    />
  );
}

/**
 * Whether the bot may use the Mac without asking, the way to its tasks that may though it is off, and
 * under it whether the bot may only look.
 */
function ComputerSwitch({
  name,
  bot,
  announce,
  shownOn,
}: {
  name: string;
  bot: Bot;
  announce: (text: string) => void;
  /** Where the page shown was read. */
  shownOn: ShownStamp;
}) {
  const { busy, change, clear, line } = useMacChange([bot], name, announce);
  const level = useMacLevel(bot, name, announce);
  const bridge = useBridge();
  const state = useClawtrateState();
  const openSettings = useContext(OpenSettings);
  const tasks = macTasks([bot], state.tasksByBot).length;
  // On, it never asks, in any of its chats and routines: the switch's name alone doesn't say so.
  const how = bot.canUseMac
    ? computerUseWords.allowed
    : asksForMac(tasks, state.connection.macTaskAccess === true);
  return (
    <>
      <FastSwitch
        id="bot-computer"
        testId="bot-computer"
        label={`Can use ${name}`}
        on={bot.canUseMac === true}
        disabled={busy}
        line={line(bot.id) ?? level.line ?? how}
        onSwitch={(on) => {
          level.clear();
          const done = () => announce(on ? "Mac access on" : "Mac access off");
          change(bot, { canUseMac: on }, { type: "setBotComputer", on }, done, shownOn);
        }}
      />
      {tasks > 0 && openSettings && computerUseShown(state, bridge) && (
        <dl className="facts b-solo">
          <OpenRow
            label={computerUseWords.tasks}
            bs="mac-tasks"
            value={null}
            onOpen={() => openSettings("computer-use", false, "computer-use-tasks")}
          />
        </dl>
      )}
      {hasMacLevel(bot) && (
        <div className="b-mac-level" data-testid="bot-mac-level">
          <MacLevelChoice
            bot={bot}
            mac={name}
            onChoose={(next) => {
              clear();
              level.choose(next);
            }}
          />
          {bot.macLevel === "view" && <p className="b-hint">{MAC_LEVEL_WORDS.note(name)}</p>}
        </div>
      )}
    </>
  );
}

/** A row that opens a page or a view: its name, a value at its right when there is one, a chevron. */
function OpenRow({
  label,
  bs,
  value,
  changed = null,
  onOpen,
}: {
  label: string;
  bs: string;
  value: string | null;
  /** Who last changed what it opens, under its name. */
  changed?: string | null;
  onOpen: () => void;
}) {
  return (
    <div>
      <button type="button" className="b-open" data-bs={bs} onClick={onOpen}>
        <span className="b-open-body">
          <span className="b-row-main">
            <span>{label}</span>
            {changed && <small>{changed}</small>}
          </span>
          {value && (
            <span className="b-open-value">
              <span>{value}</span>
            </span>
          )}
        </span>
        <ChevronIcon />
      </button>
    </div>
  );
}
