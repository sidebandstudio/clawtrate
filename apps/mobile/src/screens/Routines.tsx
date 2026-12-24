import {
  botMainConversationKey,
  MAX_SHOWN_RUNS,
  withOlderRuns,
  type Bot,
  type BotRoutines,
  type ClawtrateState,
  type Routine,
  type RoutineRun,
  type RoutineRunNow,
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
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, View } from "react-native";
import { DeleteRoutineSheet } from "../components/DeleteRoutineSheet.tsx";
import { HelpSheet } from "../components/HelpSheet.tsx";
import { PlusIcon } from "../components/icons.tsx";
import { RoutineEditor, type RoutineEditorTarget } from "../components/RoutineEditor.tsx";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import { runTask, useRunRefresh } from "../../../../packages/ui/src/routines/runHistory.ts";
import { useKeyedRead, type Read } from "../../../../packages/ui/src/routines/read.ts";
import {
  notSentNote,
  runNoteWords,
  type RunNote,
} from "../../../../packages/ui/src/routines/refusals.ts";
import {
  ownerOf,
  runKey,
  runOutcome,
  viewerZone,
  when,
} from "../../../../packages/ui/src/routines/schedule.ts";
import { shownStamp } from "../../../../packages/ui/src/stamp.ts";
import { ROUTINES_EMPTY } from "../../../../packages/ui/src/routines/words.ts";
import { HELP_WORDS } from "../../../../packages/ui/src/help-prompt.ts";
import { SwipeBack, type SwipeBackProps } from "../components/SwipeBack.tsx";
import { BackButton } from "../components/Top.tsx";
import { useFoldedVerticalBar, useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { NavBar, useNavBar, type NavBarItem } from "../components/NavBar.tsx";
import { barAction, barBack, type BarAction } from "../presentation/vertical-bar.ts";
import { Name, PageTitle, RoundButton } from "../components/ui.tsx";
import {
  ROUTINES_BACK,
  canActOnRoutine,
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
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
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
  onTask?: (target: { botId: string; key: string }) => void;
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
  const { client, send, redact, redactExcerpt, engine } = useRuntime();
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
  const canCreate =
    bot !== null &&
    admin &&
    connection.gatewayId !== null &&
    !stale &&
    routines.status === "loaded" &&
    !notYet;
  const [editor, setEditor] = useState<RoutineEditorTarget | null>(null);
  const [deleting, setDeleting] = useState<Routine | null>(null);
  const listKey = `${routines.listedOn}:${connection.target}`;
  const [openedOn, setOpenedOn] = useState(listKey);
  if (openedOn !== listKey) {
    setOpenedOn(listKey);
    if (deleting) setDeleting(null);
  }
  if (!admin && deleting) setDeleting(null);
  const openNew = () => {
    if (canCreate) setEditor({ mode: "new", botId: bot.id });
  };
  const openEdit = (item: Routine) => {
    if (admin) setEditor({ mode: "edit", routine: item });
  };
  const openDelete = (item: Routine) => {
    if (admin) setDeleting(item);
  };
  const refresh = () => void send({ type: "refreshRoutines" }).catch(() => {});
  const openChat = (botId: string) =>
    onTask?.({ botId, key: botMainConversationKey(botId, state.tasksByBot[botId]) });
  const backToList =
    listBackLabel ?? (bot ? redact(`Back to ${bot.name}'s tasks`) : "Back to Home");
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
            ...(foldedBar ? [barBack(id === null ? backToList : ROUTINES_BACK, onBack)] : []),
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
        {!foldedBar && !navBar && pane !== "list" && (
          <BackButton label={id === null ? backToList : ROUTINES_BACK} onPress={onBack} />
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
            {redact(
              bot?.name ?? (id && detail ? ownerOf(state.bots, detail.botId).name : "All bots"),
            )}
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
  const rows = () => (
    <>
      {list.loading && (
        <Section>
          <Words>Loading routines…</Words>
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
                  modifiers={[buttonStyle("borderedProminent"), tint(c.accent)]}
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
                target={!bot && confirmed ? routineActionTarget(state, row) : null}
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
              <Words>Loading routines…</Words>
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
              if (saved.botId === bot?.id) onRoutine(saved.id);
              else onRoutine(saved.id, saved.botId);
            }
          }}
        />
      )}
      {deleting && (
        <DeleteRoutineSheet
          state={state}
          routine={deleting}
          listedOn={routines.listedOn}
          now={now}
          onCancel={() => setDeleting(null)}
          onDeleted={() => {
            const removedRoutine = deleting;
            setDeleting(null);
            AccessibilityInfo.announceForAccessibilityWithOptions(
              `Deleted ${redact(removedRoutine.name)}`,
              { queue: true },
            );
            if (scoped) retryBot();
            if (id === removedRoutine.id) onBack();
          }}
        />
      )}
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

function useRoutineToggle(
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
  const shown = current ? change : null;
  // SwiftUI text has no alert role, so the note is read out when it appears, or when its page
  // comes back to the front.
  useEffect(() => {
    if (shown?.note && !covered)
      AccessibilityInfo.announceForAccessibilityWithOptions(shown.note, { queue: true });
  }, [shown, covered]);
  return { enabled, busy: asked !== null || pending, toggle, note: shown?.note ?? null };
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
  const { enabled, busy, toggle, note } = useRoutineToggle(routine, target, covered);
  const pauseLabel = enabled ? "Pause" : "Resume";
  const actions = (
    <>
      {target && (
        <UIButton
          label={pauseLabel}
          systemImage={enabled ? "pause" : "play"}
          onPress={() => toggle(!enabled)}
          modifiers={[disabled(busy)]}
        />
      )}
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
            {target ? (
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
        {target && (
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
  onTask: (target: { botId: string; key: string }) => void;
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
  const readKey = runReadKey(connection, routine);
  const [first, retry] = useRoutineRead(
    connection.status === "connected" && listed && confirmed && !gone ? readKey : null,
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
    /** The read the first page was for: another one starts the list over. */
    key: string;
    value: RoutineRuns;
    reading: boolean;
    error: string | null;
  } | null>(null);
  // The same read again (a run's task ended, `useRunRefresh`) keeps the older runs loaded below it.
  if (
    first.status === "ready" &&
    older &&
    older.base !== first.value &&
    older.key === readKey &&
    !older.reading
  )
    setOlder({ ...older, base: first.value, value: withOlderRuns(first.value, older.value) });
  const page = first.status === "ready" && older?.base === first.value ? older : null;
  const readHistory = page?.value ?? (first.status === "ready" ? first.value : null);
  const [kept, setKept] = useState<{ connection: string; history: RoutineRuns } | null>(null);
  if (readHistory && (kept?.history !== readHistory || kept.connection !== historyConnection))
    setKept({ connection: historyConnection, history: readHistory });
  const previous = useRunRefresh(engine ? state : undefined, readKey, readHistory, retry);
  const refreshing = first.status === "loading" && previous !== null;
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
    setOlder({ base, key: readKey, value: history, reading: true, error: null });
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
    const task = runTask(latest, run);
    if (task) onTask(task);
  };
  const [helpOpen, setHelpOpen] = useState(false);
  const toggle = useRoutineToggle(routine, target, covered, rereadBot);
  const run = useRunNow(routine, gone ? null : target, covered, gone ? null : historyConnection);
  const runLabel = run.starting ? "Starting…" : routine.enabled ? "Run now" : "Run once now";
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
                    label={runLabel}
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
              ...barAction("routine-run-now", "play", runLabel, "pinned", () => void run.start()),
              enabled: !run.starting,
            },
            barAction("routine-edit", "pencil", editLabel, "pinned", onEdit),
            barAction("routine-delete", "trash", "Delete", "pinned", onDelete),
          ].filter((each) => !theirs || each.id !== "routine-run-now"),
          nav: [
            {
              id: "routine-run-now",
              label: runLabel,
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
              ],
            },
          ].filter((each) => !theirs || each.id !== "routine-run-now"),
        }
      : {};
  const instruction = (routine.textCut ? redactExcerpt : redact)(routine.text);
  const drawnPage = framePage(
    <>
      {(ranOnce || gone || waits || run.line || run.message) && (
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
          {run.line && <Words color="text-muted">{run.line}</Words>}
          {run.message && <Words color={run.failed ? "danger" : "text-muted"}>{run.message}</Words>}
        </Section>
      )}
      <Section modifiers={[listRowBackground(c["bg-bubble"])]}>
        {target && (
          <Toggle
            testID="routine-active"
            label="Active"
            isOn={toggle.enabled}
            onIsOnChange={toggle.toggle}
            modifiers={[disabled(toggle.busy), tint(c.accent)]}
          />
        )}
        {target && toggle.note && <Words color="text-muted">{toggle.note}</Words>}
        <LabeledContent
          label="Schedule"
          modifiers={[
            accessibilityElement("ignore"),
            accessibilityLabel(`Schedule, ${words.schedule}`),
          ]}
        >
          <Words color="text-muted">{words.schedule}</Words>
        </LabeledContent>
        {!waits && (
          <LabeledContent
            label="Next run"
            modifiers={[
              accessibilityElement("ignore"),
              accessibilityLabel(
                `Next run, ${words.next}${words.nextZone ? `, ${words.nextZone}` : ""}`,
              ),
            ]}
          >
            <VStack alignment="trailing">
              <Words color="text-muted">{words.next}</Words>
              {words.nextZone ? (
                <Words style="footnote" color="text-muted">
                  {words.nextZone}
                </Words>
              ) : null}
            </VStack>
          </LabeledContent>
        )}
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
          const at = runTime(each.runAt, now, viewerZone());
          // On the engine a run that sent its message says it started, not how the turn went.
          const outcome = runOutcome(each, engine === true);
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
          return engine && each.status === "error" ? (
            <Fragment key={key}>
              {row}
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

type Note = RunNote | { status: "queued"; lastRunAt: number | null };

function useRunNow(
  routine: Routine,
  target: RoutineActionTarget | null,
  covered: boolean,
  /** The connection the page was drawn on, or null once the routine is gone. */
  connection: string | null,
) {
  const { client, send, redact } = useRuntime();
  // A note belongs to the connection it was asked on: a late answer from another one never shows.
  const [kept, setKept] = useState<{ on: string; note: Note } | null>(null);
  const note = kept && kept.on === connection ? kept.note : null;
  const setNote = (value: Note | null) => {
    if (connection !== null) setKept(value && { on: connection, note: value });
  };
  // The connection a start is in flight on: one from an earlier connection never holds Run now.
  const sending = useRef<string | null>(null);
  const running = routine.runningAt !== null;
  // Events may reach the phone before the queue acknowledgement, even for a finished run.
  if (note?.status === "queued" && (running || routine.lastRunAt !== note.lastRunAt)) setNote(null);
  useEffect(() => {
    if (note?.status !== "already") return;
    const timer = setTimeout(() => setKept(null), 4000);
    return () => clearTimeout(timer);
  }, [note]);

  const start = async () => {
    if (sending.current === connection || !target || !canActOnRoutine(target, client.store.get()))
      return;
    const on = connection;
    sending.current = on;
    setNote({ status: "starting" });
    let result: RoutineRunNow;
    try {
      result = await send({
        type: "runRoutineNow",
        id: target.id,
        stamp: target.stamp,
        listedOn: target.listedOn,
      });
    } catch (error) {
      result = { status: "unknown", error: error instanceof Error ? error.message : String(error) };
    }
    // A start on a newer connection holds Run now and its note; this answer is no longer asked for.
    if (sending.current !== on) return;
    sending.current = null;
    switch (result.status) {
      case "started":
        setNote({ status: "queued", lastRunAt: routine.lastRunAt });
        break;
      case "already-running":
        setNote({ status: "already" });
        break;
      case "unknown":
        setNote({ status: "unknown", error: redact(result.error) });
        break;
      case "not-sent":
      case "refused":
        setNote({
          status: "failed",
          error: result.status === "not-sent" ? notSentNote(result.reason) : redact(result.error),
        });
    }
  };

  const starting = note?.status === "starting";
  const runLine =
    running && target ? (routine.enabled ? "Running…" : "Running once. It stays paused.") : null;
  const message =
    note?.status === "queued"
      ? "Queued"
      : note && !(starting && runLine)
        ? runNoteWords(note, !routine.enabled)
        : null;
  const spoken = message ?? runLine;
  useEffect(() => {
    if (spoken && !covered)
      AccessibilityInfo.announceForAccessibilityWithOptions(spoken, { queue: true });
  }, [spoken, covered]);
  return { start, starting, line: runLine, message, failed: note?.status === "failed" };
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
