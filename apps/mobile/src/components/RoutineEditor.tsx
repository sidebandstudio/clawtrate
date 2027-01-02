// The routine editor is a page sheet holding a SwiftUI navigation stack: its own bar with Cancel
// and Save, a grouped form, and the time zones a page pushed inside the sheet. It lives with the
// page that opens it: the Routines page, where a save goes straight back, or a chat's Make routine.

import {
  changedFields,
  fieldsOf,
  listedBots,
  randomId,
  type ClawtrateState,
  type Routine,
  type RoutineFields,
  type RoutineWrite,
} from "@clawtrate/core";
import {
  Button,
  DatePicker,
  DisclosureGroup,
  Form,
  HStack,
  Host,
  LabeledContent,
  NavigationDestination,
  NavigationLink,
  NavigationStack,
  Picker,
  RNHostView,
  Section,
  Spacer,
  Text,
  TextField,
  Toggle,
  Toolbar,
  ToolbarItem,
  useNativeState,
  VStack,
  type TextFieldProps,
  type TextFieldRef,
} from "@expo/ui/swift-ui";
import {
  autocorrectionDisabled,
  background,
  bold,
  disabled,
  environment,
  font,
  foregroundStyle,
  keyboardType,
  listRowBackground,
  navigationBarTitleDisplayMode,
  navigationTitle,
  onGeometryChange,
  onSubmit,
  padding,
  pickerStyle,
  scrollContentBackground,
  scrollDismissesKeyboard,
  searchable,
  submitLabel,
  tag,
  textInputAutocapitalization,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import {
  use,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AccessibilityInfo, Keyboard, Modal } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import {
  DAY_NAMES,
  draftOf,
  ENGINE_TARGETS,
  fieldsOfDraft,
  forBot,
  MAX_NAME_CHARS,
  mineOver,
  mineSince,
  openingDraft,
  problems,
  SCHEDULE_KINDS,
  scheduleOf,
  schedulePreview,
  skipGuard,
  skipPreview,
  WEEK_DAYS,
  whenWords,
  withKind,
  type Draft,
} from "../../../../packages/ui/src/routines/draft.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import {
  scheduleWords,
  viewerZone,
  zoneCity,
} from "../../../../packages/ui/src/routines/schedule.ts";
import { PAUSED } from "../../../../packages/ui/src/routines/words.ts";
import { atStart, machineName } from "../../../../packages/ui/src/format.ts";
import { allTimeZones, othersRoutine } from "../presentation/routines.ts";
import { keyboardNow } from "../keyboard-now.ts";
import type { RoutineDraft } from "../drafts.ts";
import { useRuntime } from "../runtime.ts";
import { dismissSheet, showSheet } from "../system-sheet.ts";
import { useTheme } from "../theme/index.ts";
import { RoutineTime } from "./RoutineTime.tsx";
import { useSheetAnimation } from "./motion.ts";
import { VerticalBarHost } from "./VerticalBar.tsx";
import { MultilineField, NATIVE_ACCENT, SHEET_TURNS } from "./ui.tsx";

/** A new routine may start from a filled form: a message's words (#5961). */
export type RoutineEditorTarget =
  | { mode: "new"; botId: string; from?: Draft }
  | { mode: "edit"; routine: Routine };

const ANSWER_MS = 30_000;
const MAX_SHOWN_ZONES = 40;
const ZONES = "zones";

type Check =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "missing" }
  | { status: "unchanged" }
  | { status: "matches"; routine: Routine }
  | { status: "failed"; error: string };

type Save =
  | { status: "idle" }
  | { status: "saving"; sent: RoutineFields; asked: Asked }
  | { status: "refused"; error: string }
  | { status: "not-sent"; reason: "admin" | "offline" | "gateway" | "changed" }
  | {
      status: "unknown";
      error: string;
      sent: RoutineFields;
      asked: Asked;
      check: Check;
    }
  | { status: "conflict"; current: Routine };

type Asked = NonNullable<RoutineDraft["pending"]>["asked"];

function resumedSave(left?: RoutineDraft, current?: Routine): Save {
  if (left?.conflict && current) return { status: "conflict", current };
  return left?.pending
    ? {
        status: "unknown",
        ...left.pending,
        error: "This iPhone didn’t get confirmation.",
        check: { status: "idle" },
      }
    : { status: "idle" };
}

function acceptedVersion(initial?: Routine, left?: RoutineDraft) {
  if (!initial || !left?.accepted) return initial;
  // Keep the old guard, even if the engine only started supplying one since the edit.
  const { change: _change, files: _files, ...current } = initial;
  return { ...current, ...left.accepted };
}

const nowMs = () => Date.now();
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const announce = (text: string) =>
  AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
const pad = (value: number) => String(value).padStart(2, "0");

// The date picker carries the draft's day in this device's zone, and gives it back as the same
// "YYYY-MM-DD" the engine is sent.
function pickerDate(date: string): Date | undefined {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]), 12) : undefined;
}
const dateOf = (picked: Date) =>
  `${picked.getFullYear()}-${pad(picked.getMonth() + 1)}-${pad(picked.getDate())}`;

/** A system text field showing `value`; remount it with a new key to put new words in it. */
function Field({
  value,
  onChange,
  ...props
}: Omit<TextFieldProps, "text" | "onTextChange"> & {
  value: string;
  onChange: (text: string) => void;
}) {
  const text = useNativeState(value);
  if (props.axis === "vertical")
    return <MultilineField {...props} min={3} max={12} text={text} onTextChange={onChange} />;
  return <TextField {...props} text={text} onTextChange={onChange} />;
}

function Banner({
  tone,
  testID,
  children,
}: {
  tone: "danger" | "warn";
  testID: string;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <Section
      testID={testID}
      modifiers={[listRowBackground(c[tone === "danger" ? "danger-soft" : "warn-soft"])]}
    >
      {children}
    </Section>
  );
}

export function RoutineEditor({
  state,
  target,
  now: openedNow,
  onClose,
  onSaved,
}: {
  state: ClawtrateState;
  target: RoutineEditorTarget;
  now?: number;
  onClose: () => void;
  onSaved: (routine: Routine, created: boolean) => void;
}) {
  const { c, scheme } = useTheme();
  const { client, send, redact, drafts, engine } = useRuntime();
  use(drafts.ready);
  const loaded = useSyncExternalStore(drafts.subscribe, drafts.loaded);
  const [waiting, setWaiting] = useState(!loaded);
  useEffect(() => {
    if (!loaded) void drafts.reload().catch(() => {});
  }, [drafts, loaded]);
  const { connection, bots, routines: store } = state;
  const shown = listedBots(state);
  const admin = connection.status === "connected" && connection.canManage;
  const on = redact(machineName(connection));
  const who = atStart(on);
  const [now] = useState(() => openedNow ?? Date.now());
  const [mode, setMode] = useState(target);
  const id = mode.mode === "edit" ? mode.routine.id : null;
  const cached = store.routines.find((each) => each.id === id);
  const removed = id !== null && store.removed?.id === id;
  const [read] = useKeyedRead(
    id && !cached && !removed && connection.status === "connected"
      ? `${connection.gatewayId}:${id}`
      : null,
    () => send({ type: "readRoutine", id: id! }),
  );
  const live = cached ?? (read.status === "ready" ? (read.value ?? undefined) : undefined);
  const initial = mode.mode === "edit" ? mode.routine : undefined;
  // Someone else's routine: its name and words are only read here, and its time stays this person's.
  const theirs = initial && othersRoutine(live ?? initial, connection);
  // In the Bot row's grey, so they don't look like fields to type in.
  const onlyRead = theirs ? [foregroundStyle({ type: "hierarchical", style: "secondary" })] : [];
  const [pairingId] = useState(connection.pairingId);
  const [left, setLeft] = useState(() =>
    drafts.routine({
      gatewayId: connection.gatewayId,
      pairingId,
      botId: target.mode === "new" ? target.botId : target.routine.botId,
      from: target.mode === "new" ? target.from?.text : undefined,
      id,
    }),
  );
  const [original, setOriginal] = useState<RoutineFields | null>(() =>
    left ? left.original : initial ? fieldsOf(initial) : null,
  );
  const [accepted, setAccepted] = useState(() => acceptedVersion(initial, left));
  const complete = store.omitted === 0;
  const [draft, setDraft] = useState<Draft>(() => {
    if (left) return left.draft;
    if (target.mode === "new" && target.from) return target.from;
    const botId = target.mode === "new" ? target.botId : target.routine.botId;
    return openingDraft(initial, botId, store.routines, now, complete);
  });
  const [opened, setOpened] = useState(left?.opened ?? draft);
  // Bumped when the draft's words are replaced, so the text fields show the new ones.
  const [written, setWritten] = useState(0);
  const offered = bots.filter((each) => shown.includes(each) || each.id === draft.botId);
  const tried = useRef<{ key: string; form: string } | null>(null);
  const [save, setSave] = useState<Save>(() => resumedSave(left, initial));
  const [gone, setGone] = useState(false);
  const [mine, setMine] = useState<RoutineDraft["mine"]>(left?.mine ?? null);
  const [gateway, setGateway] = useState(connection.gatewayId);
  const [openedTarget] = useState(connection.target);
  const stamp = { gatewayId: gateway, target: openedTarget };
  const [openedAt] = useState(connection.connectedAt);
  const animation = useSheetAnimation();
  // On the folded Duo the stack stops drawing its bar once the keyboard has been up, and never draws
  // it again. A new stack once the keyboard is gone has its bar; no one is typing by then. Elsewhere
  // the bar is fine, and a new stack would only scroll the form back to the top. Return in Name hides
  // the keyboard on the way to Instruction, and a new stack then would take Instruction's focus.
  const shape = useContext(VerticalBarHost)?.shape;
  const folded = shape?.hasHinge === true && shape.sizeClass === "compact";
  const [stackKey, setStackKey] = useState(0);
  const toInstruction = useRef(false);
  useEffect(() => {
    if (!folded) return;
    const shown = Keyboard.addListener("keyboardDidShow", () => {
      toInstruction.current = false;
    });
    const hidden = Keyboard.addListener("keyboardDidHide", () => {
      if (!toInstruction.current) setStackKey((key) => key + 1);
    });
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, [folded]);
  const formBottom = useRef(0);
  const [covered, setCovered] = useState(0);
  const updateCovered = useCallback(() => {
    const keyboard = keyboardNow();
    setCovered(keyboard ? Math.max(0, formBottom.current - keyboard.screenY) : 0);
  }, []);
  useEffect(() => {
    // A keyboard can resize alone. Wait for the form to finish shrinking before measuring its overlap.
    const shown = Keyboard.addListener("keyboardDidShow", updateCovered);
    const changed = Keyboard.addListener("keyboardDidChangeFrame", updateCovered);
    const hidden = Keyboard.addListener("keyboardDidHide", updateCovered);
    return () => {
      shown.remove();
      changed.remove();
      hidden.remove();
    };
  }, [updateCovered]);
  const [path, setPath] = useState<string[]>([]);
  const [tzQuery, setTzQuery] = useState("");
  const tzSearch = useNativeState("");
  const [moreOpen, setMoreOpen] = useState(() => draft.cron.trim() !== "");
  const [yoursOpen, setYoursOpen] = useState(false);
  const attempt = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nameRef = useRef<TextFieldRef>(null);
  const textRef = useRef<TextFieldRef>(null);
  const countRef = useRef<TextFieldRef>(null);
  const cronRef = useRef<TextFieldRef>(null);

  useEffect(
    () => () => {
      attempt.current += 1;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  if (gateway === null && connection.gatewayId !== null && connection.connectedAt === openedAt)
    setGateway(connection.gatewayId);
  useEffect(() => {
    if (gateway === null && connection.connectedAt !== openedAt) onClose();
  }, [gateway, connection.connectedAt, openedAt, onClose]);
  const replaced =
    (gateway !== null && connection.gatewayId !== null && connection.gatewayId !== gateway) ||
    connection.pairingId !== pairingId;
  useEffect(() => {
    if (replaced) onClose();
  }, [replaced, onClose]);

  const found = problems(draft, nowMs());
  // A field still as it opened, empty on a new routine, asks for nothing yet: Save waits for it.
  const errors = {
    ...found,
    name: draft.name === opened.name ? undefined : found.name,
    text: draft.text === opened.text ? undefined : found.text,
  };
  const valid = Object.keys(found).length === 0;
  const bot = bots.find((each) => each.id === draft.botId);
  const botName = redact(bot?.name ?? draft.botId);
  const deleted = id !== null && (gone || removed || (read.status === "ready" && !read.value));
  const saving = !deleted && save.status === "saving";
  const busy = saving || (!deleted && save.status === "unknown");

  const newBotMissing = mode.mode === "new" && !busy && !bot;
  useEffect(() => {
    if (newBotMissing) onClose();
  }, [newBotMissing, onClose]);
  useLayoutEffect(() => {
    if (deleted) attempt.current += 1;
  }, [deleted]);

  const dirty = mine !== null || JSON.stringify(draft) !== JSON.stringify(opened);
  const keep = !deleted && (dirty || busy);
  const place = useMemo(
    () => ({
      gatewayId: gateway,
      pairingId,
      botId: draft.botId,
      id,
      from: id === null ? opened.text : undefined,
    }),
    [gateway, pairingId, draft.botId, id, opened.text],
  );
  const restore = (next: RoutineDraft) => {
    setLeft(next);
    setDraft(next.draft);
    setOpened(next.opened);
    setMine(next.mine);
    setOriginal(next.original);
    setAccepted(acceptedVersion(initial, next));
    setSave(resumedSave(next, initial));
    setMoreOpen(next.draft.cron.trim() !== "");
    setWritten((each) => each + 1);
  };
  if (waiting && loaded) {
    setWaiting(false);
    const next = drafts.routine(place);
    if (next && !keep && !deleted && !replaced) restore(next);
  }
  const kept = useRef(false);
  useLayoutEffect(() => {
    if (!loaded || replaced) return;
    if (!keep) {
      if (deleted || kept.current) drafts.setRoutine(place, null);
      kept.current = false;
      return;
    }
    kept.current = true;
    drafts.setRoutine(place, {
      draft,
      opened,
      original,
      mine,
      ...(save.status === "conflict" && { conflict: true }),
      ...(accepted &&
        place.id && {
          accepted: {
            ...fieldsOf(accepted),
            payload: accepted.payload,
            textCut: accepted.textCut,
            updatedAt: accepted.updatedAt,
          },
        }),
      ...((save.status === "saving" || save.status === "unknown") && {
        pending: { sent: save.sent, asked: save.asked },
      }),
    });
  }, [
    drafts,
    place,
    draft,
    opened,
    original,
    mine,
    accepted,
    save,
    keep,
    deleted,
    replaced,
    loaded,
  ]);

  const saved = (routine: Routine, created: boolean) => {
    // A recreation was submitted from Edit, but its pending save belongs to New.
    drafts.setRoutine(created ? { ...place, id: null, from: opened.text } : place, null);
    onSaved(routine, created);
  };

  const changed =
    save.status === "conflict"
      ? live && (live.updatedAt ?? 0) > (save.current.updatedAt ?? 0)
        ? live
        : save.current
      : live &&
          accepted &&
          !busy &&
          (accepted.textCut !== live.textCut ||
            accepted.payload !== live.payload ||
            // On an engine that keeps guards, any change since, even one undone field by field.
            (connection.routineGuards === true && accepted.change !== live.change) ||
            changedFields(fieldsOf(accepted), fieldsOf(live)).length > 0)
        ? live
        : null;

  const current = changed ?? live ?? accepted;
  const edit = !deleted && original && current ? { original, current } : undefined;
  const guard = edit && skipGuard(connection, edit.current);
  const set = (change: Partial<Draft>) => setDraft((each) => ({ ...each, ...change }));

  const submit = (against = accepted, asNew = mode.mode === "new") => {
    if (saving || (asNew && mode.mode === "edit" && !accepted?.canRecreate)) return;
    const missing = problems(draft, nowMs());
    const first = (["name", "text", "when", "cron"] as const).find((each) => missing[each]);
    if (first) {
      announce(missing[first]!);
      if (first === "cron") setMoreOpen(true);
      return;
    }
    const retry = !deleted && save.status === "unknown" ? save : null;
    const fields = retry ? { ...retry.sent } : fieldsOfDraft(draft);
    if (original && against && (against.payload !== "agentTurn" || against.textCut))
      fields.text = original.text;
    setAccepted(against);
    if (asNew && mode.mode === "edit") {
      setMode({ mode: "new", botId: draft.botId });
      setGone(false);
      setOriginal(null);
    }
    let asked: Asked;
    const currentAttempt = (attempt.current += 1);
    const sentOn = connection.gatewayId;
    const settle = (result: RoutineWrite) => {
      if (currentAttempt !== attempt.current || sentOn !== client.store.get().connection.gatewayId)
        return;
      if (result.status === "saved") saved(result.routine, asNew);
      else if (result.status === "deleted") {
        setSave({ status: "idle" });
        setGone(true);
      } else if (result.status === "unknown")
        setSave((each) =>
          each.status === "unknown"
            ? each
            : {
                status: "unknown",
                error: result.error,
                sent: fields,
                asked,
                check: { status: "idle" },
              },
        );
      else {
        if (result.status === "refused") tried.current = null;
        setSave(result);
      }
    };
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    const timer = setTimeout(() => {
      if (currentAttempt === attempt.current)
        setSave((each) =>
          each.status === "saving"
            ? {
                status: "unknown",
                error: "No answer in 30 seconds.",
                sent: fields,
                asked,
                check: { status: "idle" },
              }
            : each,
        );
    }, ANSWER_MS);
    timerRef.current = timer;
    let request: Promise<RoutineWrite>;
    if (!asNew && mode.mode === "edit" && original && against) {
      asked = { id: mode.routine.id, original, expected: fieldsOf(against) };
      request = send({
        type: "updateRoutine",
        ...asked,
        edit: fields,
        expected: { ...asked.expected, updatedAt: against.updatedAt },
        ...guard,
        stamp,
      });
    } else {
      const input = { ...fields, botId: draft.botId };
      const form = JSON.stringify([stamp.gatewayId, input]);
      if (retry && "key" in retry.asked) tried.current = { key: retry.asked.key, form };
      if (tried.current?.form !== form) tried.current = { key: randomId(), form };
      asked = { key: tried.current.key };
      request = send({ type: "createRoutine", input, key: asked.key, reuseKey: true, stamp });
    }
    setSave({ status: "saving", asked, sent: fields });
    void request
      .then(settle, (error: unknown) => settle({ status: "unknown", error: errorText(error) }))
      .finally(() => {
        clearTimeout(timer);
        if (timerRef.current === timer) timerRef.current = null;
      });
  };

  const check = async () => {
    if (save.status !== "unknown") return;
    const { sent, asked } = save;
    const currentAttempt = attempt.current;
    const at = (next: Check) =>
      setSave((each) =>
        currentAttempt === attempt.current && each.status === "unknown"
          ? { ...each, check: next }
          : each,
      );
    at({ status: "checking" });
    try {
      const found =
        "key" in asked
          ? await send({
              type: "checkRoutineCreate",
              key: asked.key,
              reuseKey: true,
              input: sent,
              stamp,
            })
          : await send({
              type: "checkRoutineUpdate",
              ...asked,
              edit: sent,
              stamp,
            });
      if (currentAttempt !== attempt.current) return;
      if (found.status === "missing" && "key" in asked) return at({ status: "missing" });
      if (found.status === "missing") {
        setSave({ status: "idle" });
        setGone(true);
        return;
      }
      if (found.status === "unchanged") return at({ status: "unchanged" });
      if (found.status === "matches" && "key" in asked) return saved(found.routine, true);
      if (found.status === "matches") return at({ status: "matches", routine: found.routine });
      if ("key" in asked) {
        drafts.setRoutine(place, null);
        setMode({ mode: "edit", routine: found.routine });
        setOriginal(sent);
      }
      attempt.current += 1;
      setSave({ status: "conflict", current: found.routine });
    } catch (error) {
      at({ status: "failed", error: errorText(error) });
    }
  };

  const showTheirs = (current: Routine) => {
    const shown = { draft, base: original ?? fieldsOfDraft(draft) };
    const kept = mine ? mineSince(mine, shown) : shown;
    setMine(changedFields(kept.base, fieldsOfDraft(kept.draft)).length ? kept : null);
    const next = draftOf(current, now);
    setOpened(next);
    setDraft(next);
    setWritten((each) => each + 1);
    setOriginal(fieldsOf(current));
    setAccepted(current);
    setSave({ status: "idle" });
  };

  const botZones = useMemo(
    () => [
      ...new Set(
        store.routines
          .filter((each) => each.botId === draft.botId && each.schedule.tz)
          .map((each) => each.schedule.tz!),
      ),
    ],
    [store.routines, draft.botId],
  );
  const allZones = useMemo(() => allTimeZones(), []);
  const filteredZones = useMemo(() => {
    const query = tzQuery.trim().toLowerCase();
    const list = allZones.filter((zone) => !botZones.includes(zone));
    const matches = query
      ? list.filter(
          (zone) =>
            zone.toLowerCase().includes(query) || zoneCity(zone).toLowerCase().includes(query),
        )
      : list;
    return matches.slice(0, MAX_SHOWN_ZONES);
  }, [allZones, botZones, tzQuery]);

  const showZone =
    !draft.locked &&
    (draft.cron.trim() !== "" || (draft.when !== "every" && draft.when !== "once"));
  const skip =
    edit && !errors.when && !errors.cron
      ? skipPreview(edit, scheduleOf(draft), openedNow ?? now, !!guard)
      : null;
  const coming =
    !draft.locked && !errors.when && !errors.cron
      ? schedulePreview(draft, openedNow ?? now, on, engine, edit)
      : null;
  // A paused routine stays paused when it is saved, so it is promised no run.
  const preview =
    skip?.next ??
    (coming?.hasNext && edit && !edit.current.enabled ? PAUSED : coming?.text) ??
    null;
  const autoZone = `Auto-detect (${zoneCity(viewerZone())})`;
  const zoneWords = (zone: string) => `${zoneCity(zone)} (${zone})`;

  // What was typed is never dropped by a stray Cancel or swipe: a changed draft asks first, in the
  // desktop's words (#5864). While a save is on its way nothing closes, as the Cancel it disables.
  const asks = (admin || deleted) && (dirty || busy);
  const owner = useRef({});
  useEffect(() => () => dismissSheet(owner.current), []);
  const discard = () => {
    drafts.setRoutine(place, null);
    onClose();
  };
  const close = () => {
    if (saving) return;
    if (!asks) return onClose();
    showSheet(
      owner.current,
      {
        title: "Discard changes?",
        message: "Your changes to this routine haven't been saved.",
        options: ["Discard", "Keep editing"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
        userInterfaceStyle: scheme,
      },
      (choice) => {
        if (choice === 0) discard();
      },
    );
  };

  const rows = [listRowBackground(c["bg-bubble"])];
  const look = [scrollContentBackground("hidden"), background(c.bg), tint(NATIVE_ACCENT)];
  const muted = [foregroundStyle(c["text-muted"])];
  const danger = [foregroundStyle(c.danger)];
  const strong = [bold()];
  const off = [disabled(busy)];
  const fileCount = draft.files?.length ?? 0;

  const banners = (
    <>
      {left && keep && (
        <Section modifiers={rows}>
          <Text testID="routine-editor-draft" modifiers={muted}>
            Your draft from this iPhone.
          </Text>
        </Section>
      )}
      {save.status === "refused" && (
        <Banner tone="danger" testID="routine-editor-refused">
          <Text modifiers={danger}>
            <Text modifiers={strong}>{`${who} didn't save this.`}</Text> {redact(save.error)}
          </Text>
        </Banner>
      )}
      {save.status === "not-sent" && (
        <Banner tone="warn" testID="routine-editor-offline">
          <Text>
            <Text modifiers={strong}>Not saved.</Text>{" "}
            {save.reason === "offline"
              ? `Clawtrate isn't connected to ${on}, so nothing was sent.`
              : save.reason === "changed"
                ? "The connection changed since this was opened, so nothing was sent."
                : save.reason === "gateway"
                  ? "This changed while you were editing, so nothing was sent. Try again."
                  : "This connection can't change routines."}
          </Text>
        </Banner>
      )}
      {save.status === "unknown" && !deleted && (
        <Banner tone="warn" testID="routine-editor-unknown">
          {save.check.status === "matches" ? (
            <Text>
              <Text modifiers={strong}>
                {`${redact(save.check.routine.name)} now reads as you typed it.`}
              </Text>{" "}
              That may be your save, or the same change made elsewhere.
            </Text>
          ) : save.check.status === "unchanged" ? (
            <Text>
              <Text modifiers={strong}>{`${who} still has this routine as it was.`}</Text> The save
              may not have arrived yet. Check again in a moment.
            </Text>
          ) : save.check.status === "missing" ? (
            <Text>
              <Text modifiers={strong}>{`${who} has no routine from this form yet.`}</Text> The save
              may still arrive.
            </Text>
          ) : (
            <Text>
              <Text modifiers={strong}>Not confirmed.</Text>{" "}
              {`${redact(save.error)} This may or may not have saved. ${
                save.check.status === "failed"
                  ? `Couldn't check: ${redact(save.check.error)}`
                  : `Check what ${on} has before saving again.`
              }`}
            </Text>
          )}
          {save.check.status !== "matches" && (
            <Button
              testID="routine-editor-check"
              label={
                save.check.status === "checking"
                  ? `Checking what ${on} has…`
                  : save.check.status === "idle"
                    ? "Check now"
                    : "Check again"
              }
              onPress={() => void check()}
              modifiers={[disabled(save.check.status === "checking")]}
            />
          )}
          {save.check.status === "matches" && <Button label="Close" onPress={discard} />}
          {(save.check.status === "missing" || save.check.status === "unchanged") && admin && (
            <Button
              testID="routine-editor-save-again"
              label="Save again"
              onPress={() => submit()}
            />
          )}
        </Banner>
      )}
      {changed && !deleted && (
        <Banner tone="warn" testID="routine-editor-changed">
          <Text>
            <Text modifiers={strong}>This routine was changed elsewhere</Text> while you were
            editing.
          </Text>
          <Button
            testID="routine-editor-show-theirs"
            label="Show the new version"
            onPress={() => showTheirs(changed)}
          />
          {admin && (
            <Button
              testID="routine-editor-save-mine"
              label="Save mine anyway"
              onPress={() => submit(changed)}
            />
          )}
        </Banner>
      )}
      {deleted && (
        <Banner tone="warn" testID="routine-editor-deleted">
          <Text>
            <Text modifiers={strong}>This routine was deleted</Text> while you were editing.
          </Text>
          {admin && accepted?.canRecreate && (
            <>
              {fileCount > 0 && (
                <Text>{`The new routine will include ${fileCount} ${fileCount === 1 ? "file" : "files"}.`}</Text>
              )}
              <Button
                testID="routine-editor-recreate"
                label="Save as a new routine"
                onPress={() => submit(undefined, true)}
              />
            </>
          )}
          <Button label="Close" onPress={close} />
        </Banner>
      )}
    </>
  );

  const whenFooter = (errors.when || preview || mode.mode === "new") && (
    <VStack alignment="leading" spacing={4}>
      {errors.when && (
        <Text testID="routine-when-error" modifiers={danger}>
          {errors.when}
        </Text>
      )}
      {preview && (
        <Text testID="routine-preview" modifiers={muted}>
          {preview}
        </Text>
      )}
      {skip && <Text modifiers={muted}>{skip.line}</Text>}
      {mode.mode === "new" && (
        <Text modifiers={muted}>
          It runs first at its next time; creating it doesn&apos;t run it.
        </Text>
      )}
    </VStack>
  );

  const when = draft.locked ? (
    <Section
      modifiers={rows}
      title="When"
      footer={
        <Text modifiers={muted}>
          This schedule can&apos;t be changed in this editor. You can rename the routine and change
          its instruction here. To run it at other times, make a new routine and delete this one.
        </Text>
      }
    >
      <Text
        testID="routine-locked"
        modifiers={scheduleWords(draft.locked).written ? [font({ design: "monospaced" })] : []}
      >
        {scheduleWords(draft.locked).text}
        {draft.locked.tz ? `, ${zoneCity(draft.locked.tz)}` : ""}
      </Text>
    </Section>
  ) : (
    <Section modifiers={rows} {...(whenFooter && { footer: whenFooter })}>
      {draft.cron.trim() ? (
        <Text modifiers={muted}>Set by the cron expression under More.</Text>
      ) : (
        <>
          <Picker
            testID="routine-when"
            label="When"
            selection={draft.when}
            onSelectionChange={(kind) => setDraft((each) => withKind(each, kind))}
            modifiers={off}
          >
            {SCHEDULE_KINDS.map(([kind, label]) => (
              <Text key={kind} testID={`routine-when-${kind}`} modifiers={[tag(kind)]}>
                {label}
              </Text>
            ))}
          </Picker>
          {draft.when === "weekly" && (
            <Picker
              testID="routine-day"
              label="Day"
              selection={draft.days[0] ?? 1}
              onSelectionChange={(day) => set({ days: [day] })}
              modifiers={off}
            >
              {WEEK_DAYS.map(([day]) => (
                <Text key={day} testID={`routine-day-${day}`} modifiers={[tag(day)]}>
                  {DAY_NAMES[day]}
                </Text>
              ))}
            </Picker>
          )}
          {draft.when === "days" &&
            WEEK_DAYS.map(([day, label]) => {
              const selected = draft.days.includes(day);
              return (
                <Toggle
                  key={day}
                  testID={`routine-day-${day}`}
                  label={label}
                  isOn={selected}
                  onIsOnChange={() =>
                    set({
                      days: selected
                        ? draft.days.filter((each) => each !== day)
                        : [...draft.days, day],
                    })
                  }
                  modifiers={off}
                />
              );
            })}
          {draft.when === "every" && (
            <>
              <LabeledContent label="Every">
                <Field
                  key={`count-${written}`}
                  ref={countRef}
                  testID="routine-count"
                  placeholder="30"
                  value={draft.count}
                  onChange={(count) => set({ count })}
                  modifiers={[keyboardType("numeric"), ...off]}
                />
              </LabeledContent>
              <Picker
                testID="routine-unit"
                label="Unit"
                selection={draft.unit}
                onSelectionChange={(unit) => set({ unit })}
                modifiers={[pickerStyle("segmented"), ...off]}
              >
                {(["minutes", "hours"] as const).map((unit) => (
                  <Text key={unit} testID={`routine-unit-${unit}`} modifiers={[tag(unit)]}>
                    {unit}
                  </Text>
                ))}
              </Picker>
            </>
          )}
          {draft.when === "once" && (
            <DatePicker
              testID="routine-date"
              title="On"
              displayedComponents={["date"]}
              {...withSelection(pickerDate(draft.date))}
              onDateChange={(picked) => set({ date: dateOf(picked) })}
              modifiers={off}
            />
          )}
          {draft.when !== "every" && (
            // The lighthouse scene is React Native: its drag, ticks and sun stay as they are.
            // Presented in the sheet, it needs its own root for its gestures.
            <RNHostView matchContents={{ vertical: true }}>
              <GestureHandlerRootView>
                <RoutineTime
                  editable={!busy}
                  value={draft.time}
                  onChangeText={(time) => set({ time })}
                />
              </GestureHandlerRootView>
            </RNHostView>
          )}
        </>
      )}
    </Section>
  );

  const zone = showZone && (
    <Section
      modifiers={rows}
      {...(draft.tz === "auto" && {
        footer: (
          <Text modifiers={muted}>
            Writes this device&apos;s zone, {viewerZone()}. It does not follow the device later.
          </Text>
        ),
      })}
    >
      <NavigationLink value={ZONES} testID="routine-tz-picker" modifiers={off}>
        <LabeledContent label="Time zone">
          <Text>{draft.tz === "auto" ? autoZone : zoneWords(draft.tz)}</Text>
        </LabeledContent>
      </NavigationLink>
    </Section>
  );

  const more = (
    <Section modifiers={rows}>
      <DisclosureGroup
        testID="routine-more"
        label="More"
        isExpanded={moreOpen}
        onIsExpandedChange={setMoreOpen}
      >
        {!draft.locked && (
          <LabeledContent label="Cron expression">
            <Field
              key={`cron-${written}`}
              ref={cronRef}
              testID="routine-cron"
              placeholder="0 8 * * 1-5"
              value={draft.cron}
              onChange={(cron) => set({ cron })}
              modifiers={[
                font({ design: "monospaced" }),
                autocorrectionDisabled(),
                textInputAutocapitalization("never"),
                ...off,
              ]}
            />
          </LabeledContent>
        )}
        {!draft.locked && errors.cron && (
          <Text testID="routine-cron-error" modifiers={danger}>
            {errors.cron}
          </Text>
        )}
        {mode.mode === "new" ? (
          <Picker
            testID="routine-target"
            label="Runs in"
            selection={draft.target}
            onSelectionChange={(value) => set({ target: value })}
            modifiers={off}
          >
            {ENGINE_TARGETS.map(([value, words]) => (
              <Text key={value} testID={`routine-target-${value}`} modifiers={[tag(value)]}>
                {words}
              </Text>
            ))}
          </Picker>
        ) : (
          <LabeledContent label="Runs in">
            <Text modifiers={muted}>
              {ENGINE_TARGETS.find(([value]) => value === draft.target)?.[1] ?? ""}
            </Text>
          </LabeledContent>
        )}
      </DisclosureGroup>
    </Section>
  );

  const yours = mine && (
    <Section modifiers={rows}>
      <DisclosureGroup
        testID="routine-your-version"
        label="Your version"
        isExpanded={yoursOpen}
        onIsExpandedChange={setYoursOpen}
      >
        <Text>
          <Text modifiers={strong}>{redact(mine.draft.name)}</Text>
          {` · ${whenWords(fieldsOfDraft(mine.draft))}`}
        </Text>
        <Text modifiers={muted}>{redact(mine.draft.text)}</Text>
        <Button
          testID="routine-use-mine"
          label="Use my version"
          onPress={() => {
            setDraft(mineOver(draft, mine));
            setWritten((each) => each + 1);
          }}
          modifiers={off}
        />
      </DisclosureGroup>
    </Section>
  );

  if (replaced || newBotMissing) return null;
  return (
    // React Native's page sheet, not SwiftUI's: on the folded Duo's short screen SwiftUI's sheet
    // rose over the keyboard past the top of the screen and stayed there.
    <Modal
      visible
      supportedOrientations={SHEET_TURNS}
      animationType={animation}
      presentationStyle="pageSheet"
      allowSwipeDismissal={!saving && !asks}
      onRequestClose={close}
    >
      <Host style={{ flex: 1, backgroundColor: c.bg }} colorScheme={scheme}>
        {/* The bar's Cancel takes the label colour of the app's other bar items; the form tints its
        controls, and Save, with the accent. */}
        <NavigationStack
          key={stackKey}
          path={path}
          onPathChange={setPath}
          modifiers={[environment("colorScheme", scheme), tint(c.text)]}
        >
          <Toolbar>
            <Form
              testID="routine-editor"
              modifiers={[
                navigationTitle(mode.mode === "new" ? "New routine" : "Edit routine"),
                navigationBarTitleDisplayMode("inline"),
                scrollDismissesKeyboard("immediately"),
                // Done floats over the form. Measure outside the padding so the inset cannot feed back.
                padding({ bottom: covered }),
                onGeometryChange(({ y, height }) => {
                  formBottom.current = y + height;
                  updateCovered();
                }),
                ...look,
              ]}
            >
              {!loaded ? (
                <Banner tone="warn" testID="routine-editor-unread">
                  <Text>Couldn't read saved drafts on this iPhone.</Text>
                  <Button
                    testID="routine-editor-retry"
                    label="Try again"
                    onPress={() => drafts.reload().catch(() => {})}
                  />
                </Banner>
              ) : (
                <>
                  {banners}
                  <Section
                    modifiers={rows}
                    {...(mode.mode === "edit" && {
                      footer: (
                        <Text modifiers={muted}>To run it on another bot, make a new routine.</Text>
                      ),
                    })}
                  >
                    {mode.mode === "new" ? (
                      <Picker
                        testID="routine-bot-picker"
                        label="Bot"
                        selection={draft.botId}
                        onSelectionChange={(botId) => {
                          if (botId === draft.botId) return;
                          const next = drafts.routine({ ...place, botId });
                          if (next) {
                            restore(next);
                          } else {
                            if (keep) drafts.setRoutine(place, null);
                            setDraft(forBot(draft, botId, store.routines, complete));
                          }
                        }}
                        modifiers={off}
                      >
                        {offered.map((each) => (
                          <Text
                            key={each.id}
                            testID={`routine-bot-${redact(each.id)}`}
                            modifiers={[tag(each.id)]}
                          >
                            {redact(each.name)}
                          </Text>
                        ))}
                      </Picker>
                    ) : (
                      <LabeledContent label="Bot">
                        <Text>{botName}</Text>
                      </LabeledContent>
                    )}
                  </Section>
                  <Section modifiers={rows} title="Name">
                    <Field
                      key={`name-${written}`}
                      ref={nameRef}
                      testID="routine-name"
                      placeholder="Morning check-in"
                      maxLength={MAX_NAME_CHARS}
                      value={draft.name}
                      onChange={(name) => set({ name })}
                      modifiers={[
                        submitLabel(mode.mode === "edit" ? "done" : "next"),
                        onSubmit(() => {
                          if (mode.mode !== "new") return;
                          toInstruction.current = true;
                          void textRef.current?.focus();
                        }),
                        disabled(busy || !!theirs),
                        ...onlyRead,
                      ]}
                    />
                    {/* A row, not a footer: a footer coming and going rebuilds the section, and the
                field being typed in loses the keyboard. */}
                    {errors.name && (
                      <Text testID="routine-name-error" modifiers={danger}>
                        {errors.name}
                      </Text>
                    )}
                  </Section>
                  <Section modifiers={rows} title="Instruction">
                    <Field
                      key={`text-${written}`}
                      ref={textRef}
                      testID="routine-instruction"
                      placeholder={`What should ${botName} do each time?`}
                      axis="vertical"
                      value={draft.text}
                      onChange={(text) => set({ text })}
                      modifiers={[disabled(busy || !!theirs), ...onlyRead]}
                    />
                    {errors.text && (
                      <Text testID="routine-instruction-error" modifiers={danger}>
                        {errors.text}
                      </Text>
                    )}
                    {theirs && (
                      <Text testID="routine-theirs" modifiers={muted}>
                        {redact(theirs.why)}
                      </Text>
                    )}
                  </Section>
                  {when}
                  {zone}
                  {more}
                  {yours}
                </>
              )}
            </Form>
            <Toolbar.Content>
              {/* The instruction and the number pad have no key that puts the keyboard away. */}
              <ToolbarItem placement="keyboard">
                <HStack>
                  <Spacer />
                  <Button
                    testID="routine-editor-done"
                    label="Done"
                    onPress={() => {
                      for (const field of [nameRef, textRef, countRef, cronRef])
                        void field.current?.blur();
                    }}
                  />
                </HStack>
              </ToolbarItem>
              <ToolbarItem placement="cancellationAction">
                <Button
                  testID="routine-editor-cancel"
                  label="Cancel"
                  onPress={close}
                  modifiers={[disabled(saving)]}
                />
              </ToolbarItem>
              {loaded && admin && save.status !== "unknown" && !deleted && !changed && (
                <ToolbarItem placement="confirmationAction">
                  <Button
                    testID="routine-editor-save"
                    label={saving ? "Saving…" : "Save"}
                    onPress={() => submit()}
                    modifiers={[tint(c.accent), disabled(saving || !valid)]}
                  />
                </ToolbarItem>
              )}
            </Toolbar.Content>
          </Toolbar>
          <NavigationDestination value={ZONES}>
            <Form
              testID="routine-tz-list"
              modifiers={[
                navigationTitle("Time zone"),
                navigationBarTitleDisplayMode("inline"),
                searchable(tzSearch, {
                  prompt: "Filter city or zone",
                  onChange: setTzQuery,
                }),
                ...look,
              ]}
            >
              <Section modifiers={rows}>
                <Picker
                  testID="routine-tz"
                  label="Time zone"
                  selection={draft.tz}
                  onSelectionChange={(tz) => {
                    set({ tz, tzChosen: true });
                    setPath([]);
                  }}
                  modifiers={[pickerStyle("inline"), ...off]}
                >
                  <Text testID="routine-tz-auto" modifiers={[tag("auto")]}>
                    {autoZone}
                  </Text>
                  {[...botZones, ...filteredZones].map((each) => (
                    <Text key={each} testID={`routine-tz-${each}`} modifiers={[tag(each)]}>
                      {zoneWords(each)}
                    </Text>
                  ))}
                </Picker>
              </Section>
            </Form>
          </NavigationDestination>
        </NavigationStack>
      </Host>
    </Modal>
  );
}

const withSelection = (selection: Date | undefined) => (selection ? { selection } : {});
