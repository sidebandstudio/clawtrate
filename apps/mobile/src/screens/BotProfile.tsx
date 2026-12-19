import {
  INSTRUCTION_FILES,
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
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from "react";
import { AccessibilityInfo, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "../components/ScreenFrame.tsx";
import {
  INSTRUCTION_NAMES,
  instructionFileLine,
  knowsHeading,
  remembersHeading,
} from "../../../../packages/ui/src/bots/file-words.ts";
import {
  ASK_FIRST_LABEL,
  askFirstLine,
  levelWord,
} from "../../../../packages/ui/src/bots/words.ts";
import { fullDate } from "../../../../packages/ui/src/format.ts";
import { useKeyedRead, type Read } from "../../../../packages/ui/src/routines/read.ts";
import { botListStamp, editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { nestingOf } from "../../../../packages/ui/src/work/markdown-nesting.ts";
import { Markdown } from "../components/Markdown.tsx";
import { MemoryList } from "../components/MemoryList.tsx";
import { MEMORY_WORDS } from "../presentation/memory.ts";
import { USES_PROFILE, usesProfileLine } from "../../../../packages/ui/src/memory/memory-groups.ts";
import { ProfileEffort, type EffortSave } from "../components/ProfileEffort.tsx";
import { FastModeRow } from "../components/FastModeRow.tsx";
import { refusalWords } from "../presentation/composer.ts";
import { ProfileFastMode } from "../components/ProfileFastMode.tsx";
import { ProfileBotMessages } from "../components/ProfileBotMessages.tsx";
import { ProfileRules } from "../components/ProfileRules.tsx";
import {
  RULES_LABEL,
  rulesOffered,
  rulesSummary,
} from "../../../../packages/ui/src/bots/rule-words.ts";
import { ProfileIdentity } from "../components/ProfileIdentity.tsx";
import { BotJob } from "../components/BotJob.tsx";
import { ProfileTasks, type ProfileTaskActions } from "../components/ProfileTasks.tsx";
import { NameValueRow } from "../components/NameValueRow.tsx";
import { ChevronIcon } from "../components/icons.tsx";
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
import { agentNameOf, agentSkillWords } from "../engine-profile.ts";
import { useRuntime } from "../runtime.ts";
import type { Push } from "../push.ts";
import { useMachine } from "../machine.ts";
import { notConnected } from "../presentation/gateway-state.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Usage } from "./Usage.tsx";
import { barBack } from "../presentation/vertical-bar.ts";

const IDLE_EFFORT: EffortSave = { busy: false, problem: null };

type Readers = ReturnType<typeof createProfileReader>;
type Detail =
  | { kind: "instruction"; name: InstructionFile }
  | { kind: "memory"; path: string }
  | { kind: "memories" }
  | { kind: "skill"; key: string }
  | { kind: "rules" };

const gap = S["space-3"];

/** A switch of the bot's own on the engine, saved as it is turned, with its refusal under it. */
function BotSwitch({
  id,
  label,
  line,
  on,
  shown,
  save,
}: {
  id: string;
  label: string;
  line: string;
  on: boolean;
  shown: ShownStamp | null;
  save: (on: boolean, stamp: GatewayStamp) => Promise<unknown>;
}) {
  const { client, redactExcerpt } = useRuntime();
  const [pending, setPending] = useState<boolean | null>(null);
  const [failure, setFailure] = useState<string>();
  const change = async (next: boolean) => {
    const now = client.store.get();
    if (!shown || !now.connection.canAdmin || pending !== null) return;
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
  return (
    <FastModeRow
      id={id}
      label={label}
      line={line}
      on={pending ?? on}
      disabled={!shown || pending !== null}
      failure={failure}
      onSwitch={change}
    />
  );
}

/** Whether this bot's notifications reach this iPhone, once iOS lets them. */
function BotNotifications({ botId, push }: { botId: string; push: Push }) {
  const permission = useSyncExternalStore(push.permission.subscribe, push.permission.get);
  const { off } = useSyncExternalStore(push.choices.subscribe, push.choices.get);
  if (permission !== "granted") return null;
  return (
    <FastModeRow
      id="bot-notifications"
      label="Notifications"
      line="On this iPhone."
      on={!off.includes(botId)}
      disabled={false}
      onSwitch={(on) => push.setBot(botId, on)}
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

function Row({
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
    <Pressable
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={detail ? `${name}, ${detail}` : name}
      onPress={() => onPress()}
      style={({ pressed }) => ({
        minHeight: TOUCH.taskRow,
        flexDirection: "row",
        alignItems: "center",
        gap,
        padding: gap,
        borderRadius: S["radius-md"],
        backgroundColor: pressed ? c["bg-selected"] : c["bg-bubble"],
      })}
    >
      <View style={{ flex: 1 }}>
        <Txt weight="medium">{name}</Txt>
        {!!detail && <Txt color="text-muted">{detail}</Txt>}
      </View>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <ChevronIcon color={c["text-muted"]} />
      </View>
    </Pressable>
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
  tasks?: ProfileTaskActions;
};

export function BotProfile({
  bot,
  state,
  stamp,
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
  tasks,
}: Props) {
  const runtime = useRuntime();
  const { client, send, engine } = runtime;
  const machine = useMachine();
  const { c } = useTheme();
  const navBar = useNavBar();
  // On the folded Duo iOS draws the system bar's items in the vertical bar: the rail is there
  // either way, and the page keeps clear of it.
  const folded = useFoldedVerticalBar();
  const foldedBar = useFoldedVerticalBar(visible && !navBar);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [reveal, setReveal] = useState<BackReveal | null>(null);
  const [pull, setPull] = useState(false);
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
  const current = () => at !== null && profileConnection(client.store.get(), stamp, bot.id) === at;
  const ask = <T,>(slot: string, load: () => Promise<T>, key = scope!) =>
    reader(slot, key, current, load);
  const [identity, retryIdentity] = useKeyedRead(scope, () =>
    ask("identity", () => client.refreshProfileBot(bot.id, stamp)),
  );
  const settingsKey = scope === null ? null : JSON.stringify([scope, bot.model]);
  const [settings, retrySettings] = useKeyedRead(settingsKey, () =>
    ask(
      "settings",
      () => client.readProfileSettings(bot.id, stamp),
      JSON.stringify([settingsKey, effortSaves]),
    ),
  );
  const [agents, retryAgents] = useKeyedRead(scope, () =>
    ask("agents", () => client.readProfileInstruction(bot.id, stamp, "AGENTS.md")),
  );
  const [soul, retrySoul] = useKeyedRead(scope, () =>
    ask("soul", () => client.readProfileInstruction(bot.id, stamp, "SOUL.md")),
  );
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
  const [skills, retrySkills] = useKeyedRead(scope, () =>
    ask("skills", () => client.readProfileSkills(bot.id, stamp)),
  );
  // Read again after each change made here, so the page shows the engine's items and sources.
  const [memorySaves, setMemorySaves] = useState(0);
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
  if (pull && (!loading || at === null)) setPull(false);
  const refresh = () => {
    if (at === null || loading) return;
    setPull(true);
    for (const retry of [
      retryIdentity,
      retrySettings,
      retryAgents,
      retrySoul,
      retryMemory,
      retryRoots,
      retrySkills,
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
    roster && (connection.engine === true || scopeSatisfied(connection.scopes, READ_SCOPE))
      ? scope
      : null;
  // The unsent picture belongs to this profile visit. A new socket must still confirm
  // admin access and read the bot list before the editor can send anything.
  const keepEditor =
    visible &&
    detail === null &&
    sameRoutineGateway(stamp, connection) &&
    (connection.status === "reconnecting" ||
      connection.status === "connecting" ||
      (connection.status === "connected" && connection.canAdmin));
  const agent = state.accounts.bindings.find((each) => each.botId === bot.id)?.provider ?? null;
  const identityStamp =
    visible && detail === null && scope !== null && connection.canAdmin ? roster : null;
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
  // On the engine a model that reports no effort has no Effort at all.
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
  const close = () => (detail ? setDetail(null) : onBack());
  const rootName = (path: string) =>
    path === "USER.md" ? knowsHeading(name) : remembersHeading(name);
  const detailTitle =
    detail?.kind === "skill"
      ? skill
        ? cleanValue(skill.name)
        : "Skill"
      : detail?.kind === "memories"
        ? MEMORY_WORDS.title
        : detail?.kind === "memory"
          ? isRoot
            ? rootName(detail.path)
            : clean(detail.path)
          : detail?.kind === "rules"
            ? RULES_LABEL
            : detail && INSTRUCTION_NAMES[detail.name];
  const usesProfile = bot.usesProfile !== false;
  const memoriesPage = detail?.kind === "memories" && at !== null && pageItems !== null;
  // A change on the memory page is held to the bot list it was made from, then read again.
  const memoryStamp = () => {
    if (!roster) throw new Error("The bot profile's connection changed.");
    return editStamp(client.store.get(), roster);
  };
  const changed = (work: Promise<unknown>) =>
    work.then(
      () => setMemorySaves((n) => n + 1),
      (error: unknown) => {
        setMemorySaves((n) => n + 1);
        throw new Error(refusalWords(error, runtime.redactExcerpt));
      },
    );
  const rootShown =
    roots.status !== "ready" || roots.value.some(({ file, error }) => error || file?.hash);
  const content = { padding: S["space-4"], paddingBottom: S["space-8"], gap: S["space-4"] };
  const backTo = backLabel ?? `Back to ${name}'s tasks`;
  return (
    <View style={{ flex: 1 }}>
      {foldedBar && <VerticalBar actions={[barBack(detail ? "Back to profile" : backTo, close)]} />}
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
              inner={detail ? { back: "Profile", onBack: close } : undefined}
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
          <ScrollView
            automaticallyAdjustKeyboardInsets
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={content}
            refreshControl={
              <RefreshControl refreshing={pull} onRefresh={refresh} tintColor={c["text-muted"]} />
            }
          >
            <View style={{ gap: S["space-2"], alignItems: "flex-start" }}>
              <ProfileIdentity
                key={keepEditor ? JSON.stringify([stamp.target, stamp.gatewayId, bot.id]) : null}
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
                <Problem text={profileIssue(identity.error, "bot details")} retry={retryIdentity} />
              )}
            </View>
            {tasks && <ProfileTasks bot={bot} state={state} {...tasks} />}
            <BotJob
              key={JSON.stringify([stamp.target, stamp.gatewayId, bot.id])}
              active={visible && detail === null}
              bot={bot}
              connection={state.connection}
              scope={jobScope}
              onPersonality={() => setDetail({ kind: "instruction", name: "SOUL.md" })}
              load={() =>
                ask("job", async () => {
                  const result = await send({ type: "readBotJob", botId: bot.id });
                  if (!sameStamp(stamp, result.stamp))
                    throw new Error("The bot profile's connection changed.");
                  return result;
                })
              }
            />
            <View style={{ gap: gap }}>
              <Row name="Routines" onPress={onRoutines} id="profile-routines" />
              {/* One bot's usage is its counts, which the engine doesn't keep: no row to an empty page. */}
              {!engine && <Row name="Usage" onPress={onUsage} id="profile-usage" />}
              <Row name="Files" onPress={onFiles} id="profile-files" />
            </View>
            <View style={{ gap: gap }}>
              {/* Each name is a heading, as a section's is, for VoiceOver's Headings rotor (#1947).
                    The phone has no picker for a bot's model: a muted name, as read-only rows have. */}
              <NameValueRow
                label="Model"
                labelProps={{
                  color: "text-muted",
                  accessibilityRole: "header",
                  testID: "profile-model-label",
                }}
                value={modelName}
                valueProps={{ testID: "profile-model-value" }}
              />
              {!noEffort && (
                <View style={{ gap: S["space-2"] }}>
                  {(at === null || settings.status !== "ready") && (
                    <NameValueRow
                      label="Effort"
                      labelProps={{ weight: "medium", accessibilityRole: "header" }}
                    />
                  )}
                  {at !== null && (
                    <Result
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
                          <NameValueRow
                            label="Effort"
                            labelProps={{ weight: "medium", accessibilityRole: "header" }}
                            value={level}
                            valueProps={{ testID: "profile-effort-value" }}
                          />
                        );
                      }}
                    </Result>
                  )}
                </View>
              )}
              {settings.status === "ready" && (
                <ProfileFastMode
                  key={settingsKey}
                  botId={bot.id}
                  modelName={namedModel}
                  shown={modelKey !== null && details.status === "loading" ? null : identityStamp}
                  setting={settings.value}
                  model={details.status === "ready" ? details.value : null}
                  refused={
                    fastRefused?.scope === scope &&
                    fastRefused.model === bot.model &&
                    !(
                      details.status === "ready" &&
                      details !== fastRefused.details &&
                      offersFastMode(details.value)
                    )
                  }
                  onRefused={() =>
                    setFastRefused({
                      scope,
                      model:
                        client.store.get().bots.find((each) => each.id === bot.id)?.model ?? null,
                      details,
                    })
                  }
                />
              )}
              {engine && (
                <BotSwitch
                  key={bot.id}
                  id="bot-ask-first"
                  label={ASK_FIRST_LABEL}
                  line={askFirstLine(name)}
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
              {runtime.push && <BotNotifications botId={bot.id} push={runtime.push} />}
              {engine && (
                <ProfileBotMessages
                  key={`bot-messages-${bot.id}`}
                  bot={bot}
                  // The bots the lists show (F-562), by the same rule.
                  others={listedBots(state).filter((each) => each.id !== bot.id)}
                  shown={identityStamp}
                />
              )}
            </View>
            {at === null ? (
              <Txt color="text-muted">{notConnected(machine)}</Txt>
            ) : (
              <>
                {engine && rulesOffered(bot, agent) && (
                  <Section name="Permissions">
                    <Row
                      id="profile-rules"
                      name={RULES_LABEL}
                      detail={rulesSummary(bot.rules)}
                      onPress={() => setDetail({ kind: "rules" })}
                    />
                  </Section>
                )}
                <Section name="Instructions">
                  {INSTRUCTION_FILES.map((file) => (
                    <Result
                      key={file}
                      result={instruction(file)}
                      subject={INSTRUCTION_NAMES[file].toLowerCase()}
                      retry={retryInstruction(file)}
                    >
                      {(value) =>
                        value === null ? (
                          <Txt color="text-muted">{INSTRUCTION_NAMES[file]} isn't written.</Txt>
                        ) : (
                          <Row
                            id={`profile-${file}`}
                            name={INSTRUCTION_NAMES[file]}
                            onPress={() => setDetail({ kind: "instruction", name: file })}
                          />
                        )
                      }
                    </Result>
                  ))}
                </Section>
                <Section name="Memory">
                  {withItems ? (
                    <>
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
                      <Result result={memoryItems} subject="memories" retry={retryMemoryItems}>
                        {(items) => {
                          const count = items.filter(
                            (item) => usesProfile || item.scope !== "personal",
                          ).length;
                          return (
                            <Row
                              id="profile-memories"
                              name={remembersHeading(name)}
                              detail={count ? MEMORY_WORDS.count(count) : MEMORY_WORDS.nothing}
                              onPress={() => setDetail({ kind: "memories" })}
                            />
                          );
                        }}
                      </Result>
                    </>
                  ) : (
                    <>
                      <Result result={roots} subject="memory files" retry={retryRoots}>
                        {(files) =>
                          files.map(({ path, file, error }) =>
                            error ? (
                              <Problem
                                key={path}
                                text={`Couldn't load ${rootName(path).replace("What", "what")}.`}
                                retry={retryRoots}
                              />
                            ) : (
                              file?.hash && (
                                <Row
                                  key={path}
                                  id={`profile-${path}`}
                                  name={rootName(path)}
                                  detail={fullDate(file.modifiedAt)}
                                  onPress={() => setDetail({ kind: "memory", path })}
                                />
                              )
                            ),
                          )
                        }
                      </Result>
                      <Result result={memory} subject="notes" retry={retryMemory}>
                        {(list) => (
                          <>
                            {list.notesError && (
                              <Problem
                                text={profileIssue(list.notesError, "notes")}
                                retry={retryMemory}
                              />
                            )}
                            {/* A memory file's row already says what it holds: one line, not two. */}
                            {!list.notesError && list.files.length === 0 && !rootShown && (
                              <Txt color="text-muted">No notes yet</Txt>
                            )}
                            {list.files.map(({ path, modifiedAt }) => (
                              <Row
                                key={path}
                                name={clean(path)}
                                detail={fullDate(modifiedAt)}
                                onPress={() => setDetail({ kind: "memory", path })}
                              />
                            ))}
                            {list.truncated && (
                              <Txt color="text-muted">Some notes couldn't fit in this list.</Txt>
                            )}
                          </>
                        )}
                      </Result>
                    </>
                  )}
                </Section>
                <Section name="Skills">
                  <Result result={skills} subject="skills" retry={retrySkills}>
                    {({ rows, truncated }) => (
                      <>
                        {rows.length === 0 && <Txt color="text-muted">No skills</Txt>}
                        {rows.map((row) => {
                          const title = cleanValue(row.name);
                          const description = cleanValue(row.description);
                          // The engine says nothing of a skill being on or off.
                          const status = engine
                            ? null
                            : row.enabled === null
                              ? "Status unavailable"
                              : row.enabled
                                ? "On"
                                : "Off";
                          return (
                            <Row
                              key={row.key}
                              name={title}
                              detail={[status, description].filter(Boolean).join(" · ")}
                              onPress={() => setDetail({ kind: "skill", key: row.key })}
                            />
                          );
                        })}
                        {truncated && (
                          <Txt color="text-muted">Some skills couldn't fit in this list.</Txt>
                        )}
                      </>
                    )}
                  </Result>
                </Section>
              </>
            )}
            {engine && at !== null && connection.canAdmin && (
              <Button
                testID="profile-delete"
                label="Delete bot…"
                labelColor="danger"
                onPress={() => onDelete(name)}
                style={{ minHeight: TOUCH.taskRow, alignSelf: "flex-start" }}
              />
            )}
          </ScrollView>
        </ScreenFrame>
      </BackLayer>
      {detail && detailTitle && (
        <SwipeBack page={detail.kind} left={left} onBack={close} onPreview={setReveal}>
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
                      <BackButton label="Back to profile" onPress={close} />
                    </ClockRow>
                  )}
                  {(sideIndicators || foldedBar || memoriesPage) && !navBar && (
                    <ClockRow
                      style={{ paddingHorizontal: S["space-4"], paddingBottom: S["space-3"] }}
                    >
                      <Title text={detailTitle} active={visible} lines={3} />
                    </ClockRow>
                  )}
                </ScreenScrollHeader>
                {memoriesPage ? (
                  <MemoryList
                    items={pageItems!}
                    bot={name}
                    usesProfile={usesProfile}
                    canEdit={connection.canAdmin && roster !== null}
                    inRail={foldedBar || left > 0}
                    clean={clean}
                    botName={(id) => {
                      const each = state.bots.find((one) => one.id === id);
                      return each ? clean(each.name, each.cut?.includes("name")) : null;
                    }}
                    taskName={(id) => {
                      const task = Object.values(state.tasksByBot)
                        .flat()
                        .find((each) => each.key === id);
                      return task ? clean(task.title) : null;
                    }}
                    change={(id, text) =>
                      changed(
                        send({
                          type: "changeMemoryItem",
                          botId: bot.id,
                          id,
                          text,
                          stamp: memoryStamp(),
                        }),
                      )
                    }
                    add={(scope, text, taskId) =>
                      changed(
                        send({
                          type: "addMemoryItem",
                          botId: bot.id,
                          scope,
                          ...(taskId === undefined ? {} : { taskId }),
                          text,
                          stamp: memoryStamp(),
                        }),
                      )
                    }
                  />
                ) : detail.kind === "rules" ? (
                  <>
                    {!sideIndicators && !foldedBar && !navBar && (
                      <View style={{ paddingHorizontal: S["space-4"] }}>
                        <Title text={detailTitle} active={visible} />
                      </View>
                    )}
                    {at === null ? (
                      <Txt color="text-muted" style={{ padding: S["space-4"] }}>
                        {notConnected(machine)}
                      </Txt>
                    ) : (
                      <ProfileRules
                        bot={bot}
                        agent={agent}
                        name={name}
                        // The profile's own rows take no edits while a page covers them; this is that page.
                        shown={visible && scope !== null && connection.canAdmin ? roster : null}
                      />
                    )}
                  </>
                ) : (
                  <ScrollView
                    testID="profile-detail-body"
                    key={detailTitle}
                    contentContainerStyle={content}
                  >
                    {!sideIndicators && !foldedBar && !navBar && (
                      <Title text={detailTitle} active={visible} />
                    )}
                    {at === null ? (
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
                                  <Document text={clean(root.file.content)} />
                                ) : (
                                  <Problem text="Couldn't load this file." retry={retryRoots} />
                                )
                              }
                            </Result>
                          ) : (
                            <Result result={note} subject="this note" retry={retryNote}>
                              {(value) => <Document text={clean(value.content)} />}
                            </Result>
                          ))}
                        {detail.kind === "skill" && !skill && (
                          <Txt color="text-muted">This skill is unavailable.</Txt>
                        )}
                        {skill && (
                          <>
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
                        {detail.kind === "memories" && (
                          <Result result={memoryItems} subject="memories" retry={retryMemoryItems}>
                            {() => null}
                          </Result>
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
    </View>
  );
}

export function ProfileUsage({
  bot,
  state,
  now,
  onBack,
  left,
  rail,
}: {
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
