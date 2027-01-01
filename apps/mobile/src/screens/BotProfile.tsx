import {
  MAX_MARKDOWN_NESTING,
  listedBots,
  ROOT_MEMORY,
  READ_SCOPE,
  formatModelRef,
  offersFastMode,
  parseModelRef,
  scopeSatisfied,
  sameStamp,
  type Bot,
  type ClawtrateState,
  type GatewayStamp,
  type InstructionFile,
  type MemoryEntry,
  type UsagePeriod,
} from "@clawtrate/core";
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import {
  Button as UIButton,
  Form,
  HStack,
  Host,
  Image as UIImage,
  RNHostView,
  Section as FormSection,
  Spacer,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  background,
  frame,
  ignoreSafeArea,
  listRowBackground,
  refreshable,
  scrollContentBackground,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { AccessibilityInfo, ScrollView, View } from "react-native";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "../components/ScreenFrame.tsx";
import {
  INSTRUCTION_NAMES,
  instructionFileLine,
  knowsHeading,
  remembersHeading,
} from "../../../../packages/ui/src/bots/file-words.ts";
import {
  ASK_FIRST_LABEL,
  ASK_FIRST_NEXT_RUN,
  ASK_FIRST_STOP,
  askFirstLine,
  EFFORT_LABEL,
  inARun,
  levelWord,
  neverAsksLine,
  ruleAsksLine,
  unusedLine,
} from "../../../../packages/ui/src/bots/words.ts";
import { botNotYet } from "../../../../packages/ui/src/bots/asks-not-yet.ts";
import {
  DECIDES_WORDS,
  decidesItself,
  decidesThere,
} from "../../../../packages/ui/src/bots/decides-itself.ts";
import { fullDate } from "../../../../packages/ui/src/format.ts";
import { useKeptRead, useKeyedRead, type Read } from "../../../../packages/ui/src/routines/read.ts";
import { botListStamp, editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { nestingOf } from "../../../../packages/ui/src/work/markdown-nesting.ts";
import { Markdown } from "../components/Markdown.tsx";
import {
  SharedSkills,
  SkillActions,
  SkillEditor,
  useSkillChanges,
} from "../components/ProfileSkills.tsx";
import { SKILLS_WORDS as W } from "../../../../packages/ui/src/settings/skills-words.ts";
import type { SourceChat } from "../../../../packages/ui/src/memory/source-chat.ts";
import { dismissSheet, showSheet } from "../system-sheet.ts";
import { PREVIEW_CONTEXT } from "../../../../packages/ui/src/memory/context-preview.ts";
import { ContextPreview } from "../components/ContextPreview.tsx";
import { profileDraftKey } from "../profile-drafts.ts";
import { memoryEdits } from "../../../../packages/ui/src/memory/memory-edits.ts";
import {
  noteMemoryChanged,
  useMemoryChanges,
} from "../../../../packages/ui/src/memory/memory-changes.ts";
import { memoryEditor, MemoryList } from "../components/MemoryList.tsx";
import { MEMORY_WORDS } from "../presentation/memory.ts";
import { folderWords } from "../../../../packages/ui/src/live.ts";
import {
  BACK_TO_MEMORY,
  noteTitle,
  USES_PROFILE,
  usesProfileLine,
} from "../../../../packages/ui/src/memory/memory-groups.ts";
import { ProfileEffort, type EffortSave } from "../components/ProfileEffort.tsx";
import { FormSwitch, Uncovered, useFormAlert, ValueRow, Words } from "../components/FormWords.tsx";
import { NotificationsRow } from "../components/NotificationsRow.tsx";
import { refusalWords } from "../presentation/composer.ts";
import { ProfileFastMode } from "../components/ProfileFastMode.tsx";
import { ProfileBotMessages } from "../components/ProfileBotMessages.tsx";
import { KNOWLEDGE } from "../../../../packages/ui/src/bots/knowledge-words.ts";
import { useEngineUpdate } from "../components/EngineUpdateSheet.tsx";
import { ProfileKnowledge } from "../components/ProfileKnowledge.tsx";
import { ProfileRules } from "../components/ProfileRules.tsx";
import {
  askOffer,
  hasAskRule,
  pageSummary,
  RULES_LABEL,
  rulesOffered,
} from "../../../../packages/ui/src/bots/rule-words.ts";
import {
  BOT_SETTINGS_SECTIONS,
  HOW_IT_WORKS,
  MORE_GROUP,
  PERSONALITY,
} from "../../../../packages/ui/src/bots/settings-sections.ts";
import { FIRST_RUN_WORDS } from "../../../../packages/ui/src/setup/first-run-words.ts";
import { ProfileIdentity } from "../components/ProfileIdentity.tsx";
import { useWhereItWorks } from "../components/WhereItWorks.tsx";
import { agentWord, WORKS_ON_WORDS } from "../../../../packages/ui/src/bots/works-on-words.ts";
import { BotJob } from "../components/BotJob.tsx";
import { ProfileTasks, type ProfileTaskActions } from "../components/ProfileTasks.tsx";
import { BackLayer, SwipeBack, type BackReveal } from "../components/SwipeBack.tsx";
import { BackButton } from "../components/Top.tsx";
import { Button, PageTitle, Txt } from "../components/ui.tsx";
import { useFoldedVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
import { sameRoutineGateway } from "../navigation.ts";
import {
  profileConnection,
  profileIssue,
  profileWords,
  type createProfileReader,
} from "../profile-read.ts";
import { agentNameOf, agentSkillWords, profileSkillRows } from "../engine-profile.ts";
import { useRuntime } from "../runtime.ts";
import { useMachine } from "../machine.ts";
import { notConnected } from "../presentation/gateway-state.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { BotModel } from "./TaskModel.tsx";
import { Usage, useUsageHistory } from "./Usage.tsx";
import { isMembers } from "../../../../packages/ui/src/access.ts";
import { readHistory } from "../usage-read.ts";
import { deviceTimeZone } from "../../../../packages/ui/src/usage/words.ts";
import { barBack } from "../presentation/vertical-bar.ts";

const IDLE_EFFORT: EffortSave = { busy: false, problem: null };
/** A queued read whose profile was hidden or left: it steps out, so the reads behind it go on. */
const HIDDEN = new Error("The bot profile isn't shown.");

type Readers = ReturnType<typeof createProfileReader>;
type Detail =
  | { kind: "instruction"; name: InstructionFile }
  /** `inMemories`: opened from the Memory page, which Back goes back to. */
  | { kind: "memory"; path: string; inMemories?: true }
  | { kind: "memories" }
  | { kind: "knowledge" }
  | { kind: "context" }
  | { kind: "skill"; key: string }
  | { kind: "botSkill"; key: string | null; description: string }
  | { kind: "rules" }
  | { kind: "model" };

const gap = S["space-3"];
const [INSTRUCTIONS, MEMORY, PERMISSIONS, MODEL, , ROUTINES] = BOT_SETTINGS_SECTIONS;

/**
 * React Native content as one row of the form. Sized to its content, React Native would lay it
 * out without the row's width, so a long line would run past the row: it takes the row's width
 * from SwiftUI instead, and gives the row the height it then needs.
 */
function Native({ children }: { children: ReactNode }) {
  const [height, setHeight] = useState<number | null>(null);
  return (
    <VStack modifiers={height === null ? [] : [frame({ height })]}>
      <RNHostView>
        <View onLayout={(event) => setHeight(Math.ceil(event.nativeEvent.layout.height))}>
          {children}
        </View>
      </RNHostView>
    </VStack>
  );
}

/** A row that opens a page of the profile, with the system's disclosure chevron. */
function OpenRow({
  name,
  detail,
  id,
  onPress,
}: {
  name: string;
  detail?: string;
  id?: string;
  onPress: () => void;
}) {
  const { c } = useTheme();
  return (
    <UIButton
      {...(id ? { testID: id } : {})}
      onPress={onPress}
      modifiers={[accessibilityLabel(detail ? `${name}, ${detail}` : name)]}
    >
      <HStack spacing={12}>
        <VStack alignment="leading" spacing={2}>
          <Words>{name}</Words>
          {detail ? (
            <Words color="text-muted" sub>
              {detail}
            </Words>
          ) : null}
        </VStack>
        <Spacer />
        <UIImage
          systemName="chevron.right"
          size={13}
          color={c["text-faint"]}
          modifiers={[accessibilityHidden()]}
        />
      </HStack>
    </UIButton>
  );
}

function RowProblem({
  text,
  retry,
  retryId,
}: {
  text: string;
  retry: () => void;
  retryId?: string | undefined;
}) {
  useFormAlert(text);
  return (
    <>
      <Words color="text-muted">{text}</Words>
      <UIButton {...(retryId ? { testID: retryId } : {})} label="Try again" onPress={retry} />
    </>
  );
}

/** A read's rows in the form, or its loading line, or its problem with Try again. */
function RowResult<T>({
  result,
  subject,
  retry,
  retryId,
  children,
}: {
  result: Read<T>;
  subject: string;
  retry: () => void;
  retryId?: string;
  children: (value: T) => ReactNode;
}) {
  if (result.status === "loading") return <Words color="text-muted">{`Loading ${subject}…`}</Words>;
  if (result.status === "error")
    return (
      <RowProblem text={profileIssue(result.error, subject)} retry={retry} retryId={retryId} />
    );
  return children(result.value);
}

/**
 * A switch of the bot's own on the engine, saved as it is turned, with its refusal under it. It is
 * the system's switch: a React Native switch hosted in a form row stopped taking presses once the
 * form redrew the rows around it, until the page was scrolled (#4412).
 */
function BotSwitch({
  id,
  label,
  line,
  on,
  off = false,
  shown,
  save,
}: {
  id: string;
  label: string;
  /** What it does, on or off. */
  line: string | ((on: boolean) => string);
  on: boolean;
  /** It can't be turned on: `line` says why. */
  off?: boolean;
  shown: ShownStamp | null;
  save: (on: boolean, stamp: GatewayStamp) => Promise<unknown>;
}) {
  const { client, redactExcerpt } = useRuntime();
  const [pending, setPending] = useState<boolean | null>(null);
  const [failure, setFailure] = useState<string>();
  useFormAlert(failure);
  const change = async (next: boolean) => {
    const now = client.store.get();
    if (!shown || !now.connection.canManage || pending !== null) return;
    setPending(next);
    setFailure(undefined);
    try {
      await save(next, editStamp(now, shown));
    } catch (error) {
      setFailure(refusalWords(error, redactExcerpt));
    } finally {
      setPending(null);
    }
  };
  const turned = pending ?? on;
  return (
    <FormSwitch
      id={id}
      label={label}
      line={failure ?? (typeof line === "string" ? line : line(turned))}
      on={turned}
      held={!shown || pending !== null || off}
      onSwitch={change}
    />
  );
}

function Header({
  title,
  back,
  onBack,
  active = true,
  inRail = false,
}: {
  title: string;
  back: string;
  onBack: () => void;
  active?: boolean;
  inRail?: boolean;
}) {
  if (useNavBar()) return <NavBar title={title} />;
  return (
    <ClockRow style={{ flexDirection: "row", alignItems: "center", padding: S["space-4"], gap }}>
      {!inRail && <BackButton label={back} onPress={onBack} />}
      <View style={{ flex: 1 }}>
        <Title text={title} active={active} fit />
      </View>
    </ClockRow>
  );
}

function Title({
  text,
  active,
  fit = false,
  lines,
}: {
  text: string;
  active: boolean;
  fit?: boolean;
  lines?: number;
}) {
  const heading = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (active && heading.current)
      AccessibilityInfo.sendAccessibilityEvent(heading.current, "focus");
  }, [active, text]);
  return (
    <View ref={heading} accessible accessibilityRole="header" accessibilityLabel={text}>
      {fit ? (
        <PageTitle size={TOUCH.bodyText}>{text}</PageTitle>
      ) : (
        <Txt size={TOUCH.bodyText} weight="strong" numberOfLines={lines}>
          {text}
        </Txt>
      )}
    </View>
  );
}

function Section({ name, children }: { name: string; children: ReactNode }) {
  return (
    <View style={{ gap: S["space-2"] }}>
      <Txt accessibilityRole="header" size={S["text-lg"]} weight="strong">
        {name}
      </Txt>
      {children}
    </View>
  );
}

function Problem({
  text,
  retry,
  retryId,
}: {
  text: string;
  retry: () => void;
  retryId?: string | undefined;
}) {
  return (
    <View style={{ gap: S["space-2"], alignItems: "flex-start" }}>
      <Txt accessibilityRole="alert" color="text-muted">
        {text}
      </Txt>
      <Button
        {...(retryId && { testID: retryId })}
        label="Try again"
        onPress={retry}
        style={{ minHeight: TOUCH.taskRow }}
      />
    </View>
  );
}

function Result<T>({
  result,
  subject,
  retry,
  retryId,
  children,
}: {
  result: Read<T>;
  subject: string;
  retry: () => void;
  retryId?: string;
  children: (value: T) => ReactNode;
}) {
  if (result.status === "loading") return <Txt color="text-muted">Loading {subject}…</Txt>;
  if (result.status === "error")
    return <Problem text={profileIssue(result.error, subject)} retry={retry} retryId={retryId} />;
  return children(result.value);
}

function Document({ text, markdown = false }: { text: string; markdown?: boolean }) {
  const [source, setSource] = useState(false);
  const preview = useMemo(
    () => markdown && !!text.trim() && nestingOf(text) <= MAX_MARKDOWN_NESTING,
    [markdown, text],
  );
  return (
    <>
      {preview && (
        <Button
          label={source ? "Preview" : "Source"}
          testID="profile-document-switch"
          onPress={() => setSource(!source)}
          small
        />
      )}
      {preview && !source ? (
        <View testID="profile-document">
          <Markdown text={text} filePreview />
        </View>
      ) : (
        <Txt selectable testID="profile-document">
          {text.trim() ? text : "This file is empty."}
        </Txt>
      )}
    </>
  );
}

type Props = {
  bot: Bot;
  state: ClawtrateState;
  stamp: GatewayStamp;
  /** The page it opens on, over the profile: Rules, from the chat after "Always allow". */
  opensOn?: "rules";
  left: number;
  rail?: boolean;
  reader: Readers;
  visible: boolean;
  backLabel?: string;
  onBack: () => void;
  onRoutines: () => void;
  onUsage: () => void;
  onFiles: () => void;
  /** Opens Delete bot… for this bot, by the name the profile shows. */
  onDelete: (name: string) => void;
  onChat?: (chat: SourceChat) => void;
  tasks?: ProfileTaskActions;
};

export function BotProfile({
  bot,
  state,
  stamp,
  opensOn,
  left,
  rail,
  reader,
  visible,
  backLabel,
  onBack,
  onRoutines,
  onUsage,
  onFiles,
  onDelete,
  onChat,
  tasks,
}: Props) {
  const runtime = useRuntime();
  const { client, drafts, redact, send, engine } = runtime;
  const machine = useMachine();
  const { c, scheme } = useTheme();
  const navBar = useNavBar();
  // On the folded Duo iOS draws the system bar's items in the vertical bar: the rail is there
  // either way, and the page keeps clear of it.
  const folded = useFoldedVerticalBar();
  const foldedBar = useFoldedVerticalBar(visible && !navBar);
  const [detail, setDetail] = useState<Detail | null>(
    opensOn === "rules" ? { kind: "rules" } : null,
  );
  const [reveal, setReveal] = useState<BackReveal | null>(null);
  const [noteReveal, setNoteReveal] = useState<BackReveal | null>(null);
  // The effort choices remount on each settings read. A save under way and its refusal outlive
  // that, and the read after a save never joins one that started before it landed (#1967). They
  // belong to the model they were for: another model's choices start closed.
  const [effortSave, setEffortSave] = useState<{ model: string | null; save: EffortSave }>({
    model: bot.model,
    save: IDLE_EFFORT,
  });
  const [effortSaves, setEffortSaves] = useState(0);
  const at = profileConnection(state, stamp, bot.id);
  const scope = at === null ? null : JSON.stringify([stamp.target, stamp.gatewayId, at, bot.id]);
  // The engine client refuses fast mode from the bot's model as the store holds it at that moment,
  // so the profile reloads for that model and the switch unmounts with the press: the refusal is
  // kept here for that model, on this connection, until the bot's model changes, whatever the read
  // after it finds, or a read of that model made after it finds that it offers fast mode. A rename
  // or a new picture is no change of model (#2243, #2264, #2293).
  const [fastRefused, setFastRefused] = useState<{
    scope: string | null;
    model: string | null;
    details: object;
  } | null>(null);
  // A change away from the refused model drops the refusal, so a change back doesn't bring it back.
  const [shownModel, setShownModel] = useState(bot.model);
  if (shownModel !== bot.model) {
    setShownModel(bot.model);
    if (fastRefused?.model === shownModel) setFastRefused(null);
  }
  // The native stack keeps the profile mounted under a page pushed over it: it asks the gateway
  // nothing there, nor once left, and a read waits until the profile is shown again (#1378).
  const shown = useRef(visible);
  const waiting = useRef(new Set<() => void>());
  useEffect(() => {
    shown.current = visible;
    if (visible) {
      for (const resume of waiting.current) resume();
      waiting.current.clear();
    }
    return () => {
      shown.current = false;
    };
  }, [visible]);
  const current = () => at !== null && profileConnection(client.store.get(), stamp, bot.id) === at;
  const ask = async <T,>(slot: string, load: () => Promise<T>, key = scope!): Promise<T> => {
    for (;;) {
      while (!shown.current) await new Promise<void>((resume) => waiting.current.add(resume));
      try {
        return await reader(slot, key, current, () =>
          shown.current ? load() : Promise.reject(HIDDEN),
        );
      } catch (error) {
        // Also a read this profile joined, from another profile that was hidden or left.
        if (error !== HIDDEN) throw error;
      }
    }
  };
  // Only the read itself says whether this engine grants usage. Ask for the shortest span.
  const [usage] = useKeyedRead(
    visible && engine && !runtime.sample && !isMembers(state.connection) ? scope : null,
    () =>
      ask("usage", async () => (await readHistory(send, stamp, "24h", deviceTimeZone())) !== null),
    send,
  );
  const [identity, retryIdentity] = useKeyedRead(scope, () =>
    ask("identity", () => client.refreshProfileBot(bot.id, stamp)),
  );
  // The bot's own effort, null for none: read again when it changes, here or on another device, so
  // the menu shows it and a choice is held to it (#1707). On another plan the same choice, such as
  // the agent's own, is another model.
  const own = state.accounts.bindings.find((each) => each.botId === bot.id);
  const ownEffort = own?.effort ?? null;
  const settingsKey =
    scope === null ? null : JSON.stringify([scope, bot.model, own?.account, ownEffort]);
  const [settings, retrySettings] = useKeyedRead(settingsKey, () =>
    ask(
      "settings",
      () => client.readProfileSettings(bot.id, stamp),
      JSON.stringify([settingsKey, effortSaves]),
    ),
  );
  const instructionsKey = scope === null ? null : JSON.stringify([scope, bot.instructionsRev ?? 0]);
  const [readAgents, retryAgents] = useKeyedRead(instructionsKey, () =>
    ask(
      "agents",
      () => client.readProfileInstruction(bot.id, stamp, "AGENTS.md"),
      instructionsKey!,
    ),
  );
  const [readSoul, retrySoul] = useKeyedRead(instructionsKey, () =>
    ask("soul", () => client.readProfileInstruction(bot.id, stamp, "SOUL.md"), instructionsKey!),
  );
  // An open file keeps its place while it is read again.
  const agents = useKeptRead(readAgents, scope);
  const soul = useKeptRead(readSoul, scope);
  const [memory, retryMemory] = useKeyedRead(scope, () =>
    ask("memory", () => send({ type: "listMemory", botId: bot.id })),
  );
  const [roots, retryRoots] = useKeyedRead(scope, () =>
    ask("roots", () =>
      Promise.all(
        ROOT_MEMORY.map(async (path) => {
          try {
            const file = await send({ type: "readMemory", botId: bot.id, path });
            return { path, file, error: false } as const;
          } catch {
            return { path, file: null, error: true } as const;
          }
        }),
      ),
    ),
  );
  const asksFirst = engine && bot.permissions === "ask";
  const running = (state.tasksByBot[bot.id] ?? [])
    .filter((task) => task.status === "running")
    .map((task) => task.key)
    .sort();
  const [runs, setRuns] = useState({ running, ended: 0 });
  if (runs.running.length !== running.length || runs.running.some((key, i) => running[i] !== key)) {
    const ended = runs.running.some((key) => !running.includes(key));
    setRuns({ running, ended: runs.ended + (ended ? 1 : 0) });
  }
  const [skillSaves, setSkillSaves] = useState(0);
  const skillsKey =
    scope === null
      ? null
      : JSON.stringify([scope, bot.createdAt, skillSaves, state.connection.library, bot.worksOn]);
  const libraryKey = engine && state.connection.library ? skillsKey : null;
  const [library, retryLibrary] = useKeyedRead(libraryKey, () =>
    ask("skill-library", () => send({ type: "listSharedSkills" }), libraryKey!),
  );
  const folderKey =
    libraryKey === null
      ? skillsKey
      : JSON.stringify([libraryKey, bot.commandsRev, bot.filesRev, runs.ended]);
  const [readSkills, retryFolder] = useKeyedRead(folderKey, () =>
    ask(
      "skills",
      async () => {
        if (libraryKey === null) return client.readProfileSkills(bot.id, stamp);
        return send({ type: "listBotSkills", botId: bot.id });
      },
      folderKey!,
    ),
  );
  // A run can install shared copies. Keep the open editor usable while its folder is read again.
  const [seen, setSeen] = useState({ skillsKey, read: readSkills });
  if (readSkills.status === "ready" && seen.read !== readSkills)
    setSeen({ skillsKey, read: readSkills });
  const folder =
    readSkills.status === "loading" && seen.skillsKey === skillsKey ? seen.read : readSkills;
  const listed = folder.status === "ready" && library.status === "ready" ? library.value : null;
  const skills = useMemo(() => {
    if (folder.status !== "ready") return folder;
    if ("rows" in folder.value)
      return { status: "ready" as const, value: { ...folder.value, own: [] } };
    if (library.status === "loading") return library;
    return {
      status: "ready" as const,
      value: {
        rows: profileSkillRows(folder.value, listed, bot.id),
        truncated: false,
        own: folder.value.own.filter((each) => !each.shared),
      },
    };
  }, [folder, library, listed, bot.id]);
  const retrySkills = () => {
    retryLibrary();
    retryFolder();
  };
  // As on the Mac, looked at again as a run starts or ends, as the agent lists its skills anew, and
  // as a skill's page opens.
  const unusedKey =
    asksFirst && scope !== null
      ? JSON.stringify([
          scope,
          own?.provider,
          bot.commandsRev,
          running,
          skillSaves,
          detail?.kind === "skill" || detail?.kind === "botSkill",
        ])
      : null;
  const [unused, retryUnused] = useKeyedRead(unusedKey, () =>
    ask("unused-skills", () => send({ type: "listUnusedSkills", botId: bot.id }), unusedKey!),
  );
  // The line stays while they are looked at again, and a look that fails says nothing.
  const [unusedSeen, setUnusedSeen] = useState({ scope, read: unused });
  if (unused.status !== "loading" && unusedSeen.read !== unused)
    setUnusedSeen({ scope, read: unused });
  const unusedNames =
    asksFirst && unusedSeen.scope === scope && unusedSeen.read.status === "ready"
      ? unusedSeen.read.value.names
      : [];
  // Read again after each change, made here, by a run or on another device, so the page shows the
  // engine's items and sources.
  const memorySaves = JSON.stringify([
    useMemoryChanges(runtime),
    bot.filesRev,
    state.connection.profileRev,
  ]);
  const itemsKey = engine && scope !== null ? JSON.stringify([scope, memorySaves]) : null;
  const [memoryItems, retryMemoryItems] = useKeyedRead(itemsKey, () =>
    ask(
      "memory-items",
      () => send({ type: "listMemoryItems", botId: bot.id }).then((list) => list.items),
      itemsKey!,
    ),
  );
  // Sample data and an engine before memory items keep the memory files.
  const withItems = engine && memoryItems.status !== "error";
  // The page keeps its items while it reads them again after a change, so it doesn't blink.
  const [kept, setKept] = useState<{ scope: string; items: MemoryEntry[] } | null>(null);
  if (memoryItems.status === "ready" && scope !== null && kept?.items !== memoryItems.value)
    setKept({ scope, items: memoryItems.value });
  const pageItems =
    memoryItems.status === "ready"
      ? memoryItems.value
      : kept?.scope === scope && memoryItems.status === "loading"
        ? kept.items
        : null;

  const memoryPath = detail?.kind === "memory" ? detail.path : null;
  const isRoot = ROOT_MEMORY.some((path) => path === memoryPath);
  // As on the Mac, a Markdown memory file or note opens formatted, with its source a switch away.
  const markdownMemory = /\.md$/i.test(memoryPath ?? "");
  const root = roots.status === "ready" && roots.value.find((row) => row.path === memoryPath);
  const noteKey =
    scope !== null && memoryPath !== null && !isRoot ? JSON.stringify([scope, memoryPath]) : null;
  const [note, retryNote] = useKeyedRead(noteKey, () =>
    ask("note", () => send({ type: "readMemory", botId: bot.id, path: memoryPath! }), noteKey!),
  );
  const skill =
    detail?.kind === "skill" && skills.status === "ready"
      ? skills.value.rows.find((row) => row.key === detail.key)
      : null;
  const skillKey =
    scope !== null && skill && (skill.path || skill.hasCard)
      ? JSON.stringify([scope, skill.key, skill.path, skill.hasCard])
      : null;
  const [card, retryCard] = useKeyedRead(skillKey, () =>
    ask(
      "skill-card",
      () =>
        skill!.hasCard
          ? client.readProfileSkillCard(bot.id, stamp, skill!.key)
          : client.readProfileSkillFile(bot.id, stamp, skill!.path!),
      skillKey!,
    ),
  );

  const loading = [
    identity,
    settings,
    agents,
    soul,
    memory,
    roots,
    skills,
    ...(engine ? [memoryItems] : []),
  ].some((read) => read.status === "loading");
  // The job's own read is keyed by it: a pull to refresh reads the job again too.
  const [jobReads, setJobReads] = useState(0);
  const refresh = () => {
    if (at === null || loading) return;
    setJobReads((n) => n + 1);
    for (const retry of [
      retryIdentity,
      retrySettings,
      retryAgents,
      retrySoul,
      retryMemory,
      retryRoots,
      retrySkills,
      retryUnused,
      ...(engine ? [retryMemoryItems] : []),
    ])
      retry();
  };
  const clean = (text: string, cut = false) => profileWords({ text, cut }, runtime);
  const cleanValue = (value: Parameters<typeof profileWords>[0]) => profileWords(value, runtime);
  const name = clean(bot.name, bot.cut?.includes("name"));
  const label = bot.theme ? clean(bot.theme, bot.cut?.includes("theme")) : null;

  const connection = state.connection;
  const roster = botListStamp(connection, state.discovery);
  // The engine's scopes are its own, not the gateway's: every device it lets in reads.
  const jobScope =
    roster &&
    instructionsKey !== null &&
    (connection.engine === true || scopeSatisfied(connection.scopes, READ_SCOPE))
      ? JSON.stringify([instructionsKey, jobReads])
      : null;
  // The unsent picture belongs to this profile visit. A new socket must still confirm
  // admin access and read the bot list before the editor can send anything.
  const keepEditor =
    visible &&
    detail === null &&
    sameRoutineGateway(stamp, connection) &&
    (connection.status === "reconnecting" ||
      connection.status === "connecting" ||
      (connection.status === "connected" && connection.canManage));
  const agent = state.accounts.bindings.find((each) => each.botId === bot.id)?.provider ?? null;
  const offer = askOffer(bot, agent, state.connection.askFirst);
  // On an agent that decides by itself when it asks, a row says so in the switch's place.
  const decides =
    agent !== null && decidesItself(state.engineAgents, agent) ? agentWord(agent) : null;
  const notYet = bot ? botNotYet(state, { ...bot, name }) : null;
  const identityStamp =
    visible && detail === null && scope !== null && connection.canManage ? roster : null;
  const configuredModel =
    settings.status === "ready" && settings.value.hasOwnModel && !settings.value.model.cut
      ? parseModelRef(settings.value.model.text)
      : null;
  // agents.list can omit the account suffix config.get keeps for the same model. On the engine a
  // bot names its model by its id alone, and its agent's default is a model whose effort it sets.
  const effortModel = engine
    ? settings.status === "ready" && !settings.value.model.cut
      ? parseModelRef(settings.value.model.text)
      : null
    : configuredModel &&
        !bot.cut?.includes("model") &&
        (!bot.model ||
          bot.model === formatModelRef(configuredModel) ||
          bot.model === `${configuredModel.provider}/${configuredModel.model}`)
      ? configuredModel
      : null;
  const profileModel =
    effortModel ??
    parseModelRef(
      bot.model ??
        (settings.status === "ready" && !settings.value.model.cut
          ? settings.value.model.text
          : null),
    );
  const modelKey = settingsKey && profileModel ? JSON.stringify([settingsKey, profileModel]) : null;
  const [details, retryDetails] = useKeyedRead(modelKey, () =>
    ask("profile-model", () => client.readProfileModel(bot.id, stamp, profileModel!), modelKey!),
  );
  const configured = bot.model
    ? { text: bot.model, cut: bot.cut?.includes("model") ?? false }
    : settings.status === "ready"
      ? settings.value.model
      : null;
  const model = details.status === "ready" ? details.value?.name?.trim() : null;
  const namedModel = model ? clean(model) : null;
  // On the engine a model that reports no effort has no row for it at all.
  const noEffort = engine && details.status === "ready" && !details.value?.levels.length;
  const modelName =
    namedModel ??
    (configured?.text
      ? clean(parseModelRef(configured.text)?.model ?? configured.text, configured.cut)
      : "Not reported");
  const renameWarning = state.botNames?.find(
    (line) =>
      line.botId === bot.id &&
      line.whose === "person" &&
      ((line.status === "renamed" && line.to === bot.name) ||
        (line.status === "failed" && line.from === bot.name)) &&
      sameStamp(line.stamp, stamp),
  )?.error;
  const instruction = (file: InstructionFile) => (file === "AGENTS.md" ? agents : soul);
  const retryInstruction = (file: InstructionFile) =>
    file === "AGENTS.md" ? retryAgents : retrySoul;
  const inMemories =
    detail?.kind === "context" || (detail?.kind === "memory" && detail.inMemories === true);
  const backFromSkill = useRef<() => void>(null);
  const update = useEngineUpdate(connection);
  const updateForSkills = `Update Clawtrate on ${update.computer} to change skills.`;
  const skillReason =
    at === null
      ? notConnected(machine)
      : !connection.canManage
        ? "This device has read-only access to this bot's skills."
        : !connection.library
          ? updateForSkills
          : skills.status === "error" || (skills.status === "ready" && !listed)
            ? "Couldn't load this bot's skills."
            : null;
  const draftKey = profileDraftKey(stamp, bot);
  const skillChanges = useSkillChanges(
    bot,
    draftKey,
    detail ?? listed,
    visible && !skillReason && listed && (detail === null || detail.kind === "botSkill")
      ? roster
      : null,
    () => setSkillSaves((n) => n + 1),
  );
  const finishSkill = () => {
    skillChanges.clear();
    setDetail(null);
  };
  const close = () =>
    detail?.kind === "botSkill"
      ? backFromSkill.current?.()
      : detail
        ? setDetail(inMemories ? { kind: "memories" } : null)
        : onBack();
  const detailBack = inMemories ? BACK_TO_MEMORY : "Back to profile";
  const rootName = (path: string) =>
    path === "USER.md" ? knowsHeading(name) : remembersHeading(name);
  const detailTitle =
    detail?.kind === "botSkill"
      ? detail.key === null
        ? W.fresh
        : clean(detail.key)
      : detail?.kind === "skill"
        ? skill
          ? cleanValue(skill.name)
          : "Skill"
        : detail?.kind === "memories"
          ? MEMORY_WORDS.title
          : detail?.kind === "context"
            ? PREVIEW_CONTEXT
            : detail?.kind === "memory"
              ? isRoot
                ? rootName(detail.path)
                : clean(inMemories ? noteTitle(detail.path) : detail.path)
              : detail?.kind === "rules"
                ? RULES_LABEL
                : detail?.kind === "model"
                  ? MODEL
                  : detail?.kind === "knowledge"
                    ? KNOWLEDGE
                    : detail && INSTRUCTION_NAMES[detail.name];
  const usesProfile = bot.usesProfile !== false;
  const memoriesPage = detail?.kind === "memories";
  // Keep Memory mounted under its pages so Back finds the list and draft where they were left.
  const memoriesShown = memoriesPage || inMemories;
  const { createdAt } = bot;
  const editor = useMemo(
    () =>
      memoriesShown
        ? memoryEditor({ client, drafts, redact }, draftKey, { id: bot.id, createdAt })
        : undefined,
    [bot.id, client, createdAt, draftKey, drafts, memoriesShown, redact],
  );
  const rootShown =
    roots.status !== "ready" || roots.value.some(({ file, error }) => error || file?.hash);
  const content = { padding: S["space-4"], paddingBottom: S["space-8"], gap: S["space-4"] };
  const backTo = backLabel ?? `Back to ${name}'s tasks`;
  const offline = at === null;
  const surface = listRowBackground(c["bg-bubble"]);
  const bare = listRowBackground("transparent");
  const titled = (title: string) => ({
    header: (
      <Words sub color="text-muted" testID={`profile-section-${title}`}>
        {title}
      </Words>
    ),
    modifiers: [surface],
  });
  const whereItWorks = useWhereItWorks(bot, state, titled(WORKS_ON_WORDS.group));
  const fastRefusedNow =
    fastRefused?.scope === scope &&
    fastRefused.model === bot.model &&
    !(
      details.status === "ready" &&
      details !== fastRefused.details &&
      offersFastMode(details.value)
    );
  const fastShown =
    settings.status === "ready" &&
    // Offered unless the model says it has no fast mode: unknown, or still being read, it is.
    (fastRefusedNow || offersFastMode(details.status === "ready" ? details.value : null));
  const [jobEdit, setJobEdit] = useState<"saving" | "changed" | null>(null);
  const owner = useRef({});
  useEffect(() => () => dismissSheet(owner.current), [visible, scope, detail]);
  const openMemories = () => {
    if (jobEdit === "saving") return;
    const open = () => {
      setDetail({ kind: "memories" });
      // The Mac or the bot may have saved something since the profile was read.
      retryMemoryItems();
    };
    if (!jobEdit) return open();
    showSheet(
      owner.current,
      {
        title: "Discard changes?",
        message: "Your changes to this bot's job haven't been saved.",
        options: ["Discard", "Keep editing"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
        userInterfaceStyle: scheme,
      },
      (choice) => {
        if (choice === 0) open();
      },
    );
  };
  const memoryList = memoriesShown && (
    <Host style={{ flex: 1 }} colorScheme={scheme}>
      <MemoryList
        key={draftKey}
        held={editor}
        items={pageItems}
        visible={visible && memoriesPage}
        current={current}
        onChat={onChat}
        problem={
          offline
            ? notConnected(machine)
            : memoryItems.status === "error"
              ? profileIssue(memoryItems.error, "memories")
              : null
        }
        retry={offline ? undefined : retryMemoryItems}
        bot={{
          name,
          usesProfile,
          missingFolder: folderWords(bot),
          files: memory.status === "ready" ? memory.value.files : [],
          preview: () => setDetail({ kind: "context" }),
          open: (path) => setDetail({ kind: "memory", path, inMemories: true }),
        }}
        canEdit={connection.canManage && roster !== null}
        inRail={foldedBar || left > 0}
        state={state}
        runtime={runtime}
        edits={memoryEdits(
          (command) => {
            if (!roster) throw new Error("The bot profile's connection changed.");
            editStamp(client.store.get(), roster);
            return send(command);
          },
          bot.id,
          connection,
        )}
      />
    </Host>
  );
  return (
    <View style={{ flex: 1 }}>
      {foldedBar && <VerticalBar actions={[barBack(detail ? detailBack : backTo, close)]} />}
      <BackLayer shown={detail === null} reveal={detail ? reveal : null}>
        <ScreenFrame
          top={!navBar}
          rail={rail || folded}
          pane={left > 0 ? "detail" : undefined}
          style={{ flex: 1, backgroundColor: c.bg }}
          testID="bot-profile"
        >
          {navBar ? (
            <NavBar
              title={detail && detailTitle ? detailTitle : "Profile"}
              inner={
                detail
                  ? { back: inMemories ? MEMORY_WORDS.title : "Profile", onBack: close }
                  : undefined
              }
            />
          ) : (
            <Header
              title="Profile"
              back={backTo}
              onBack={onBack}
              inRail={foldedBar}
              active={visible && detail === null}
            />
          )}
          <Uncovered.Provider value={visible && detail === null}>
            <Host style={{ flex: 1 }} colorScheme={scheme}>
              <Form
                modifiers={[
                  scrollContentBackground("hidden"),
                  background(c.bg),
                  tint(c.accent),
                  refreshable(async () => refresh()),
                  // A page on the rail already sits clear of the vertical bar; its inset would narrow
                  // the form again.
                  ...(foldedBar || left > 0
                    ? [ignoreSafeArea({ regions: "container", edges: "horizontal" })]
                    : []),
                ]}
              >
                <FormSection modifiers={[bare]}>
                  <Native>
                    <View style={{ gap: S["space-2"], alignItems: "flex-start" }}>
                      <ProfileIdentity
                        key={
                          keepEditor
                            ? JSON.stringify([stamp.target, stamp.gatewayId, bot.id])
                            : null
                        }
                        bot={bot}
                        name={name}
                        label={label}
                        shown={identityStamp}
                      />
                      {scope && renameWarning && (
                        <Txt accessibilityRole="alert" testID="profile-rename-warning">
                          {clean(renameWarning)}
                        </Txt>
                      )}
                      {identity.status === "error" && (
                        <Problem
                          text={profileIssue(identity.error, "bot details")}
                          retry={retryIdentity}
                        />
                      )}
                    </View>
                  </Native>
                </FormSection>
                {tasks && (
                  <FormSection modifiers={[bare]}>
                    <Native>
                      <ProfileTasks bot={bot} state={state} {...tasks} />
                    </Native>
                  </FormSection>
                )}
                <FormSection modifiers={[surface]}>
                  <OpenRow name="Files" onPress={onFiles} id="profile-files" />
                </FormSection>
                <FormSection {...titled(INSTRUCTIONS)}>
                  {/* Mounted whether or not the profile is connected, so an unsent job outlives a
                    reconnect. */}
                  <Native>
                    <BotJob
                      key={JSON.stringify([stamp.target, stamp.gatewayId, bot.id])}
                      active={visible && detail === null}
                      bot={bot}
                      connection={state.connection}
                      scope={jobScope}
                      onEdit={setJobEdit}
                      onPersonality={() => setDetail({ kind: "instruction", name: "SOUL.md" })}
                      onSaved={() => {
                        retryAgents();
                        retrySoul();
                      }}
                      load={() =>
                        ask(
                          "job",
                          async () => {
                            const result = await send({ type: "readBotJob", botId: bot.id });
                            if (!sameStamp(stamp, result.stamp))
                              throw new Error("The bot profile's connection changed.");
                            return result;
                          },
                          jobScope!,
                        )
                      }
                    />
                    {offline && <Txt color="text-muted">{notConnected(machine)}</Txt>}
                  </Native>
                  {!offline &&
                    (
                      [
                        ["AGENTS.md", HOW_IT_WORKS],
                        ["SOUL.md", PERSONALITY],
                      ] as const
                    ).map(([file, fileName]) => (
                      <RowResult
                        key={file}
                        result={instruction(file)}
                        subject={fileName.toLowerCase()}
                        retry={retryInstruction(file)}
                      >
                        {(value) =>
                          value === null ? (
                            <Words color="text-muted">{`${fileName} isn't written.`}</Words>
                          ) : (
                            <OpenRow
                              id={`profile-${file}`}
                              name={fileName}
                              onPress={() => setDetail({ kind: "instruction", name: file })}
                            />
                          )
                        }
                      </RowResult>
                    ))}
                </FormSection>
                {!offline && (
                  <FormSection {...titled(MEMORY)}>
                    {withItems ? (
                      <>
                        <RowResult result={memoryItems} subject="memories" retry={retryMemoryItems}>
                          {(items) => {
                            const count = items.filter(
                              (item) => usesProfile || item.scope !== "personal",
                            ).length;
                            return (
                              <OpenRow
                                id="profile-memories"
                                name={remembersHeading(name)}
                                detail={count ? MEMORY_WORDS.count(count) : MEMORY_WORDS.nothing}
                                onPress={openMemories}
                              />
                            );
                          }}
                        </RowResult>
                        <BotSwitch
                          key={bot.id}
                          id="bot-uses-profile"
                          label={USES_PROFILE}
                          line={usesProfileLine(name)}
                          on={usesProfile}
                          shown={identityStamp}
                          save={(on, stamp) =>
                            send({ type: "setBotUsesProfile", botId: bot.id, on, stamp })
                          }
                        />
                      </>
                    ) : (
                      <>
                        <RowResult result={roots} subject="memory files" retry={retryRoots}>
                          {(files) =>
                            files.map(({ path, file, error }) =>
                              error ? (
                                <RowProblem
                                  key={path}
                                  text={`Couldn't load ${rootName(path).replace("What", "what")}.`}
                                  retry={retryRoots}
                                />
                              ) : file?.hash ? (
                                <OpenRow
                                  key={path}
                                  id={`profile-${path}`}
                                  name={rootName(path)}
                                  detail={fullDate(file.modifiedAt)}
                                  onPress={() => setDetail({ kind: "memory", path })}
                                />
                              ) : null,
                            )
                          }
                        </RowResult>
                        <RowResult result={memory} subject="notes" retry={retryMemory}>
                          {(list) => (
                            <>
                              {list.notesError && (
                                <RowProblem
                                  text={profileIssue(list.notesError, "notes")}
                                  retry={retryMemory}
                                />
                              )}
                              {/* A memory file's row already says what it holds: one line, not two. */}
                              {!list.notesError && list.files.length === 0 && !rootShown && (
                                <Words color="text-muted">No notes yet</Words>
                              )}
                              {list.files.map(({ path, modifiedAt }) => (
                                <OpenRow
                                  key={path}
                                  name={clean(path)}
                                  detail={fullDate(modifiedAt)}
                                  onPress={() => setDetail({ kind: "memory", path })}
                                />
                              ))}
                              {list.truncated && (
                                <Words color="text-muted">
                                  Some notes couldn't fit in this list.
                                </Words>
                              )}
                            </>
                          )}
                        </RowResult>
                      </>
                    )}
                  </FormSection>
                )}
                {engine && !offline && (
                  <FormSection modifiers={[surface]}>
                    <OpenRow
                      id="profile-knowledge"
                      name={KNOWLEDGE}
                      onPress={() => setDetail({ kind: "knowledge" })}
                    />
                  </FormSection>
                )}
                {engine && (
                  <FormSection {...titled(PERMISSIONS)}>
                    {decides !== null ? (
                      <VStack alignment="leading" spacing={2}>
                        <Words>{ASK_FIRST_LABEL}</Words>
                        <Words sub color="text-muted" testID="bot-decides-itself">
                          {DECIDES_WORDS.row(decides)}
                        </Words>
                      </VStack>
                    ) : (
                      <BotSwitch
                        key={bot.id}
                        id="bot-ask-first"
                        label={ASK_FIRST_LABEL}
                        line={
                          notYet ??
                          ((on) => {
                            const off = hasAskRule(bot) ? ruleAsksLine(name) : neverAsksLine(name);
                            return [
                              on ? askFirstLine(name, agent) : off,
                              ASK_FIRST_NEXT_RUN,
                              ...(inARun(state.tasksByBot[bot.id] ?? []) ? [ASK_FIRST_STOP] : []),
                            ].join(" ");
                          })
                        }
                        off={notYet !== null && bot.permissions !== "ask"}
                        on={bot.permissions === "ask"}
                        shown={identityStamp}
                        save={(on, stamp) =>
                          send({
                            type: "setBotPermissions",
                            botId: bot.id,
                            permissions: on ? "ask" : "full",
                            stamp,
                          })
                        }
                      />
                    )}
                    {!offline &&
                      (rulesOffered(bot, agent) ||
                        bot.askFirst !== undefined ||
                        (offer?.tools.length ?? 0) > 0) && (
                        <OpenRow
                          id="profile-rules"
                          name={RULES_LABEL}
                          detail={pageSummary(bot, offer?.held)}
                          onPress={() => setDetail({ kind: "rules" })}
                        />
                      )}
                  </FormSection>
                )}
                {whereItWorks.section}
                <FormSection {...titled(MODEL)}>
                  {whereItWorks.runsOn}
                  {/* Whoever may change bots changes its model here, as in its settings on the Mac;
                      for anyone else it is a fact. */}
                  {engine && identityStamp ? (
                    <UIButton
                      testID="profile-model"
                      onPress={() => setDetail({ kind: "model" })}
                      modifiers={[accessibilityLabel(`Model, ${modelName}`)]}
                    >
                      <HStack spacing={12}>
                        <ValueRow
                          name="Model"
                          value={modelName}
                          nameId="profile-model-label"
                          valueId="profile-model-value"
                        />
                        <UIImage
                          systemName="chevron.right"
                          size={13}
                          color={c["text-faint"]}
                          modifiers={[accessibilityHidden()]}
                        />
                      </HStack>
                    </UIButton>
                  ) : (
                    <ValueRow
                      name="Model"
                      value={modelName}
                      nameId="profile-model-label"
                      valueId="profile-model-value"
                    />
                  )}
                  {!noEffort && (offline || settings.status !== "ready") && (
                    <ValueRow name={EFFORT_LABEL} />
                  )}
                  {!noEffort && !offline && (
                    <RowResult
                      result={settings}
                      subject="effort"
                      retry={retrySettings}
                      retryId="profile-effort-retry"
                    >
                      {(value) => {
                        const level = value.effort.text
                          ? levelWord(cleanValue(value.effort))
                          : "Not reported";
                        return identityStamp && effortModel ? (
                          <ProfileEffort
                            key={JSON.stringify([settingsKey, effortModel])}
                            bot={bot}
                            shown={identityStamp}
                            model={effortModel}
                            effort={value.effort.cut ? null : value.effort.text}
                            shownEffort={ownEffort}
                            value={level}
                            levels={
                              details.status === "ready"
                                ? {
                                    status: "ready",
                                    value: [...new Set(details.value?.levels)],
                                  }
                                : details
                            }
                            retry={retryDetails}
                            save={effortSave.model === bot.model ? effortSave.save : IDLE_EFFORT}
                            setSave={(save) => setEffortSave({ model: bot.model, save })}
                            reread={() => {
                              setEffortSaves((n) => n + 1);
                              retrySettings();
                            }}
                          />
                        ) : (
                          <ValueRow
                            name={EFFORT_LABEL}
                            value={level}
                            valueId="profile-effort-value"
                          />
                        );
                      }}
                    </RowResult>
                  )}
                  {settings.status === "ready" && fastShown && (
                    <ProfileFastMode
                      key={settingsKey}
                      botId={bot.id}
                      modelName={namedModel}
                      shown={
                        modelKey !== null && details.status === "loading" ? null : identityStamp
                      }
                      // On the engine the switch follows the bot as the state holds it, so a change
                      // on another device shows, with no read again under a press.
                      setting={
                        engine && own
                          ? { ...settings.value, fast: own.fast ?? null }
                          : settings.value
                      }
                      model={details.status === "ready" ? details.value : null}
                      refused={fastRefusedNow}
                      onModel={
                        engine && identityStamp ? () => setDetail({ kind: "model" }) : undefined
                      }
                      onRefused={() =>
                        setFastRefused({
                          scope,
                          model:
                            client.store.get().bots.find((each) => each.id === bot.id)?.model ??
                            null,
                          details,
                        })
                      }
                    />
                  )}
                </FormSection>
                {runtime.push && (
                  <NotificationsRow
                    key={bot.id}
                    botId={bot.id}
                    push={runtime.push}
                    supported={connection.pushOffUntil === true}
                  />
                )}
                {/* One row that carries the section's name, so no label above it (standard.md, 14). */}
                <FormSection modifiers={[surface]}>
                  <OpenRow name={ROUTINES} onPress={onRoutines} id="profile-routines" />
                </FormSection>
                <FormSection {...titled(MORE_GROUP)}>
                  {engine && (
                    <Native>
                      <ProfileBotMessages
                        key={`bot-messages-${bot.id}`}
                        bot={bot}
                        // The bots the lists show (F-562), by the same rule.
                        others={listedBots(state).filter((each) => each.id !== bot.id)}
                        shown={identityStamp}
                      />
                    </Native>
                  )}
                  {(!engine || (usage.status === "ready" && usage.value)) && (
                    <OpenRow name="Usage" onPress={onUsage} id="profile-usage" />
                  )}
                </FormSection>
                {(engine || !offline) && (
                  <FormSection {...titled("Skills")}>
                    {engine && skillReason && skills.status !== "error" && (
                      <Words color="text-muted">{skillReason}</Words>
                    )}
                    {engine && skillReason === updateForSkills && update.open && (
                      <UIButton
                        testID="profile-skills-update"
                        label={FIRST_RUN_WORDS.update}
                        modifiers={[accessibilityLabel(update.spoken)]}
                        onPress={update.open}
                      />
                    )}
                    {engine && connection.library && skills.status === "ready" && !listed && (
                      <UIButton label={W.again} onPress={retrySkills} />
                    )}
                    {!offline && (
                      <RowResult result={skills} subject="skills" retry={retrySkills}>
                        {({ rows, truncated }) => (
                          <>
                            {rows.length === 0 && <Words color="text-muted">No skills</Words>}
                            {rows.map((row) => {
                              const title = cleanValue(row.name);
                              const description = cleanValue(row.description);
                              const status = engine
                                ? row.shared
                                  ? W.shared
                                  : null
                                : row.enabled === null
                                  ? "Status unavailable"
                                  : row.enabled
                                    ? "On"
                                    : "Off";
                              const unusedNote = unusedNames.includes(row.key)
                                ? unusedLine(name)
                                : null;
                              return (
                                <OpenRow
                                  key={row.key}
                                  name={title}
                                  detail={[status, description, unusedNote]
                                    .filter(Boolean)
                                    .join(" · ")}
                                  id={`profile-skill-${row.key}`}
                                  onPress={() => {
                                    if (
                                      engine &&
                                      connection.library &&
                                      row.hasCard &&
                                      !row.shared
                                    ) {
                                      skillChanges.clear();
                                      setDetail({ kind: "botSkill", key: row.key, description });
                                    } else setDetail({ kind: "skill", key: row.key });
                                  }}
                                />
                              );
                            })}
                            {truncated && (
                              <Words color="text-muted">
                                Some skills couldn't fit in this list.
                              </Words>
                            )}
                          </>
                        )}
                      </RowResult>
                    )}
                    {engine && !skillReason && listed && (
                      <SkillActions
                        changes={skillChanges}
                        clean={clean}
                        open={(key) => {
                          if (skillChanges.held) return;
                          skillChanges.clear();
                          setDetail({ kind: "botSkill", key, description: "" });
                        }}
                      />
                    )}
                  </FormSection>
                )}
                {listed && listed.shared.length > 0 && (
                  <FormSection {...titled("Shared skills")}>
                    <SharedSkills
                      bot={bot}
                      name={name}
                      library={listed}
                      standings={
                        folder.status === "ready" && "standings" in folder.value
                          ? folder.value.standings
                          : undefined
                      }
                      changes={skillChanges}
                      clean={clean}
                    />
                  </FormSection>
                )}
                {engine && !offline && connection.canManage && (
                  <FormSection modifiers={[surface]}>
                    <UIButton
                      testID="profile-delete"
                      label="Delete bot…"
                      role="destructive"
                      onPress={() => onDelete(name)}
                    />
                  </FormSection>
                )}
              </Form>
            </Host>
          </Uncovered.Provider>
          {whereItWorks.sheet}
        </ScreenFrame>
      </BackLayer>
      {memoriesShown && (
        <BackLayer shown={!inMemories} reveal={inMemories ? noteReveal : null}>
          <SwipeBack
            page="memories"
            left={left}
            onBack={inMemories ? undefined : close}
            onPreview={setReveal}
          >
            <ScreenFrame
              top={!navBar}
              rail={rail || folded}
              pane={left > 0 ? "detail" : undefined}
              style={{ flex: 1, backgroundColor: c.bg }}
              testID="profile-detail"
            >
              <ScreenScrollHeader bodyID="profile-detail-body">
                {!foldedBar && !navBar && (
                  <ClockRow style={{ padding: gap, alignItems: "flex-start" }}>
                    <BackButton label="Back to profile" onPress={close} />
                  </ClockRow>
                )}
                {!navBar && (
                  <ClockRow
                    style={{ paddingHorizontal: S["space-4"], paddingBottom: S["space-3"] }}
                  >
                    <Title text={MEMORY_WORDS.title} active={visible && !inMemories} lines={3} />
                  </ClockRow>
                )}
              </ScreenScrollHeader>
              {memoryList}
            </ScreenFrame>
          </SwipeBack>
        </BackLayer>
      )}
      {detail && detailTitle && !memoriesPage && (
        <SwipeBack
          page={detail.kind}
          left={left}
          onBack={close}
          onPreview={inMemories ? setNoteReveal : setReveal}
        >
          <ScreenFrame
            top={!navBar}
            rail={rail || folded}
            pane={left > 0 ? "detail" : undefined}
            style={{ flex: 1, backgroundColor: c.bg }}
            testID="profile-detail"
          >
            {(sideIndicators) => (
              <>
                <ScreenScrollHeader bodyID="profile-detail-body">
                  {!foldedBar && !navBar && (
                    <ClockRow style={{ padding: gap, alignItems: "flex-start" }}>
                      <BackButton label={detailBack} onPress={close} />
                    </ClockRow>
                  )}
                  {(sideIndicators || foldedBar) && !navBar && (
                    <ClockRow
                      style={{ paddingHorizontal: S["space-4"], paddingBottom: S["space-3"] }}
                    >
                      <Title text={detailTitle} active={visible} lines={3} />
                    </ClockRow>
                  )}
                </ScreenScrollHeader>
                {detail.kind === "rules" || detail.kind === "model" || detail.kind === "context" ? (
                  <>
                    {!sideIndicators && !foldedBar && !navBar && (
                      <View style={{ paddingHorizontal: S["space-4"] }}>
                        <Title text={detailTitle} active={visible} />
                      </View>
                    )}
                    {detail.kind === "context" ? (
                      <ContextPreview
                        botId={bot.id}
                        name={name}
                        // What the bot is given changes with these too.
                        scope={
                          engine && visible && instructionsKey !== null
                            ? JSON.stringify([
                                instructionsKey,
                                memorySaves,
                                bot.usesProfile,
                                bot.worksOn,
                                bot.missingFolder,
                              ])
                            : null
                        }
                        connection={connection}
                        where={machine}
                      />
                    ) : at === null ? (
                      <Txt color="text-muted" style={{ padding: S["space-4"] }}>
                        {notConnected(machine)}
                      </Txt>
                    ) : detail.kind === "model" ? (
                      <BotModel
                        bot={bot}
                        state={state}
                        shown={visible && scope !== null && connection.canManage ? roster : null}
                        onSaved={close}
                      />
                    ) : (
                      <ProfileRules
                        bot={bot}
                        agent={agent}
                        decides={decidesThere(state, bot)}
                        name={name}
                        // The profile's own rows take no edits while a page covers them; this is that page.
                        shown={visible && scope !== null && connection.canManage ? roster : null}
                        offer={offer}
                        state={state}
                      />
                    )}
                  </>
                ) : (
                  <ScrollView
                    testID="profile-detail-body"
                    key={
                      detail.kind === "botSkill"
                        ? JSON.stringify([stamp.gatewayId, stamp.target, bot.id, detail.key])
                        : detailTitle
                    }
                    automaticallyAdjustKeyboardInsets={detail.kind === "botSkill"}
                    keyboardShouldPersistTaps={detail.kind === "botSkill" ? "handled" : "never"}
                    contentContainerStyle={content}
                  >
                    {!sideIndicators && !foldedBar && !navBar && (
                      <Title text={detailTitle} active={visible} />
                    )}
                    {detail.kind === "botSkill" ? (
                      <>
                        {detail.key && unusedNames.includes(detail.key) && (
                          <Txt color="text-muted" testID="profile-skill-unused">
                            {unusedLine(name)}
                          </Txt>
                        )}
                        <SkillEditor
                          key={bot.createdAt}
                          back={backFromSkill}
                          close={finishSkill}
                          botId={bot.id}
                          bot={name}
                          agent={agentNameOf(state.accounts, bot.id)}
                          name={detail.key}
                          description={detail.description}
                          scope={skillsKey}
                          load={() =>
                            ask(
                              "bot-skill",
                              () =>
                                send({ type: "readBotSkill", botId: bot.id, name: detail.key! }),
                              JSON.stringify([skillsKey, detail.key]),
                            )
                          }
                          changes={skillChanges}
                          reason={skillReason}
                          own={skills.status === "ready" ? skills.value.own : []}
                        />
                      </>
                    ) : detail.kind === "knowledge" &&
                      engine &&
                      visible &&
                      sameRoutineGateway(stamp, connection) ? (
                      <ProfileKnowledge
                        key={JSON.stringify([
                          stamp.gatewayId,
                          stamp.target,
                          bot.id,
                          bot.createdAt,
                          connection.canManage,
                        ])}
                        bot={bot}
                        name={name}
                        shown={roster}
                        away={at === null ? notConnected(machine) : null}
                        canManage={connection.canManage}
                        editingSkill={(name) => skillChanges.drafts.has(name)}
                        // A run can change a given file too, or make a skill, which only its end says.
                        revision={JSON.stringify([memorySaves, runs.ended])}
                        changed={(use) => {
                          if (use === "memory") noteMemoryChanged(runtime);
                          if (use === "steps" && current()) setSkillSaves((n) => n + 1);
                        }}
                        update={update}
                      />
                    ) : at === null ? (
                      <Txt color="text-muted">{notConnected(machine)}</Txt>
                    ) : (
                      <>
                        {(detail.kind === "instruction" || isRoot) && (
                          <Txt color="text-muted" testID="profile-file-name">
                            {instructionFileLine(
                              detail.kind === "instruction" ? detail.name : memoryPath!,
                            )}
                          </Txt>
                        )}
                        {detail.kind === "instruction" && (
                          <Result
                            result={instruction(detail.name)}
                            subject={detail.name}
                            retry={retryInstruction(detail.name)}
                          >
                            {(value) =>
                              value ? (
                                <Document
                                  text={cleanValue(value)}
                                  markdown={
                                    connection.engine === true &&
                                    detail.name === "SOUL.md" &&
                                    !value.cut
                                  }
                                />
                              ) : (
                                <Txt>This file is missing.</Txt>
                              )
                            }
                          </Result>
                        )}
                        {detail.kind === "memory" &&
                          (isRoot ? (
                            <Result result={roots} subject="this file" retry={retryRoots}>
                              {() =>
                                root && root.file ? (
                                  <Document
                                    text={clean(root.file.content)}
                                    markdown={markdownMemory}
                                  />
                                ) : (
                                  <Problem text="Couldn't load this file." retry={retryRoots} />
                                )
                              }
                            </Result>
                          ) : (
                            <Result result={note} subject="this note" retry={retryNote}>
                              {(value) => (
                                <Document text={clean(value.content)} markdown={markdownMemory} />
                              )}
                            </Result>
                          ))}
                        {detail.kind === "skill" && !skill && (
                          <Txt color="text-muted">This skill is unavailable.</Txt>
                        )}
                        {skill && (
                          <>
                            {engine && skill.hasCard && skillReason && (
                              <Txt color="text-muted">{skillReason}</Txt>
                            )}
                            {engine &&
                              skill.hasCard &&
                              skillReason === updateForSkills &&
                              update.button}
                            {unusedNames.includes(skill.key) && (
                              <Txt color="text-muted" testID="profile-skill-unused">
                                {unusedLine(name)}
                              </Txt>
                            )}
                            {skill.description.text && (
                              <Section name="Use when…">
                                <Txt>{cleanValue(skill.description)}</Txt>
                              </Section>
                            )}
                            {/* On the engine an agent's own skill has no text here: one line says so. */}
                            {engine && skillKey === null ? (
                              <Txt color="text-muted" testID="profile-skill-agent">
                                {agentSkillWords(agentNameOf(state.accounts, bot.id))}
                              </Txt>
                            ) : (
                              <Section name="Instructions">
                                {skillKey !== null ? (
                                  <Result
                                    result={card}
                                    subject="these instructions"
                                    retry={retryCard}
                                  >
                                    {(value) => <Document text={cleanValue(value)} />}
                                  </Result>
                                ) : (
                                  <Txt color="text-muted">
                                    The gateway doesn't include instructions for this skill.
                                  </Txt>
                                )}
                              </Section>
                            )}
                          </>
                        )}
                      </>
                    )}
                  </ScrollView>
                )}
              </>
            )}
          </ScreenFrame>
        </SwipeBack>
      )}
      {update.sheet}
    </View>
  );
}

export function ProfileUsage({
  stamp,
  bot,
  state,
  now,
  onBack,
  left,
  rail,
}: {
  stamp: GatewayStamp;
  bot: Bot;
  state: ClawtrateState;
  now: number;
  onBack: () => void;
  left: number;
  rail: boolean;
}) {
  const runtime = useRuntime();
  const { c } = useTheme();
  const navBar = useNavBar();
  const folded = useFoldedVerticalBar();
  const foldedBar = folded && !navBar;
  const [period, setPeriod] = useState<UsagePeriod>("week");
  const history = useUsageHistory(runtime, state, profileConnection(state, stamp, bot.id) !== null);
  return (
    <ScreenFrame
      top={!navBar}
      rail={rail || folded}
      style={{ backgroundColor: c.bg, flex: 1 }}
      pane={left > 0 ? "detail" : undefined}
    >
      {foldedBar && <VerticalBar actions={[barBack("Back to profile", onBack)]} />}
      <Header title="Usage" back="Back to profile" onBack={onBack} inRail={foldedBar} />
      <Usage
        history={history}
        state={state}
        now={now}
        botId={bot.id}
        botName={profileWords({ text: bot.name, cut: bot.cut?.includes("name") === true }, runtime)}
        period={period}
        onPeriod={setPeriod}
        onBot={() => {}}
      />
    </ScreenFrame>
  );
}
