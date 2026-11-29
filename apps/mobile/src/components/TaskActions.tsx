// Touching and holding a task in a bot's task list (F-022, F-056, F-277, F-278, F-424): the
// system's own sheet, headed by the task's whole title, with Rename, Mark as unread or read,
// Archive and Delete as the desktop's menu decides them (packages/ui/src/task-menu.ts), and
// VoiceOver's custom actions for the same. Rename opens a sheet with the title in a field; the new
// name shows at once, and goes back with the gateway's words if it is refused. Archiving a task
// whose run is going asks first, as Delete always does, in the desktop's words; the bot's
// "Archived" group opens under its tasks, and Restore brings a task back. A hold opens the sheet
// only when the list stayed still under the finger. As a message's sheet, a task's acts only where
// it was opened: on the gateway the list was opened on (`useOpenedOn`), once the list shown comes
// from it (`sendWait`), with the list still there and in front, and the task still listed. A choice
// made otherwise does nothing, and another gateway's name puts an open sheet away.

import {
  ACTIVE_RUN_MESSAGE,
  gatewayStamp,
  sameStamp,
  type ArchivedList,
  type ArchivedTask,
  type Bot,
  type ClawtrateState,
  type GatewayStamp,
  type Task,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActionSheetIOS,
  Alert,
  AppState,
  Modal,
  Pressable,
  TextInput,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { rowTime } from "../../../../packages/ui/src/format.ts";
import {
  ARCHIVED_WORDS,
  couldnt,
  deleteQuestion,
  isActive,
  stopAndArchiveQuestion,
  TASK_FAILED,
  TASK_SAID,
  type ArchivedMenuItem,
  type TaskQuestion,
} from "../../../../packages/ui/src/task-menu.ts";
import { draftKey } from "../drafts.ts";
import { useOpenedOn } from "../gateway-read.ts";
import { COMPOSER_WORDS, sendWait } from "../presentation/composer.ts";
import {
  archivedSheet,
  archivedTaskActions,
  archivedTaskWords,
  asLabel,
  heldTaskActions,
  heldTaskWords,
  leavesNoTask,
  pendingRenames,
  shownArchived,
  shownTitle,
  stillOn,
  TASK_ACTION_WORDS as W,
  taskSheet,
  type HeldTaskAction,
  type Renaming,
  type TaskSheet,
} from "../presentation/task-actions.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { useReduceMotion } from "./Creature.tsx";
import { ChevronIcon } from "./icons.tsx";
import { Button, Txt } from "./ui.tsx";

/** How long a finger holds a task before its sheet opens, as iOS's own long press. */
export const HOLD_MS = 500;

const say = (words: string) =>
  AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });

/** A line under the list: a refusal, or what an action did beyond its name, with Restore. */
type Notice = {
  text: string;
  tone: "danger" | "info";
  restore?: { key: string; title: string; at: GatewayStamp };
};

/** What a row is given to be held: the long press and VoiceOver's actions, or nothing. */
export type HeldRow = {
  delayLongPress?: number;
  onPressIn?: () => void;
  onLongPress?: () => void;
  accessibilityActions?: AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
};

/**
 * A bot's task actions on its list. `openKey` is the task whose chat shows beside the list;
 * `onTaskGone` takes the person back to the list when this phone archived or deleted it.
 */
export function useTaskActions({
  state,
  bot,
  now,
  openKey,
  onTaskGone,
}: {
  state: ClawtrateState;
  bot: Bot;
  /** The list's clock, for the archived rows' times. */
  now: number;
  openKey: string | null;
  onTaskGone: (key: string) => void;
}) {
  const { send, redact, drafts } = useRuntime();
  const { scheme } = useTheme();
  const writes = canWrite(state.connection);
  // The gateway this list was opened on: its sheets act there and nowhere else.
  const opened = useOpenedOn(state.connection);
  // The list shown came from that gateway, which is the one named now.
  const here = sendWait(opened, state) === null;
  // The state as it is now, for a choice or an answer that comes later.
  const latest = useRef({ state, opened, openKey, onTaskGone });
  useEffect(() => {
    latest.current = { state, opened, openKey, onTaskGone };
  });
  const mounted = useRef(false);
  const showing = useRef(false);
  const dismiss = () => {
    if (!showing.current) return;
    showing.current = false;
    ActionSheetIOS.dismissActionSheet();
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      dismiss();
    };
  }, []);
  // The list is no longer on the gateway it was opened on: an open sheet goes.
  const onItsGateway = sameStamp(opened, gatewayStamp(state.connection));
  useEffect(() => {
    if (!onItsGateway) dismiss();
  }, [onItsGateway]);
  /** The list is still here, in front, on the gateway `at` was opened on, and writes. */
  const still = (at: GatewayStamp) => {
    const now = latest.current;
    return (
      mounted.current &&
      AppState.currentState === "active" &&
      sameStamp(at, now.opened) &&
      sendWait(at, now.state) === null &&
      canWrite(now.state.connection)
    );
  };
  // How many times the list has scrolled: a hold it scrolled during opens nothing.
  const scrolls = useRef(0);
  const heldAt = useRef<number | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [renames, setRenames] = useState<Renaming[]>([]);
  const [renaming, setRenaming] = useState<{ task: Task; at: GatewayStamp } | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  // Archived tasks this phone deleted or restored: gone from the group at once.
  const [gone, setGone] = useState<ReadonlyMap<string, number | null>>(() => new Map());

  const tasks = state.tasksByBot[bot.id] ?? [];
  const listed = (key: string) =>
    (latest.current.state.tasksByBot[bot.id] ?? []).find((task) => task.key === key);
  // A rename sheet belongs to its task on its gateway: either gone, it closes and sends nothing.
  if (
    renaming &&
    (!stillOn(renaming.at, state.connection) || !tasks.some((t) => t.key === renaming.task.key))
  )
    setRenaming(null);
  const settled = pendingRenames(renames, tasks);
  if (settled !== renames) setRenames(settled);

  const tell = (next: Notice) => {
    if (!mounted.current) return;
    setNotice(next);
    say(next.text);
  };
  /** Run an action; a refusal is said in the notice, scrubbed of any credential. */
  const run = async (what: string, action: () => Promise<void>) => {
    try {
      await action();
    } catch (failure) {
      tell({ text: redact(couldnt(what, failure)), tone: "danger" });
    }
  };
  const marked = (key: string, on: boolean) =>
    mounted.current &&
    setBusy((all) => {
      const next = new Set(all);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const goneFromArchive = (task: { key: string; archivedAt?: number | null }) =>
    mounted.current && setGone((all) => new Map(all).set(task.key, task.archivedAt ?? null));

  /** The desktop's question, as the system's alert: Cancel first, then the action. */
  const ask = (question: TaskQuestion, at: GatewayStamp, tone: "danger" | null, act: () => void) =>
    Alert.alert(
      question.title,
      question.body.join("\n\n"),
      [
        { text: W.cancel, style: "cancel" },
        {
          text: question.confirm,
          style: tone === "danger" ? "destructive" : "default",
          onPress: () => {
            // Answered once the list has gone or left its gateway: nothing is sent, and the
            // person, who asked for it, is told.
            if (!still(at)) return tell({ text: W.connectionChanged, tone: "danger" });
            act();
          },
        },
      ],
      { userInterfaceStyle: scheme },
    );

  /**
   * After a listed task left: its open chat goes back to the list with `words` (unless a line of
   * its own already says what happened), and F-424's Main follows, on the same gateway only.
   */
  const afterRemoval = async (task: Task, at: GatewayStamp, words: string | null) => {
    if (latest.current.openKey === task.key) {
      latest.current.onTaskGone(task.key);
      if (words) tell({ text: words, tone: "info" });
    }
    if (!leavesNoTask(latest.current.state.tasksByBot[bot.id] ?? [], task.key)) return;
    if (!still(at) || latest.current.state.connection.status !== "connected") return;
    await run(W.newMainFailed(bot.name), async () => {
      await send({ type: "newMainTask", botId: bot.id });
    });
  };

  const mark = (task: Task, unread: boolean, at: GatewayStamp) =>
    void run(TASK_FAILED.mark(unread), async () => {
      await send({ type: "markTask", key: task.key, unread, opened: false, stamp: at });
    });

  const archive = (task: Task, at: GatewayStamp) => {
    const act = async (stop: boolean) => {
      const { stoppedRun } = await send({ type: "archiveTask", key: task.key, stop, stamp: at });
      say(TASK_SAID.archived(task.title));
      // The gateway's archive ends anything running in the task: a run that had just started is
      // said, with the way back.
      if (stoppedRun)
        tell({
          text: TASK_SAID.stoppedByArchive,
          tone: "info",
          restore: { key: task.key, title: task.title, at },
        });
      await afterRemoval(task, at, stoppedRun ? null : TASK_SAID.archived(task.title));
    };
    const askStop = () =>
      ask(
        stopAndArchiveQuestion(task.title, bot.name),
        at,
        null,
        () => void run(TASK_FAILED.archive(task.title), () => act(true)),
      );
    if (isActive(task)) return askStop();
    // The task may have started working since its row was drawn: the engine sends nothing then,
    // and the person gets the same question as for a task that was already working.
    void run(TASK_FAILED.archive(task.title), async () => {
      try {
        await act(false);
      } catch (failure) {
        if (failure instanceof Error && failure.message.includes(ACTIVE_RUN_MESSAGE)) askStop();
        else throw failure;
      }
    });
  };

  /** Restore names no gateway of its own: it goes only while the list is on the one it was read on. */
  const restore = (
    task: { key: string; title: string; archivedAt?: number | null },
    at: GatewayStamp,
  ) => {
    if (!still(at)) return;
    void run(TASK_FAILED.restore(task.title), async () => {
      await send({ type: "restoreTask", key: task.key });
      goneFromArchive(task);
      if (mounted.current) setNotice(null);
      say(TASK_SAID.restored(task.title));
    });
  };

  /** Delete, asked first. A listed task leaves its list; an archived one, the group. */
  const remove = (
    task: { key: string; title: string; status?: Task["status"]; archivedAt?: number | null },
    at: GatewayStamp,
    listedTask: Task | null,
  ) =>
    ask(
      deleteQuestion(
        task.title,
        bot.name,
        task.status !== undefined && isActive({ status: task.status }),
      ),
      at,
      "danger",
      () =>
        void run(W.deleteFailed(task.title), async () => {
          marked(task.key, true);
          try {
            await send({ type: "deleteTask", key: task.key, stamp: at });
          } finally {
            marked(task.key, false);
          }
          // Its draft and the words held from it, on the gateway it was deleted from, go with it.
          drafts.drop(draftKey(at, task.key));
          say(TASK_SAID.deleted(task.title));
          if (listedTask) await afterRemoval(listedTask, at, TASK_SAID.deleted(task.title));
          else goneFromArchive(task);
        }),
    );

  const choose = (action: HeldTaskAction, held: Task, unread: boolean, at: GatewayStamp) => {
    // Chosen once the list has gone, left the front or its gateway, or the task left the list.
    const task = listed(held.key);
    if (!still(at) || !task) return;
    switch (action) {
      case "rename":
        return setRenaming({ task, at });
      case "mark":
        return mark(task, !unread, at);
      case "archive":
        return archive(task, at);
      case "delete":
        return remove(task, at, task);
    }
  };

  const showSheet = (sheet: TaskSheet, chosen: (index: number) => void) => {
    showing.current = true;
    ActionSheetIOS.showActionSheetWithOptions({ ...sheet, userInterfaceStyle: scheme }, (index) => {
      showing.current = false;
      chosen(index);
    });
  };

  /** A listed task's row: held, its sheet; with VoiceOver, the same choices as actions. */
  const row = (task: Task, unread: boolean): HeldRow => {
    const actions = heldTaskActions(task, writes);
    // Nothing to offer while the list isn't the opened gateway's, or a delete of it is out.
    if (actions.length === 0 || !here || busy.has(task.key)) return {};
    const at = opened;
    return {
      delayLongPress: HOLD_MS,
      onPressIn: () => {
        heldAt.current = scrolls.current;
      },
      onLongPress: () => {
        // The list moved under the finger: no sheet, and it stays where it went.
        if (heldAt.current !== scrolls.current || !still(at)) return;
        showSheet(taskSheet(task, actions, unread), (index) => {
          const action = actions[index];
          if (action) choose(action, task, unread, at);
        });
      },
      accessibilityActions: actions.map((action) => ({
        name: action,
        label: heldTaskWords(action, task, unread),
      })),
      onAccessibilityAction: ({ nativeEvent }) => {
        const action = actions.find((each) => each === nativeEvent.actionName);
        if (action) choose(action, task, unread, at);
      },
    };
  };

  /** An archived task: Restore, or Delete asked first, from the read it came from. */
  const archivedChoice = (task: ArchivedTask, action: ArchivedMenuItem, at: GatewayStamp) => {
    if (!still(at)) return;
    if (action === "restore") restore(task, at);
    else remove(task, at, null);
  };

  return {
    row,
    /** The list scrolled. */
    scrolled: () => {
      scrolls.current += 1;
    },
    /** The title a row shows: a rename sent from here at once. */
    title: (task: Task) => shownTitle(task, renames),
    busy: (key: string) => busy.has(key),
    notice: notice && (
      <TaskNotice
        notice={notice}
        onRestore={(restoring) => restore(restoring, restoring.at)}
        onDismiss={() => setNotice(null)}
      />
    ),
    sheet: renaming && (
      <RenameSheet
        key={renaming.task.key}
        task={renaming.task}
        onCancel={() => setRenaming(null)}
        onSave={(label) => {
          const { task, at } = renaming;
          // As Send does: while the list waits for its gateway, the words stay in the field.
          const waits = sendWait(at, latest.current.state);
          if (waits) return COMPOSER_WORDS[waits];
          setRenaming(null);
          setNotice(null);
          setRenames((all) => [
            ...all.filter((each) => each.key !== task.key),
            { key: task.key, label, from: task.title, status: "sending" },
          ]);
          void run(W.renameFailed(task.title), async () => {
            try {
              await send({ type: "renameTask", key: task.key, label, stamp: at });
            } catch (failure) {
              // Refused: the old name comes back, and the gateway's words say why.
              if (mounted.current) setRenames((all) => all.filter((each) => each.key !== task.key));
              throw failure;
            }
            if (mounted.current)
              setRenames((all) =>
                all.map((each) =>
                  each.key === task.key && each.label === label
                    ? { ...each, status: "sent" }
                    : each,
                ),
              );
            say(TASK_SAID.renamed(label));
          });
          return null;
        }}
      />
    ),
    archived: writes && (
      <ArchivedGroup
        state={state}
        bot={bot}
        tasks={tasks}
        gone={gone}
        opened={opened}
        here={here}
        now={now}
        onHold={(task, at) => {
          if (!still(at)) return;
          const actions = archivedTaskActions(true);
          showSheet(archivedSheet(task, actions), (index) => {
            const action = actions[index];
            if (action) archivedChoice(task, action, at);
          });
        }}
        onAction={archivedChoice}
      />
    ),
  };
}

/** The line under the list after an action: its words, Restore when it has one, and Dismiss. */
function TaskNotice({
  notice,
  onRestore,
  onDismiss,
}: {
  notice: Notice;
  onRestore: (task: NonNullable<Notice["restore"]>) => void;
  onDismiss: () => void;
}) {
  const { c } = useTheme();
  return (
    <View
      testID="task-notice"
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: S["space-2"],
        marginTop: S["space-2"],
        padding: S["space-3"],
        borderRadius: S["radius-lg"],
        backgroundColor: c["bg-bubble"],
      }}
    >
      <Txt
        testID="task-notice-text"
        size={S["text-sm"]}
        color={notice.tone === "danger" ? "danger" : "text"}
        style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160 }}
      >
        {notice.text}
      </Txt>
      {notice.restore && (
        <Button
          testID="task-notice-restore"
          label={ARCHIVED_RESTORE}
          spoken={`${ARCHIVED_RESTORE} ${notice.restore.title}`}
          style={{ minHeight: TOUCH.taskRow }}
          onPress={() => onRestore(notice.restore!)}
        />
      )}
      <Button
        testID="task-notice-dismiss"
        label={W.dismiss}
        variant="quiet"
        style={{ minHeight: TOUCH.taskRow }}
        onPress={onDismiss}
      />
    </View>
  );
}
const ARCHIVED_RESTORE = archivedTaskWords("restore");

/**
 * Rename: a sheet with the task's title in a field, focused and selected, Cancel and Save. An
 * empty name says so; the same name closes it, sending nothing.
 */
function RenameSheet({
  task,
  onCancel,
  onSave,
}: {
  task: Task;
  onCancel: () => void;
  /** Sends it and closes, or answers why it waits, the words staying in the field. */
  onSave: (label: string) => string | null;
}) {
  const { c, scheme } = useTheme();
  const reduce = useReduceMotion(true);
  const [value, setValue] = useState(task.title);
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    const label = asLabel(value);
    if (!label) {
      setError(W.empty);
      say(W.empty);
      return;
    }
    if (label === task.title) return onCancel();
    const waits = onSave(label);
    if (waits) {
      setError(waits);
      say(waits);
    }
  };
  return (
    <Modal
      visible
      animationType={reduce ? "none" : "slide"}
      presentationStyle="pageSheet"
      onRequestClose={onCancel}
    >
      <SafeAreaView edges={["bottom", "left", "right"]} style={{ flex: 1, backgroundColor: c.bg }}>
        <View
          testID="rename-header"
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: S["space-2"],
            padding: S["space-4"],
          }}
        >
          <Button
            testID="rename-cancel"
            label={W.cancel}
            variant="quiet"
            style={{ minHeight: TOUCH.taskRow }}
            onPress={onCancel}
          />
          <Txt size={TOUCH.bodyText} weight="strong" accessibilityRole="header">
            {W.renameTitle}
          </Txt>
          <Button
            testID="rename-save"
            label={W.save}
            variant="primary"
            style={{ minHeight: TOUCH.taskRow }}
            onPress={save}
          />
        </View>
        <View testID="rename-sheet" style={{ paddingHorizontal: S["space-4"], gap: S["space-2"] }}>
          <Txt size={S["text-sm"]} color="text-faint">
            {W.name}
          </Txt>
          <TextInput
            testID="rename-field"
            value={value}
            onChangeText={(text) => {
              setValue(text);
              setError(null);
            }}
            autoFocus
            selectTextOnFocus
            maxLength={512}
            accessibilityLabel={W.name}
            accessibilityHint={W.renameBody}
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="done"
            submitBehavior="blurAndSubmit"
            onSubmitEditing={save}
            placeholder={task.title}
            placeholderTextColor={c["text-faint"]}
            keyboardAppearance={scheme}
            style={{
              minHeight: TOUCH.large,
              paddingHorizontal: S["space-3"],
              paddingVertical: S["space-2"],
              borderRadius: S["radius-lg"],
              borderWidth: 1,
              borderColor: error ? c.danger : c["border-strong"],
              backgroundColor: c["bg-raised"],
              color: c.text,
              fontFamily: FONTS.regular,
              fontSize: TOUCH.bodyText,
            }}
          />
          {error ? (
            <Txt testID="rename-error" size={S["text-sm"]} color="danger" accessibilityRole="alert">
              {error}
            </Txt>
          ) : (
            <Txt size={S["text-sm"]} color="text-faint">
              {W.renameBody}
            </Txt>
          )}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

/**
 * The bot's "Archived" group under its tasks (F-277), where the connection writes: read from the
 * gateway when it opens and again when the bot's tasks change or another gateway connects, and
 * nothing of it kept. A row's sheet, on a tap or a hold, has Restore and Delete.
 */
function ArchivedGroup({
  state,
  bot,
  tasks,
  gone,
  opened,
  here,
  now,
  onHold,
  onAction,
}: {
  state: ClawtrateState;
  bot: Bot;
  tasks: Task[];
  gone: ReadonlyMap<string, number | null>;
  /** The gateway the list was opened on, and whether the list shown is its: only then is it read. */
  opened: GatewayStamp;
  here: boolean;
  now: number;
  onHold: (task: ArchivedTask, at: GatewayStamp) => void;
  onAction: (task: ArchivedTask, action: ArchivedMenuItem, at: GatewayStamp) => void;
}) {
  const { send, redact } = useRuntime();
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<(ArchivedList & { at: GatewayStamp }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const keys = tasks.map((task) => task.key).join("\n");
  const goneKeys = [...gone].map(([key, at]) => `${key} ${at}`).join("\n");
  const kinds = `${state.showChannelChats === true}:${state.showOtherToolSessions === true}`;
  // Read only on the gateway the list was opened on: its rows act there and nowhere else.
  const at = here ? opened : null;
  const reads = at && `${at.gatewayId}:${at.target}`;
  useEffect(() => {
    if (!open || !at) return;
    let current = true;
    send({ type: "listArchived", botId: bot.id }).then(
      (next) => {
        if (!current) return;
        setList({ ...next, at });
        setError(null);
      },
      (failure: unknown) => {
        if (current) setError(failure instanceof Error ? failure.message : String(failure));
      },
    );
    return () => {
      current = false;
    };
    // `at` is read again when `reads` changes, which names it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, send, bot.id, keys, goneKeys, kinds, reads]);
  // Rows read on another gateway are not shown as this one's.
  const rows = list && at && sameStamp(list.at, at) ? shownArchived(list.tasks, gone) : null;
  return (
    <View testID="archived-group" style={{ marginTop: S["space-2"] }}>
      <Pressable
        testID="archived-toggle"
        accessibilityRole="button"
        accessibilityLabel={ARCHIVED_WORDS.group}
        accessibilityHint={W.archivedOpen(redact(bot.name))}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((was) => !was)}
        style={({ pressed }) => ({
          minHeight: TOUCH.taskRow,
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-2"],
          paddingHorizontal: S["space-3"],
          borderRadius: S["radius-sm"],
          backgroundColor: pressed ? c["bg-hover"] : "transparent",
        })}
      >
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={c["text-faint"]} />
        </View>
        <Txt size={S["text-base"]} color="text-muted">
          {ARCHIVED_WORDS.group}
        </Txt>
      </Pressable>
      {open && (
        <View testID="archived-list" accessibilityLabel={redact(ARCHIVED_WORDS.list(bot.name))}>
          {error ? (
            <Txt
              testID="archived-note"
              size={S["text-sm"]}
              color="danger"
              accessibilityRole="alert"
              style={{ padding: S["space-3"] }}
            >
              {redact(ARCHIVED_WORDS.failed(error))}
            </Txt>
          ) : rows === null ? (
            <Txt
              testID="archived-note"
              size={S["text-sm"]}
              color="text-faint"
              style={{ padding: S["space-3"] }}
            >
              {ARCHIVED_WORDS.loading}
            </Txt>
          ) : rows.length === 0 ? (
            <Txt
              testID="archived-note"
              size={S["text-sm"]}
              color="text-faint"
              style={{ padding: S["space-3"] }}
            >
              {ARCHIVED_WORDS.none}
            </Txt>
          ) : (
            rows.map((task) => {
              const time = task.archivedAt === null ? "" : rowTime(task.archivedAt, now);
              const actions = archivedTaskActions(true);
              return (
                <Pressable
                  key={task.key}
                  testID={`archived-task-${redact(task.key)}`}
                  accessibilityRole="button"
                  accessibilityLabel={redact(ARCHIVED_WORDS.row(task.title))}
                  accessibilityHint={time ? ARCHIVED_WORDS.at(time) : undefined}
                  accessibilityActions={actions.map((action) => ({
                    name: action,
                    label: archivedTaskWords(action),
                  }))}
                  onAccessibilityAction={({ nativeEvent }) => {
                    const action = actions.find((each) => each === nativeEvent.actionName);
                    if (action && list) onAction(task, action, list.at);
                  }}
                  delayLongPress={HOLD_MS}
                  onPress={() => list && onHold(task, list.at)}
                  onLongPress={() => list && onHold(task, list.at)}
                  style={({ pressed }) => ({
                    minHeight: TOUCH.taskRow,
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    columnGap: S["space-3"],
                    paddingHorizontal: S["space-3"],
                    paddingVertical: S["space-2"],
                    borderRadius: S["radius-sm"],
                    backgroundColor: pressed ? c["bg-hover"] : "transparent",
                  })}
                >
                  <Txt
                    size={S["text-base"]}
                    color="text-muted"
                    style={{ flexGrow: 1, flexShrink: 1 }}
                  >
                    {redact(task.title)}
                  </Txt>
                  {time !== "" && (
                    <Txt
                      size={S["text-xs"]}
                      color="text-faint"
                      style={{ fontVariant: ["tabular-nums"] }}
                    >
                      {time}
                    </Txt>
                  )}
                </Pressable>
              );
            })
          )}
          {rows && list?.more && (
            <Txt size={S["text-sm"]} color="text-faint" style={{ padding: S["space-3"] }}>
              {ARCHIVED_WORDS.more}
            </Txt>
          )}
        </View>
      )}
    </View>
  );
}
