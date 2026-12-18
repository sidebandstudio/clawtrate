import {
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
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  Switch,
  useWindowDimensions,
  View,
} from "react-native";
import { DeleteRoutineSheet } from "../components/DeleteRoutineSheet.tsx";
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
import { SwipeBack, type SwipeBackProps } from "../components/SwipeBack.tsx";
import { BackButton } from "../components/Top.tsx";
import { useFoldedVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
import { barAction, barBack } from "../presentation/vertical-bar.ts";
import { Button, EmptyPane, Name, PageTitle, RoundButton, Txt } from "../components/ui.tsx";
import {
  ROUTINES_BACK,
  canActOnRoutine,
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
  onTask,
  backSwipe,
  covered = false,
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
}) {
  const { c } = useTheme();
  const navBar = useNavBar();
  const foldedBar = useFoldedVerticalBar(!covered && !navBar);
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
  const admin = connection.status === "connected" && connection.canAdmin;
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
  const backToList =
    listBackLabel ?? (bot ? redact(`Back to ${bot.name}'s tasks`) : "Back to Home");
  const page = (id: string | null, content: ReactNode) => (
    <ScreenFrame
      top={!navBar}
      rail={foldedBar || !!pane}
      pane={pane ?? (backSwipe?.left ? "detail" : undefined)}
      style={{ flex: 1, backgroundColor: c.bg }}
      testID="routines-screen"
    >
      {navBar && (
        <NavBar
          title={title}
          large={id === null}
          items={
            id === null && canCreate
              ? [{ id: "new-routine", label: "New routine", symbol: "plus", onPress: openNew }]
              : []
          }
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
      </ClockRow>
      <ScrollView
        key={id ?? "list"}
        contentContainerStyle={{
          padding: S["space-4"],
          gap: S["space-3"],
          ...(id === null && list.empty && { flexGrow: 1 }),
        }}
      >
        {routines.schedulerOn === false && (
          <ClockRow>
            <Txt color="text-muted">
              The gateway's scheduler is off. Routines don't run on their schedule until it is
              turned on.
            </Txt>
          </ClockRow>
        )}
        {list.omitted && <Txt color="text-muted">{list.omitted}</Txt>}
        {list.error && (
          <Retry
            text={list.error.text}
            reason={list.error.reason}
            thing="Routines"
            plural
            onPress={list.error.scoped ? retryBot : refresh}
          />
        )}
        {notYet ? (
          <Txt color="text-muted" testID="routines-not-yet">
            {notYet}
          </Txt>
        ) : (
          content
        )}
      </ScrollView>
    </ScreenFrame>
  );
  const rows = () => (
    <>
      {list.loading && <Txt>Loading routines…</Txt>}
      {list.empty && (
        <EmptyPane testID="routines-empty" {...ROUTINES_EMPTY}>
          {canCreate && (
            <Button
              testID="new-routine-empty"
              label="New routine"
              variant="primary"
              onPress={openNew}
              style={{ alignSelf: "center", minHeight: TOUCH.taskRow, marginTop: S["space-3"] }}
            />
          )}
        </EmptyPane>
      )}
      {list.rows.map((row, index) => {
        const words = routineRow(row, now, redact, redactExcerpt, engineMachine(connection));
        const owner = bot ? null : redact(ownerOf(state.bots, row.botId).name);
        const target = !bot && confirmed ? routineActionTarget(state, row) : null;
        const hasNextTime = words.status === null && row.nextRunAt !== null;
        const item = (
          <Row
            testID={`routine-${redact(row.id)}`}
            spoken={owner ? `${owner}, ${words.spoken}` : words.spoken}
            onPress={() => onRoutine(row.id)}
          >
            <Name weight="strong">{words.title}</Name>
            {owner && <Name color="text-muted">{owner}</Name>}
            <Txt color="text-muted">{words.schedule}</Txt>
            <Txt
              size={hasNextTime ? S["text-xs"] : S["text-base"]}
              color={words.status || hasNextTime ? "text-faint" : "text-muted"}
            >
              {words.status ?? (hasNextTime ? `Next ${words.next}` : words.next)}
            </Txt>
          </Row>
        );
        return (
          <ClockRow key={row.id} clear={index === 0}>
            {target ? (
              <RoutineSwitch routine={row} target={target} label={`${words.title}, ${owner}`}>
                {item}
              </RoutineSwitch>
            ) : (
              item
            )}
          </ClockRow>
        );
      })}
    </>
  );
  const current = page(
    id,
    id === null ? (
      rows()
    ) : detail && onTask ? (
      <RoutineDetail
        key={detail.id}
        state={state}
        routine={detail}
        listed={!!routine}
        confirmed={confirmed}
        deleted={deleted}
        now={now}
        onTask={onTask}
        onEdit={() => openEdit(detail)}
        onDelete={() => openDelete(detail)}
        rereadBot={scoped ? retryBot : undefined}
        covered={covered}
      />
    ) : list.loading ? (
      <Txt>Loading routines…</Txt>
    ) : !list.error ? (
      <Txt>This routine is no longer listed.</Txt>
    ) : null,
  );
  const screen = backSwipe ? (
    <SwipeBack
      {...backSwipe}
      onBack={covered ? undefined : onBack}
      preview={id === null ? backSwipe.preview : () => page(null, rows())}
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
  return foldedBar ? (
    <View style={{ flex: 1 }}>
      <VerticalBar
        actions={[
          barBack(id === null ? backToList : ROUTINES_BACK, onBack),
          ...(id === null && canCreate
            ? [barAction("new-routine", "plus", "New routine", "pinned", openNew)]
            : []),
        ]}
      />
      {screen}
      {modals}
    </View>
  ) : (
    <>
      {screen}
      {modals}
    </>
  );
}

function RoutineSwitch({
  routine,
  target,
  label,
  children,
  rereadBot,
}: {
  routine: Routine;
  target: RoutineActionTarget;
  label?: string;
  children?: ReactNode;
  rereadBot?: (() => void) | undefined;
}) {
  const { c } = useTheme();
  const { client, send, redact } = useRuntime();
  const drawn = target.drawn;
  const [change, setChange] = useState<{
    enabled: boolean | null;
    note: string | null;
    drawn: typeof drawn;
  } | null>(null);
  const current =
    change && change.drawn.target === drawn.target && change.drawn.gatewayId === drawn.gatewayId;
  const asked = current ? change.enabled : null;
  const enabled = asked ?? routine.enabled;
  const saving = useRef(false);
  const toggle = (next: boolean) => {
    if (saving.current) return;
    saving.current = true;
    void toggleRoutine(
      target,
      next,
      client.store.get,
      send,
      (value, note) => {
        if (value !== null && value !== enabled) void Haptics.selectionAsync().catch(() => {});
        setChange({ enabled: value, note, drawn });
      },
      rereadBot,
      redact,
    ).finally(() => {
      saving.current = false;
    });
  };
  const control = (
    <Switch
      testID={label ? `routine-active-${redact(routine.id)}` : "routine-active"}
      style={label ? { alignSelf: "center" } : undefined}
      accessibilityLabel={label ?? "Active"}
      accessibilityRole="switch"
      value={enabled}
      disabled={asked !== null}
      onValueChange={toggle}
      trackColor={{ false: c["border-strong"], true: c["bg-inverse"] }}
      ios_backgroundColor={c["border-strong"]}
      thumbColor={enabled ? c["text-inverse"] : undefined}
    />
  );
  return (
    <>
      {label ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            backgroundColor: c["bg-bubble"],
            borderRadius: S["radius-lg"],
            paddingRight: S["space-3"],
          }}
        >
          <View style={{ flex: 1 }}>{children}</View>
          {control}
        </View>
      ) : (
        <Pressable
          accessible={false}
          disabled={asked !== null}
          onPress={() => toggle(!enabled)}
          style={{
            minHeight: TOUCH.taskRow,
            flexDirection: "row",
            alignItems: "center",
            gap: S["space-3"],
            padding: S["space-3"],
            backgroundColor: c["bg-bubble"],
            borderRadius: S["radius-lg"],
          }}
        >
          <Txt style={{ flex: 1 }} accessibilityElementsHidden>
            Active
          </Txt>
          {control}
        </Pressable>
      )}
      {current && change.note && (
        <Txt accessibilityRole="alert" color="text-muted">
          {change.note}
        </Txt>
      )}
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
  onEdit,
  onDelete,
  rereadBot,
  covered,
}: {
  state: ClawtrateState;
  routine: Routine;
  listed: boolean;
  confirmed: boolean;
  deleted: boolean;
  now: number;
  onTask: (target: { botId: string; key: string }) => void;
  onEdit: () => void;
  onDelete: () => void;
  rereadBot: (() => void) | undefined;
  covered: boolean;
}) {
  const { client, send, redact, redactExcerpt, engine } = useRuntime();
  const { id } = routine;
  const { connection } = state;
  const words = routineRow(routine, now, redact, redactExcerpt, engineMachine(connection));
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
    value: RoutineRuns;
    reading: boolean;
    error: string | null;
  } | null>(null);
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
    setOlder({ base, value: history, reading: true, error: null });
    const settle = (value: RoutineRuns, error: string | null) =>
      setOlder((held) => (held?.base === base ? { base, value, reading: false, error } : held));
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
  return (
    <>
      {ranOnce ? (
        <Txt>
          This routine ran once, and the gateway removed it.
          {ranOnce.runAt !== null &&
            ` Its run succeeded ${when(ranOnce.runAt, now, viewerZone())}.`}
        </Txt>
      ) : (
        gone && <Txt>This routine was deleted. It won't run again.</Txt>
      )}
      {!gone && (
        <RunNow
          key={historyConnection}
          routine={routine}
          target={target}
          covered={covered}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      )}
      {target && <RoutineSwitch routine={routine} target={target} rereadBot={rereadBot} />}
      <Fact label="Schedule" text={words.schedule} />
      <Fact label="Next run" text={words.next} note={words.nextZone ?? undefined} />
      <Fact label="Instruction" text={(routine.textCut ? redactExcerpt : redact)(routine.text)} />
      <Txt accessibilityRole="header" weight="medium">
        Run history
      </Txt>
      {running && (
        <Row spoken={`${running}, Running`}>
          <Txt>{running}</Txt>
          <Txt color="text-muted">Running…</Txt>
        </Row>
      )}
      {first.status === "loading" && !gone && !refreshing && (
        <Txt color="text-muted">
          {connection.status === "connected" ? "Loading runs…" : "Couldn't load runs."}
        </Txt>
      )}
      {first.status === "error" && (
        <Retry
          text="Couldn't load runs."
          reason={first.error}
          thing="Run history"
          onPress={retry}
        />
      )}
      {history && (
        <>
          {history.runs.length === 0 && !running && !gone && (
            <Txt color="text-muted">No runs yet.</Txt>
          )}
          {history.runs.map((run) => {
            const at = runTime(run.runAt, now, viewerZone());
            // On the engine a run that sent its message says it started, not how the turn went.
            const outcome = runOutcome(run, engine === true);
            const how = redactExcerpt(outcome.text);
            const key = runKey(run.jobId, run.runId, run.runAt);
            return (
              <Row
                key={key}
                testID={`routine-run-${redact(key)}`}
                spoken={`${at}${run.manual ? ", started by hand" : ""}, ${how}`}
                onPress={runTask(state, run) ? () => open(run) : undefined}
              >
                <Txt>
                  {at}
                  {run.manual ? " · started by hand" : ""}
                </Txt>
                <Txt color={outcome.mark === "failed" ? "danger" : "text-muted"}>{how}</Txt>
              </Row>
            );
          })}
          {page?.error ? (
            <Retry
              text="Couldn't load older runs."
              reason={page.error}
              thing="Run history"
              onPress={loadOlder}
            />
          ) : (
            !gone &&
            history.nextOffset !== null && (
              <Button
                label={page?.reading ? "Loading older runs…" : "Load older runs"}
                disabled={page?.reading ?? false}
                onPress={loadOlder}
                style={{ minHeight: TOUCH.taskRow }}
              />
            )
          )}
          {history.runs.length >= MAX_SHOWN_RUNS && (
            <Txt color="text-muted">Clawtrate shows at most 1,000 of a routine's runs.</Txt>
          )}
        </>
      )}
    </>
  );
}

function RunNow({
  routine,
  target,
  covered,
  onEdit,
  onDelete,
}: {
  routine: Routine;
  target: RoutineActionTarget | null;
  covered: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { fontScale } = useWindowDimensions();
  const stack = stacked(fontScale);
  const { client, send, redact } = useRuntime();
  const [note, setNote] = useState<RunNote | { status: "queued"; lastRunAt: number | null } | null>(
    null,
  );
  const sending = useRef(false);
  const running = routine.runningAt !== null;
  // Events may reach the phone before the queue acknowledgement, even for a finished run.
  if (note?.status === "queued" && (running || routine.lastRunAt !== note.lastRunAt)) setNote(null);
  useEffect(() => {
    if (note?.status !== "already") return;
    const timer = setTimeout(() => setNote(null), 4000);
    return () => clearTimeout(timer);
  }, [note]);

  const start = async () => {
    if (sending.current || !target || !canActOnRoutine(target, client.store.get())) return;
    sending.current = true;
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
    sending.current = false;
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
  return (
    <>
      {target && (
        <View
          style={{
            flexDirection: stack ? "column" : "row",
            flexWrap: "wrap",
            gap: S["space-2"],
          }}
        >
          <Button
            testID="routine-run-now"
            label={starting ? "Starting…" : routine.enabled ? "Run now" : "Run once now"}
            busy={starting}
            disabled={starting}
            large={stack}
            onPress={() => void start()}
            style={{ minHeight: TOUCH.taskRow }}
          />
          <Button
            testID="routine-edit"
            label="Edit"
            large={stack}
            onPress={onEdit}
            style={{ minHeight: TOUCH.taskRow }}
          />
          <Button
            testID="routine-delete"
            label="Delete"
            labelColor="danger"
            large={stack}
            onPress={onDelete}
            style={{ minHeight: TOUCH.taskRow }}
          />
        </View>
      )}
      {runLine && <Txt color="text-muted">{runLine}</Txt>}
      {message && <Txt color={note?.status === "failed" ? "danger" : "text-muted"}>{message}</Txt>}
    </>
  );
}

function Fact({ label, text, note }: { label: string; text: string; note?: string | undefined }) {
  const { c } = useTheme();
  return (
    <View
      style={{
        padding: S["space-3"],
        backgroundColor: c["bg-bubble"],
        borderRadius: S["radius-lg"],
      }}
    >
      <Txt accessibilityRole="header" weight="medium">
        {label}
      </Txt>
      <Txt color="text-muted">{text}</Txt>
      {note && <Txt color="text-muted">{note}</Txt>}
    </View>
  );
}

function Row({
  spoken,
  testID,
  onPress,
  children,
}: {
  spoken: string;
  testID?: string;
  onPress?: (() => void) | undefined;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      accessible
      accessibilityRole={onPress ? "button" : "text"}
      accessibilityLabel={spoken}
      testID={testID}
      onPress={onPress ? () => onPress() : undefined}
      style={({ pressed }) => ({
        minHeight: TOUCH.taskRow,
        padding: S["space-3"],
        gap: S["space-1"],
        borderRadius: S["radius-lg"],
        backgroundColor: c[pressed && onPress ? "bg-selected" : "bg-bubble"],
      })}
    >
      {children}
    </Pressable>
  );
}

function Retry({
  text,
  reason,
  thing,
  plural = false,
  onPress,
}: {
  text: string;
  reason: string | null;
  /** What the page calls what failed, for the engine's refusal (`not-available.ts`). */
  thing: string;
  plural?: boolean;
  onPress: () => void;
}) {
  const { redact } = useRuntime();
  const quiet = notAvailable(thing, reason, plural);
  if (quiet) return <Txt color="text-muted">{quiet}</Txt>;
  return (
    <View style={{ gap: S["space-2"] }}>
      <Txt accessibilityRole="alert">{reason ? `${text} ${redact(reason)}` : text}</Txt>
      <Button label="Try again" onPress={onPress} style={{ minHeight: TOUCH.taskRow }} />
    </View>
  );
}
