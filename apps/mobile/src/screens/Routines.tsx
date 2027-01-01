import {
  botMainConversationKey,
  listedBots,
  gatewayStamp,
  sameStamp,
  MAX_SHOWN_RUNS,
  withOlderRuns,
  type Bot,
  type BotRoutines,
  type ClawtrateState,
  type Routine,
  type RoutineRun,
  type RoutineRuns,
} from "@clawtrate/core";
import {
  Button as UIButton,
  ContentUnavailableView,
  ContextMenu,
  HStack,
  Host,
  Image,
  LabeledContent,
  List,
  Menu,
  Section,
  SwipeActions,
  Text as UIText,
  Toggle,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  disabled,
  font,
  foregroundStyle,
  frame,
  ignoreSafeArea,
  labelsHidden,
  listRowBackground,
  listStyle,
  scrollContentBackground,
  shapes,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AccessibilityInfo, Alert, useWindowDimensions, View } from "react-native";
import type { DeletedRoutine } from "../components/DeleteNotice.tsx";
import { type RoutineDeleteFailed, useRoutineDelete } from "../components/DeleteRoutineSheet.tsx";
import { HelpSheet } from "../components/HelpSheet.tsx";
import { PlusIcon } from "../components/icons.tsx";
import { RoutineEditor, type RoutineEditorTarget } from "../components/RoutineEditor.tsx";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import {
  runTask,
  runTime as runTimeOf,
  useRunRefresh,
} from "../../../../packages/ui/src/routines/runHistory.ts";
import { useKeyedRead, type Read } from "../../../../packages/ui/src/routines/read.ts";
import { skipNote } from "../../../../packages/ui/src/routines/refusals.ts";
import { failedRunOffer, skipLabel } from "../../../../packages/ui/src/routines/runnable.ts";
import {
  ownerOf,
  runKey,
  runOutcome,
  viewerZone,
  when,
} from "../../../../packages/ui/src/routines/schedule.ts";
import { capital } from "../../../../packages/ui/src/settings/skills-words.ts";
import { shownStamp } from "../../../../packages/ui/src/stamp.ts";
import {
  ROUTINES_EMPTY,
  nextRunZoneWords,
  runTimeWords,
} from "../../../../packages/ui/src/routines/words.ts";
import { HELP_WORDS } from "../../../../packages/ui/src/help-prompt.ts";
import { SwipeBack, type SwipeBackProps } from "../components/SwipeBack.tsx";
import { BackButton } from "../components/Top.tsx";
import { useFoldedVerticalBar, useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { NavBar, useNavBar, type NavBarItem } from "../components/NavBar.tsx";
import { barAction, barBack, type BarAction } from "../presentation/vertical-bar.ts";
import { mainButton, Name, PageTitle, RoundButton } from "../components/ui.tsx";
import {
  ROUTINES_BACK,
  canActOnRoutine,
  offWords,
  othersRoutine,
  routineActionTarget,
  routineList,
  routineRow,
  runReadKey,
  runTime,
  sameRoutineConnection,
  toggleRoutine,
  type RoutineActionTarget,
} from "../presentation/routines.ts";
import { notAvailable } from "../not-available.ts";
import { useRunNow } from "../run-now.ts";
import { sharedMachineInside, sharedMachineLabel } from "../machine.ts";
import { useRuntime } from "../runtime.ts";
import { dismissSheet, showSheet } from "../system-sheet.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";

function useRoutineRead<T>(
  key: string | null,
  read: () => Promise<T>,
  covered: boolean,
): [Read<T>, () => void] {
  // Keep the already loaded page available while covered. New revisions are read on return.
  const [asked, setAsked] = useState(covered ? null : key);
  if (!covered && asked !== key) setAsked(key);
  const [answer, retry] = useKeyedRead(asked, read);
  return [asked === key ? answer : { status: "loading" }, retry];
}

export function Routines({
  state,
  bot,
  id,
  now,
  onBack,
  listBackLabel,
  pane,
  onRoutine,
  onDeleted,
  onDeleteFailed: failed,
  onTask,
  backSwipe,
  covered = false,
  barActions,
}: {
  state: ClawtrateState;
  bot: Bot | null;
  pane?: "list" | "detail" | undefined;
  id: string | null;
  now: number;
  onBack: () => void;
  listBackLabel?: string;
  onRoutine: (id: string, botId?: string) => void;
  onDeleted?: (deleted: DeletedRoutine) => void;
  onDeleteFailed?: RoutineDeleteFailed;
  /** Opens a task's chat; at the run whose turn is `runId`, when given. */
  onTask?: (target: { botId: string; key: string }, runId?: string) => void;
  backSwipe?: SwipeBackProps;
  covered?: boolean;
  /** The open Duo's own items for the vertical bar while a routine's page holds it. */
  barActions?: BarAction[];
}) {
  const { c, scheme } = useTheme();
  const navBar = useNavBar();
  // On the folded Duo iOS draws the system bar's items in the vertical bar: the rail is there
  // either way, and the page keeps clear of it.
  const folded = useFoldedVerticalBar();
  const foldedBar = useFoldedVerticalBar(!covered && !navBar);
  const verticalBar = useVerticalBar(!covered && !navBar);
  const runtime = useRuntime();
  const { client, send, redact, redactExcerpt, engine, drafts } = runtime;
  const { connection, routines } = state;
  const scoped = bot !== null && routines.omitted > 0;
  const drawn = shownStamp(connection);
  // Core keeps its last list through a reconnect. The first list from the new hello
  // advances listedOn, even when the routines themselves are identical.
  const [hello, setHello] = useState({
    at: connection.connectedAt,
    listedOn: routines.listedOn,
    stale: false,
  });
  const stale =
    connection.connectedAt !== hello.at
      ? routines.listedOn === hello.listedOn
      : hello.stale && routines.listedOn === hello.listedOn;
  if (connection.connectedAt !== hello.at || routines.listedOn !== hello.listedOn)
    setHello({ at: connection.connectedAt, listedOn: routines.listedOn, stale });
  const listConnection = JSON.stringify([drawn, bot?.id]);
  // The engine lists no routines by itself: the page asks, and a refusal is its one quiet line.
  const [engineList] = useKeyedRead(
    engine && routines.status === "idle" ? listConnection : null,
    () => send({ type: "refreshRoutines" }),
  );
  const notYet =
    engineList.status === "error" ? notAvailable("Routines", engineList.error, true) : null;
  const [botRead, retryBot] = useRoutineRead(
    scoped && connection.status === "connected" && connection.gatewayId !== null && !stale
      ? JSON.stringify([listConnection, routines.revision])
      : null,
    () => {
      if (!sameRoutineConnection(drawn, client.store.get()))
        return Promise.reject(
          new Error(
            `The connection to ${engineMachine(client.store.get().connection) ?? "the gateway"} changed.`,
          ),
        );
      return send({ type: "readBotRoutines", botId: bot!.id });
    },
    covered,
  );
  const [keptList, setKeptList] = useState<{ key: string; value: BotRoutines } | null>(null);
  if (keptList && keptList.key !== listConnection) setKeptList(null);
  if (scoped && botRead.status === "ready" && keptList?.value !== botRead.value)
    setKeptList({ key: listConnection, value: botRead.value });
  const list = routineList(
    routines,
    bot?.id ?? null,
    botRead,
    keptList?.key === listConnection ? keptList.value : undefined,
    engineMachine(connection),
  );
  const confirmed =
    connection.gatewayId !== null &&
    !stale &&
    routines.status === "loaded" &&
    (!scoped || botRead.status === "ready");
  const routine = list.rows.find((row) => row.id === id);
  const [held, setHeld] = useState<Routine | undefined>();
  if (confirmed && routine && routine !== held) setHeld(routine);
  const detail = routine ?? (held?.id === id ? held : undefined);
  const deleted =
    !!detail &&
    !routine &&
    (routines.removed?.id === id ||
      (routines.status === "loaded" && !list.loading && !list.error && !list.omitted));
  const title = detail ? redactExcerpt(detail.name) : "Routines";
  const admin = connection.status === "connected" && connection.canManage;
  const listed = listedBots(state);
  const startingBot = bot ?? listed.find((each) => each.isDefault) ?? listed[0];
  const canCreate =
    startingBot !== undefined &&
    admin &&
    connection.gatewayId !== null &&
    !stale &&
    routines.status === "loaded" &&
    !notYet;
  const [editor, setEditor] = useState<RoutineEditorTarget | null>(null);
  // The delete may finish after Back, or with another page already in front.
  const front = useRef<string | null | undefined>(undefined);
  useLayoutEffect(() => {
    front.current = covered ? undefined : id;
    return () => {
      front.current = undefined;
    };
  }, [covered, id]);
  const { remove: openDelete, sheet } = useRoutineDelete(state, now, failed, (removed, undo) => {
    const { botId, id: removedId, name } = removed;
    const { gatewayId, pairingId } = connection;
    drafts.setRoutine({ gatewayId, pairingId, botId, id: removedId }, null);
    const stamp = gatewayStamp(connection);
    if (!sameStamp(stamp, client.store.get().connection)) return;
    if (undo && onDeleted)
      onDeleted({ ...undo, id: removedId, name, bot: ownerOf(state.bots, botId).name, stamp });
    else
      AccessibilityInfo.announceForAccessibilityWithOptions(`Deleted ${redact(name)}`, {
        queue: true,
      });
    if (front.current !== id) return;
    if (scoped) retryBot();
    if (id === removedId) onBack();
  });
  const openNew = () => {
    if (canCreate) setEditor({ mode: "new", botId: startingBot.id });
  };
  const openEdit = (item: Routine) => {
    if (admin) setEditor({ mode: "edit", routine: item });
  };
  const refresh = () => void send({ type: "refreshRoutines" }).catch(() => {});
  // Only the engine's clock can retire Undo. The app's clock ticks every 30 seconds.
  const recheck =
    !covered &&
    connection.status === "connected" &&
    connection.routineSkip &&
    routines.status === "loaded" &&
    routines.listedOn === connection.hello &&
    (id === null ? list.rows.some((row) => row.skipAction === "undo") : routine?.skipAction)
      ? now
      : null;
  useEffect(() => {
    if (recheck !== null) void send({ type: "refreshRoutines" }).catch(() => {});
  }, [send, recheck, id]);
  const openChat = (botId: string) =>
    onTask?.({ botId, key: botMainConversationKey(botId, state.tasksByBot[botId]) });
  const backLabel =
    listBackLabel ??
    (id !== null ? ROUTINES_BACK : bot ? redact(`Back to ${bot.name}'s tasks`) : "Back to Home");
  const barShown = foldedBar || (pane === "detail" && verticalBar);
  const page = (
    id: string | null,
    content: ReactNode,
    actions: PageActions = {},
    preview = false,
  ) => (
    <ScreenFrame
      top={!navBar}
      rail={folded || !!pane}
      pane={pane ?? (backSwipe?.left ? "detail" : undefined)}
      style={{ flex: 1, backgroundColor: c.bg }}
      testID="routines-screen"
    >
      {navBar && !preview && (
        <NavBar
          title={title}
          large={id === null}
          items={[
            ...(id === null && canCreate
              ? [{ id: "new-routine", label: "New routine", symbol: "plus", onPress: openNew }]
              : []),
            ...(actions.nav ?? []),
          ]}
        />
      )}
      {!preview && barShown && (
        <VerticalBar
          actions={[
            ...(foldedBar ? [barBack(backLabel, onBack)] : []),
            ...(!foldedBar && barActions ? barActions : []),
            ...(foldedBar && id === null && canCreate
              ? [barAction("new-routine", "plus", "New routine", "pinned", openNew)]
              : []),
            ...(actions.bar ?? []),
          ]}
        />
      )}
      <ClockRow
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-3"],
          padding: S["space-4"],
          ...(navBar && { paddingTop: 0 }),
        }}
      >
        {!foldedBar && !navBar && (pane !== "list" || listBackLabel) && (
          <BackButton label={backLabel} onPress={onBack} />
        )}
        <View style={{ flex: 1 }}>
          {navBar ? null : id === null ? (
            <PageTitle size={TOUCH.bodyText} weight="medium" testID="routines-title">
              Routines
            </PageTitle>
          ) : (
            // A routine's name is the person's own words: it wraps at its size, never shrinks.
            <Name
              accessibilityRole="header"
              size={TOUCH.bodyText}
              weight="medium"
              testID="routines-title"
            >
              {title}
            </Name>
          )}
          <Name color="text-muted">
            {bot || (id && detail)
              ? redact((bot ?? ownerOf(state.bots, detail!.botId)).name)
              : ["All bots", sharedMachineLabel(runtime)].filter(Boolean).join(" · ")}
          </Name>
        </View>
        {!foldedBar && !navBar && id === null && canCreate && (
          <RoundButton label="New routine" testID="new-routine" onPress={openNew}>
            <PlusIcon color={c.text} />
          </RoundButton>
        )}
        {!barShown && !navBar && actions.header}
      </ClockRow>
      <Host key={id ?? "list"} style={{ flex: 1 }} colorScheme={scheme}>
        <List
          modifiers={[
            listStyle("insetGrouped"),
            scrollContentBackground("hidden"),
            background(c.bg),
            // A page on the rail already sits clear of the vertical bar; its inset would narrow the
            // list again. Under the system navigation bar the folded Duo's bar is that inset.
            ...(foldedBar || pane
              ? [ignoreSafeArea({ regions: "container", edges: "horizontal" })]
              : []),
          ]}
        >
          {(routines.schedulerOn === false || list.omitted || list.error) && (
            <Section>
              {routines.schedulerOn === false && (
                <Words color="text-muted">
                  The gateway's scheduler is off. Routines don't run on their schedule until it is
                  turned on.
                </Words>
              )}
              {list.omitted && <Words color="text-muted">{list.omitted}</Words>}
              {list.error && (
                <Retry
                  text={list.error.text}
                  reason={list.error.reason}
                  thing="Routines"
                  plural
                  covered={covered}
                  onPress={list.error.scoped ? retryBot : refresh}
                />
              )}
            </Section>
          )}
          {notYet ? (
            <Section>
              <Words color="text-muted" testID="routines-not-yet">
                {notYet}
              </Words>
            </Section>
          ) : (
            content
          )}
        </List>
      </Host>
    </ScreenFrame>
  );
  const loading =
    connection.status === "connected"
      ? "Loading routines…"
      : `Routines show here once ${sharedMachineInside(runtime) ?? "this iPhone"} connects.`;
  const rows = () => (
    <>
      {list.loading && (
        <Section>
          <Words>{loading}</Words>
        </Section>
      )}
      {list.empty && (
        <Section>
          <ContentUnavailableView
            testID="routines-empty"
            title={ROUTINES_EMPTY.title}
            description={ROUTINES_EMPTY.body}
            actions={
              canCreate && (
                <UIButton
                  testID="new-routine-empty"
                  label="New routine"
                  onPress={openNew}
                  modifiers={mainButton(c)}
                />
              )
            }
            modifiers={[listRowBackground("transparent")]}
          />
        </Section>
      )}
      {list.rows.length > 0 && (
        <Section>
          {list.rows.map((row) => {
            const owner = ownerOf(state.bots, row.botId);
            return (
              <RoutineRow
                key={row.id}
                routine={row}
                words={routineRow(
                  row,
                  owner,
                  now,
                  redact,
                  redactExcerpt,
                  engineMachine(connection),
                )}
                owner={bot ? null : redact(owner.name)}
                target={confirmed ? routineActionTarget(state, row) : null}
                covered={covered}
                onOpen={() => onRoutine(row.id)}
                onOpenChat={onTask ? () => openChat(row.botId) : undefined}
                onDelete={admin && confirmed ? () => openDelete(row) : undefined}
              />
            );
          })}
        </Section>
      )}
    </>
  );
  const current =
    id !== null && detail && onTask ? (
      <RoutineDetail
        key={detail.id}
        state={state}
        routine={detail}
        listed={!!routine}
        confirmed={confirmed}
        deleted={deleted}
        now={now}
        onTask={onTask}
        onOpenChat={() => openChat(detail.botId)}
        onEdit={() => openEdit(detail)}
        onDelete={() => openDelete(detail)}
        rereadBot={scoped ? retryBot : undefined}
        covered={covered}
        frame={(body, actions) => page(id, body, actions)}
      />
    ) : (
      page(
        id,
        id === null ? (
          rows()
        ) : (
          <Section>
            {list.loading ? (
              <Words>{loading}</Words>
            ) : (
              !list.error && <Words>This routine is no longer listed.</Words>
            )}
          </Section>
        ),
      )
    );
  const screen = backSwipe ? (
    <SwipeBack
      {...backSwipe}
      onBack={covered ? undefined : onBack}
      preview={id === null ? backSwipe.preview : () => page(null, rows(), {}, true)}
    >
      {current}
    </SwipeBack>
  ) : (
    current
  );
  const modals = (
    <>
      {editor && (
        <RoutineEditor
          state={state}
          target={editor}
          now={now}
          onClose={() => setEditor(null)}
          onSaved={(saved, created) => {
            setEditor(null);
            setHeld(saved);
            AccessibilityInfo.announceForAccessibilityWithOptions(
              created ? "Routine created" : "Saved",
              { queue: true },
            );
            if (scoped) retryBot();
            if (created) {
              if (!bot || saved.botId === bot.id) onRoutine(saved.id);
              else onRoutine(saved.id, saved.botId);
            }
          }}
        />
      )}
      {sheet}
    </>
  );
  return (
    <>
      {screen}
      {modals}
    </>
  );
}

type PageActions = { header?: ReactNode; bar?: BarAction[]; nav?: NavBarItem[] };

function useRoutineActions(
  routine: Routine,
  target: RoutineActionTarget | null,
  covered: boolean,
  rereadBot?: (() => void) | undefined,
) {
  const { client, send, redact } = useRuntime();
  const drawn = target?.drawn;
  const [change, setChange] = useState<{
    enabled: boolean | null;
    note: string | null;
    drawn: NonNullable<typeof drawn>;
  } | null>(null);
  // Without a target the switch is gone, and what it last said goes with it.
  if (!target && change) setChange(null);
  const current =
    !!change &&
    !!drawn &&
    change.drawn.target === drawn.target &&
    change.drawn.gatewayId === drawn.gatewayId &&
    change.drawn.connectedAt === drawn.connectedAt;
  const asked = current ? change.enabled : null;
  const enabled = asked ?? routine.enabled;
  const saving = useRef(false);
  // A save still unanswered after a reconnect keeps the switch busy, though its value is gone.
  const [pending, setPending] = useState(false);
  const toggle = (next: boolean) => {
    if (!target || saving.current) return;
    saving.current = true;
    setPending(true);
    void toggleRoutine(
      target,
      next,
      client.store.get,
      send,
      (value, note) => {
        // The hook outlives a reconnect: an answer from the connection before it is dropped.
        if (!sameRoutineConnection(target.drawn, client.store.get())) return;
        if (value !== null && value !== enabled) void Haptics.selectionAsync().catch(() => {});
        setChange({ enabled: value, note, drawn: target.drawn });
      },
      rereadBot,
      redact,
    ).finally(() => {
      saving.current = false;
      setPending(false);
    });
  };
  const setSkip = async () => {
    if (!target?.skip || saving.current || !canActOnRoutine(target, client.store.get())) return;
    const choice = target.skip;
    saving.current = true;
    setPending(true);
    setChange(null);
    const result = await send(choice).catch((error: unknown) => ({
      status: "unknown" as const,
      error: error instanceof Error ? error.message : String(error),
    }));
    saving.current = false;
    setPending(false);
    if (!sameRoutineConnection(target.drawn, client.store.get())) return;
    const note = skipNote(choice.skip, result);
    if (note) setChange({ enabled: null, note: redact(note), drawn: target.drawn });
    if (result.status === "refused") void send({ type: "refreshRoutines" }).catch(() => {});
  };
  const busy = asked !== null || pending;
  // The Duo bar dispatches by id. SwiftUI gets a new button for each version and slot.
  const choice = target?.skip;
  const skip = choice && {
    id: `routine-skip-${JSON.stringify(choice)}`,
    label: skipLabel(choice.skip),
    symbol: choice.skip ? ("clock" as const) : ("arrow.uturn.backward" as const),
    disabled: busy,
    onPress: () => void setSkip(),
  };
  const skipButton = skip && (
    <UIButton
      key={skip.id}
      label={skip.label}
      systemImage={skip.symbol}
      onPress={skip.onPress}
      modifiers={[disabled(skip.disabled)]}
    />
  );
  const shown = current ? change : null;
  // SwiftUI text has no alert role, so the note is read out when it appears, or when its page
  // comes back to the front.
  useEffect(() => {
    if (shown?.note && !covered)
      AccessibilityInfo.announceForAccessibilityWithOptions(shown.note, { queue: true });
  }, [shown, covered]);
  return { enabled, busy, toggle, skip, skipButton, note: shown?.note ?? null };
}

function RoutineRow({
  routine,
  words,
  owner,
  target,
  covered,
  onOpen,
  onOpenChat,
  onDelete,
}: {
  routine: Routine;
  words: ReturnType<typeof routineRow>;
  owner: string | null;
  target: RoutineActionTarget | null;
  covered: boolean;
  onOpen: () => void;
  /** The bot's main chat, for a routine that waits for its bot's folder. */
  onOpenChat: (() => void) | undefined;
  onDelete: (() => void) | undefined;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const hasNextTime = words.status === null && routine.nextRunAt !== null;
  const { enabled, busy, toggle, note, skipButton } = useRoutineActions(routine, target, covered);
  const showToggle = target && owner !== null && !words.over;
  const pauseLabel = enabled ? "Pause" : "Resume";
  const actions = (
    <>
      {showToggle && (
        <UIButton
          label={pauseLabel}
          systemImage={enabled ? "pause" : "play"}
          onPress={() => toggle(!enabled)}
          modifiers={[disabled(busy)]}
        />
      )}
      {skipButton}
      {onDelete && (
        <UIButton label="Delete" systemImage="trash" role="destructive" onPress={onDelete} />
      )}
    </>
  );
  const open = (
    <UIButton
      testID={`routine-${redact(routine.id)}`}
      onPress={onOpen}
      modifiers={[
        buttonStyle("plain"),
        accessibilityLabel(owner ? `${owner}, ${words.spoken}` : words.spoken),
      ]}
    >
      <VStack
        alignment="leading"
        spacing={2}
        modifiers={[
          frame({ maxWidth: Infinity, alignment: "leading" }),
          contentShape(shapes.rectangle()),
        ]}
      >
        <Words weight="semibold">{words.title}</Words>
        {owner ? (
          <Words style="subheadline" color="text-muted">
            {owner}
          </Words>
        ) : null}
        <Words style="subheadline" color="text-muted">
          {words.schedule}
        </Words>
        {words.skipping && (
          <Words style="footnote" color="text-muted">
            {words.skipping}
          </Words>
        )}
        <Words
          style={hasNextTime ? "footnote" : "subheadline"}
          color={words.waits ? "warn" : words.status || hasNextTime ? "text-faint" : "text-muted"}
        >
          {words.waits ?? words.status ?? (hasNextTime ? `Next ${words.next}` : words.next)}
        </Words>
      </VStack>
    </UIButton>
  );
  return (
    <>
      <SwipeActions modifiers={[listRowBackground(c["bg-bubble"])]}>
        <ContextMenu>
          <ContextMenu.Items>{actions}</ContextMenu.Items>
          <ContextMenu.Trigger>
            {showToggle ? (
              <HStack spacing={12}>
                {open}
                <Toggle
                  testID={`routine-active-${redact(routine.id)}`}
                  label={`${words.title}, ${owner}`}
                  isOn={enabled}
                  onIsOnChange={toggle}
                  modifiers={[labelsHidden(), disabled(busy), tint(c.accent)]}
                />
              </HStack>
            ) : (
              open
            )}
          </ContextMenu.Trigger>
        </ContextMenu>
        {showToggle && (
          <SwipeActions.Actions edge="leading">
            <UIButton
              label={pauseLabel}
              systemImage={enabled ? "pause" : "play"}
              onPress={() => toggle(!enabled)}
              modifiers={[disabled(busy), tint(c.accent)]}
            />
          </SwipeActions.Actions>
        )}
        {onDelete && (
          <SwipeActions.Actions edge="trailing" allowsFullSwipe={false}>
            <UIButton label="Delete" systemImage="trash" role="destructive" onPress={onDelete} />
          </SwipeActions.Actions>
        )}
      </SwipeActions>
      {words.waits && onOpenChat && (
        <UIButton
          label="Open chat"
          onPress={onOpenChat}
          modifiers={[
            ...(owner ? [accessibilityLabel(`Open chat, ${owner}`)] : []),
            listRowBackground(c["bg-bubble"]),
            tint(c.accent),
          ]}
        />
      )}
      {note && <Words color="text-muted">{note}</Words>}
    </>
  );
}

function RoutineDetail({
  state,
  routine,
  listed,
  confirmed,
  deleted,
  now,
  onTask,
  onOpenChat,
  onEdit,
  onDelete,
  rereadBot,
  covered,
  frame: framePage,
}: {
  state: ClawtrateState;
  routine: Routine;
  listed: boolean;
  confirmed: boolean;
  deleted: boolean;
  now: number;
  onTask: (target: { botId: string; key: string }, runId?: string) => void;
  onOpenChat: () => void;
  onEdit: () => void;
  onDelete: () => void;
  rereadBot: (() => void) | undefined;
  covered: boolean;
  frame: (body: ReactNode, actions: PageActions) => ReactNode;
}) {
  const { c, scheme } = useTheme();
  const { client, send, redact, redactExcerpt, engine } = useRuntime();
  const { id } = routine;
  const { connection } = state;
  const owner = ownerOf(state.bots, routine.botId);
  const words = routineRow(routine, owner, now, redact, redactExcerpt, engineMachine(connection));
  const target = listed && confirmed ? routineActionTarget(state, routine) : null;
  const drawn = shownStamp(connection);
  const historyConnection = JSON.stringify(drawn);
  const { removed } = state.routines;
  const [finished, setFinished] = useState<{
    connection: string;
    removal: NonNullable<typeof removed>;
  } | null>(null);
  const ranOnce = listed
    ? null
    : deleted && removed?.id === id && removed.ranOnce
      ? removed
      : finished?.connection === historyConnection
        ? finished.removal
        : null;
  if (ranOnce !== (finished?.removal ?? null))
    setFinished(ranOnce ? { connection: historyConnection, removal: ranOnce } : null);
  const gone = deleted || ranOnce !== null;
  const waits = gone ? null : words.waits;
  // The run at work has its own line.
  const off = gone || routine.runningAt !== null ? null : offWords(routine, now);
  // A wait changes the first page, but only a new run moves the older pages.
  const pageKey = JSON.stringify([drawn, id, routine.lastRunAt, routine.runningAt]);
  const readKey =
    connection.status === "connected" && listed && confirmed && !gone
      ? runReadKey(connection, routine)
      : null;
  const [first, retry] = useRoutineRead(
    readKey,
    () => {
      if (!sameRoutineConnection(drawn, client.store.get()))
        return Promise.reject(
          new Error(
            `The connection to ${engineMachine(client.store.get().connection) ?? "the gateway"} changed.`,
          ),
        );
      return send({ type: "readRoutineRuns", id, offset: 0 });
    },
    covered,
  );
  const [older, setOlder] = useState<{
    base: RoutineRuns;
    key: string;
    value: RoutineRuns;
    reading: boolean;
    error: string | null;
  } | null>(null);
  const page = older?.key === pageKey ? older : null;
  const newest = first.status === "ready" ? first.value : null;
  const readHistory = useMemo(
    () => (newest && page ? withOlderRuns(newest, page.value) : newest),
    [newest, page],
  );
  const [kept, setKept] = useState<{ connection: string; history: RoutineRuns } | null>(null);
  if (readHistory && (kept?.history !== readHistory || kept.connection !== historyConnection))
    setKept({ connection: historyConnection, history: readHistory });
  const previous = useRunRefresh(engine ? state : undefined, readKey, readHistory, retry);
  const refreshing =
    first.status === "loading" && readKey !== null && (previous !== null || page !== null);
  const history =
    readHistory ??
    ((ranOnce || refreshing) && kept?.connection === historyConnection ? kept.history : null);
  const running =
    !gone && routine.runningAt !== null ? runTime(routine.runningAt, now, viewerZone()) : null;
  const loadOlder = () => {
    if (
      first.status !== "ready" ||
      !history ||
      history.nextOffset === null ||
      page?.reading ||
      !sameRoutineConnection(drawn, client.store.get())
    )
      return;
    const base = first.value;
    setOlder({ base, key: pageKey, value: history, reading: true, error: null });
    const settle = (value: RoutineRuns, error: string | null) =>
      setOlder((held) => (held?.base === base ? { ...held, value, reading: false, error } : held));
    void send({ type: "readRoutineRuns", id, offset: history.nextOffset }).then(
      (result) => settle(withOlderRuns(history, result), null),
      (error: unknown) => settle(history, error instanceof Error ? error.message : String(error)),
    );
  };
  const open = (run: RoutineRun) => {
    const latest = client.store.get();
    if (!sameRoutineConnection(drawn, latest)) return;
    // A question of a bot it passed work to stands in that bot's chat.
    const asks = run.waiting ? run.waitingSessionKey : undefined;
    const task = runTask(latest, asks === undefined ? run : { ...run, sessionKey: asks });
    // On the engine, at that run in its chat, not at the chat's end.
    if (task) onTask(task, asks === undefined ? run.turnId : undefined);
  };
  const [helpOpen, setHelpOpen] = useState(false);
  const { enabled, busy, toggle, skip, skipButton, note } = useRoutineActions(
    routine,
    target,
    covered,
    rereadBot,
  );
  // The native header dispatches by position. Keep the question tied to the run on
  // the page, even while the bot's list reloads and its actions are unavailable.
  const skipSheet = useRef({});
  const action = listed && !gone && (!confirmed || skip) ? routine.skipAction : null;
  const askedAt = action === "undo" ? routine.skipAt : routine.nextRunAt;
  useLayoutEffect(
    () => () => dismissSheet(skipSheet.current),
    [historyConnection, connection.status, action, askedAt],
  );
  const shownSkip = { target, skip, revision: state.routines.revision };
  const latestSkip = useRef(shownSkip);
  useLayoutEffect(() => {
    latestSkip.current = shownSkip;
  });
  const confirmSkip = () => {
    if (!skip || skip.disabled || !target?.skip) return;
    const { slot, skip: skipping } = target.skip;
    const time = runTimeWords(routine, slot, now);
    const zone = nextRunZoneWords(routine, now, engineMachine(connection), slot);
    showSheet(
      skipSheet.current,
      {
        title: skipping ? "Skip this run?" : "Undo this skip?",
        message: zone ? `${time}\n${zone}` : time,
        options: [skip.label, "Cancel"],
        cancelButtonIndex: 1,
        userInterfaceStyle: scheme,
      },
      (index) => {
        if (index !== 0) return;
        const latest = client.store.get();
        const { target: current, skip: button, revision } = latestSkip.current;
        if (
          current?.skip?.slot !== slot ||
          current.skip.skip !== skipping ||
          !button ||
          button.disabled ||
          revision !== latest.routines.revision ||
          !canActOnRoutine(current, latest)
        ) {
          Alert.alert(
            "Nothing was sent",
            "Check the next run after routines load, then try again.",
            undefined,
            { userInterfaceStyle: scheme },
          );
          return;
        }
        button.onPress();
      },
    );
  };
  const run = useRunNow(
    routine,
    gone ? null : target,
    covered,
    gone ? null : historyConnection,
    () => {
      if (sameRoutineConnection(drawn, client.store.get())) retry();
    },
  );
  const runMessage = run.message === run.label ? null : run.message;
  const theirs = othersRoutine(routine, connection);
  const editLabel = theirs?.entry ?? "Edit";
  const actions: PageActions =
    target && !gone
      ? {
          header: (
            <Host matchContents colorScheme={scheme}>
              {/* A tint on the menu, or around it, would colour its items' icons too. */}
              <HStack spacing={8}>
                {!theirs && (
                  <UIButton
                    testID="routine-run-now"
                    label={run.label}
                    onPress={() => void run.start()}
                    modifiers={[buttonStyle("bordered"), disabled(run.starting), tint(c.accent)]}
                  />
                )}
                <Menu
                  testID="routine-more"
                  label={
                    <Image
                      systemName="ellipsis.circle"
                      color={c.accent}
                      modifiers={[font({ textStyle: "body" })]}
                    />
                  }
                  modifiers={[accessibilityLabel("More")]}
                >
                  <UIButton
                    testID="routine-edit"
                    label={editLabel}
                    systemImage="pencil"
                    onPress={onEdit}
                  />
                  {skipButton}
                  <UIButton
                    testID="routine-delete"
                    label="Delete"
                    systemImage="trash"
                    role="destructive"
                    onPress={onDelete}
                  />
                </Menu>
              </HStack>
            </Host>
          ),
          bar: [
            {
              ...barAction("routine-run-now", "play", run.label, "pinned", () => void run.start()),
              enabled: !run.starting,
            },
            barAction("routine-edit", "pencil", editLabel, "pinned", onEdit),
            ...(skip
              ? [
                  {
                    ...barAction(skip.id, skip.symbol, skip.label, "pinned", skip.onPress),
                    enabled: !skip.disabled,
                  },
                ]
              : []),
            barAction("routine-delete", "trash", "Delete", "pinned", onDelete),
          ].filter((each) => !theirs || each.id !== "routine-run-now"),
          nav: [
            {
              id: "routine-run-now",
              label: run.label,
              symbol: "play",
              disabled: run.starting,
              onPress: () => void run.start(),
            },
            {
              id: "routine-more",
              label: "More",
              symbol: "ellipsis.circle",
              menu: [
                { id: "routine-edit", label: editLabel, symbol: "pencil", onPress: onEdit },
                {
                  id: "routine-delete",
                  label: "Delete",
                  symbol: "trash",
                  destructive: true,
                  onPress: onDelete,
                },
                // Keep Delete at the same position when Skip comes and goes.
                ...(skip ? [{ ...skip, onPress: confirmSkip }] : []),
              ],
            },
          ].filter((each) => !theirs || each.id !== "routine-run-now"),
        }
      : {};
  const instruction = (routine.textCut ? redactExcerpt : redact)(routine.text);
  const drawnPage = framePage(
    <>
      {(ranOnce || gone || waits || off || run.line || runMessage) && (
        <Section>
          {ranOnce ? (
            <Words>
              {`This routine ran once, and the gateway removed it.${
                ranOnce.runAt !== null
                  ? ` Its run succeeded ${when(ranOnce.runAt, now, viewerZone())}.`
                  : ""
              }`}
            </Words>
          ) : (
            gone && <Words>This routine was deleted. It won't run again.</Words>
          )}
          {waits && (
            <>
              <Words color="warn">{waits}</Words>
              <UIButton label="Open chat" onPress={onOpenChat} modifiers={[tint(c.accent)]} />
            </>
          )}
          {off && <Words color="text-muted">{off}</Words>}
          {run.line && <Words color="text-muted">{run.line}</Words>}
          {runMessage && <Words color={run.failed ? "danger" : "text-muted"}>{runMessage}</Words>}
        </Section>
      )}
      <Section modifiers={[listRowBackground(c["bg-bubble"])]}>
        {target && !words.over && (
          <Toggle
            testID="routine-active"
            label="Active"
            isOn={enabled}
            onIsOnChange={toggle}
            modifiers={[disabled(busy), tint(c.accent)]}
          />
        )}
        {target && note && <Words color="text-muted">{note}</Words>}
        <LabeledContent
          label="Schedule"
          modifiers={[
            accessibilityElement("ignore"),
            accessibilityLabel(`Schedule, ${words.schedule}`),
          ]}
        >
          <Words color="text-muted">{words.schedule}</Words>
        </LabeledContent>
        {!gone && routine.skipAt !== undefined && (
          <RunTimeRow
            label={routine.skipAction === "undo" ? "Skipping" : "Skipped"}
            time={runTimeWords(routine, routine.skipAt, now)}
            zone={nextRunZoneWords(routine, now, engineMachine(connection), routine.skipAt)}
          />
        )}
        {!waits && <RunTimeRow label="Next run" time={words.next} zone={words.nextZone} />}
      </Section>
      <Section title="Instruction" modifiers={[listRowBackground(c["bg-bubble"])]}>
        <Words color="text-muted">{instruction}</Words>
        {theirs && (
          <Words style="footnote" color="text-muted" testID="routine-theirs">
            {redact(theirs.why)}
          </Words>
        )}
      </Section>
      <Section title="Run history" modifiers={[listRowBackground(c["bg-bubble"])]}>
        {running && (
          <VStack
            alignment="leading"
            spacing={2}
            modifiers={[accessibilityElement("ignore"), accessibilityLabel(`${running}, Running`)]}
          >
            <Words>{running}</Words>
            <Words color="text-muted">Running…</Words>
          </VStack>
        )}
        {first.status === "loading" && !gone && !refreshing && (
          <Words color="text-muted">
            {connection.status === "connected" ? "Loading runs…" : "Couldn't load runs."}
          </Words>
        )}
        {first.status === "error" && (
          <Retry
            text="Couldn't load runs."
            reason={first.error}
            thing="Run history"
            covered={covered}
            onPress={retry}
          />
        )}
        {history && history.runs.length === 0 && !running && !gone && (
          <Words color="text-muted">No runs yet.</Words>
        )}
        {history?.runs.map((each) => {
          const at = capital(runTimeOf(each, (ms) => runTime(ms, now, viewerZone())).text);
          // On the engine a run that sent its message says it started, not how the turn went; one
          // waiting for an answer says so, in the Mac's words.
          const outcome = each.waiting
            ? { text: "Waiting for you", mark: null }
            : runOutcome(each, engine === true);
          const how = redactExcerpt(outcome.text);
          const key = runKey(each.jobId, each.runId, each.runAt);
          const spoken = `${at}${each.manual ? ", started by hand" : ""}, ${how}`;
          const lines = (
            <VStack
              alignment="leading"
              spacing={2}
              modifiers={[
                frame({ maxWidth: Infinity, alignment: "leading" }),
                contentShape(shapes.rectangle()),
              ]}
            >
              <Words>{`${at}${each.manual ? " · started by hand" : ""}`}</Words>
              <Words color={outcome.mark === "failed" ? "danger" : "text-muted"}>{how}</Words>
            </VStack>
          );
          const row = runTask(state, each) ? (
            <UIButton
              key={key}
              testID={`routine-run-${redact(key)}`}
              onPress={() => open(each)}
              modifiers={[buttonStyle("plain"), accessibilityLabel(spoken)]}
            >
              {lines}
            </UIButton>
          ) : (
            <VStack
              key={key}
              testID={`routine-run-${redact(key)}`}
              alignment="leading"
              modifiers={[accessibilityElement("ignore"), accessibilityLabel(spoken)]}
            >
              {lines}
            </VStack>
          );
          // Any failed run on the engine offers Get help, about the routine's bot: the subject has no turn.
          // Until the routine has run since, it offers Run now too, what the page's own does.
          return engine && each.status === "error" ? (
            <Fragment key={key}>
              {row}
              {target && failedRunOffer(id, each.runAt, state.routines.routines, connection) && (
                <UIButton
                  testID={`routine-run-again-${redact(key)}`}
                  label={run.label}
                  onPress={() => void run.start()}
                  modifiers={[
                    accessibilityLabel(`${run.label}, ${spoken}`),
                    disabled(run.starting),
                    tint(c.accent),
                  ]}
                />
              )}
              <UIButton
                testID={`routine-run-help-${redact(key)}`}
                label={HELP_WORDS.title}
                onPress={() => setHelpOpen(true)}
                modifiers={[accessibilityLabel(`${HELP_WORDS.title}, ${spoken}`), tint(c.accent)]}
              />
            </Fragment>
          ) : (
            row
          );
        })}
        {history &&
          (page?.error ? (
            <Retry
              text="Couldn't load older runs."
              reason={page.error}
              thing="Run history"
              covered={covered}
              onPress={loadOlder}
            />
          ) : (
            !gone &&
            history.nextOffset !== null && (
              <UIButton
                label={page?.reading ? "Loading older runs…" : "Load older runs"}
                onPress={loadOlder}
                modifiers={[disabled(page?.reading ?? false), tint(c.accent)]}
              />
            )
          ))}
        {history && history.runs.length >= MAX_SHOWN_RUNS && (
          <Words color="text-muted">Clawtrate shows at most 1,000 of a routine's runs.</Words>
        )}
      </Section>
    </>,
    actions,
  );
  return (
    <>
      {drawnPage}
      {helpOpen && (
        <HelpSheet
          subject={{ botId: routine.botId, routine: id }}
          onClose={() => setHelpOpen(false)}
          onOpenTask={onTask}
        />
      )}
    </>
  );
}

function RunTimeRow({ label, time, zone }: { label: string; time: string; zone: string | null }) {
  return (
    <LabeledContent
      label={label}
      modifiers={[
        accessibilityElement("ignore"),
        accessibilityLabel(`${label}, ${time}${zone ? `, ${zone}` : ""}`),
      ]}
    >
      <VStack alignment={stacked(useWindowDimensions().fontScale) ? "leading" : "trailing"}>
        <Words color="text-muted">{time}</Words>
        {zone ? (
          <Words style="footnote" color="text-muted">
            {zone}
          </Words>
        ) : null}
      </VStack>
    </LabeledContent>
  );
}

type Tone = "text" | "text-muted" | "text-faint" | "danger" | "warn";
type TextStyle = "body" | "subheadline" | "footnote";

function Words({
  children,
  color = "text",
  style = "body",
  weight,
  testID,
}: {
  children: string;
  color?: Tone;
  style?: TextStyle;
  weight?: "semibold";
  testID?: string;
}) {
  const { c } = useTheme();
  return (
    <UIText
      {...(testID ? { testID } : {})}
      modifiers={[
        font({ textStyle: style, ...(weight ? { weight } : {}) }),
        foregroundStyle(c[color]),
      ]}
    >
      {children}
    </UIText>
  );
}

function Retry({
  text,
  reason,
  thing,
  plural = false,
  covered,
  onPress,
}: {
  text: string;
  reason: string | null;
  /** What the page calls what failed, for the engine's refusal (`not-available.ts`). */
  thing: string;
  plural?: boolean;
  covered: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const quiet = notAvailable(thing, reason, plural);
  const said = reason ? `${text} ${redact(reason)}` : text;
  // SwiftUI text has no alert role, so the failure is read out when it appears, or when its page
  // comes back to the front.
  useEffect(() => {
    if (!quiet && !covered)
      AccessibilityInfo.announceForAccessibilityWithOptions(said, { queue: true });
  }, [quiet, said, covered]);
  if (quiet) return <Words color="text-muted">{quiet}</Words>;
  return (
    <>
      <Words>{said}</Words>
      <UIButton label="Try again" onPress={onPress} modifiers={[tint(c.accent)]} />
    </>
  );
}
