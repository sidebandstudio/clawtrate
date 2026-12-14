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
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import {
  draftOf,
  ENGINE_TARGETS,
  fieldsOfDraft,
  forBot,
  MAX_NAME_CHARS,
  mineOver,
  openingDraft,
  problems,
  SCHEDULE_KINDS,
  schedulePreview,
  WEEK_DAYS,
  whenWords,
  type Draft,
  type Problems,
} from "../../../../packages/ui/src/routines/draft.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import {
  scheduleWords,
  viewerZone,
  zoneCity,
} from "../../../../packages/ui/src/routines/schedule.ts";
import { atStart, machineName } from "../../../../packages/ui/src/format.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { CheckIcon, ChevronIcon, CloseIcon } from "./icons.tsx";
import { KeyboardPadding } from "./KeyboardPadding.tsx";
import { useSheetAnimation } from "./motion.ts";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "./ScreenFrame.tsx";
import { Button, Choice, PageTitle, RoundButton, SHEET_TURNS, Txt } from "./ui.tsx";

export type RoutineEditorTarget =
  { mode: "new"; botId: string } | { mode: "edit"; routine: Routine };

const ANSWER_MS = 30_000;
const MAX_SHOWN_ZONES = 40;

type Check =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "missing" }
  | { status: "unchanged" }
  | { status: "matches"; routine: Routine }
  | { status: "failed"; error: string };

type Save =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "refused"; error: string }
  | { status: "not-sent"; reason: "admin" | "offline" | "gateway" | "changed" }
  | { status: "unknown"; error: string; sent: RoutineFields; asked: Asked; check: Check }
  | { status: "conflict"; current: Routine };

type Asked = { key: string } | { id: string; original: RoutineFields; expected: RoutineFields };

const nowMs = () => Date.now();
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const announce = (text: string) =>
  AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });

function allTimeZones(): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  if (typeof intl.supportedValuesOf === "function") {
    try {
      return intl.supportedValuesOf("timeZone");
    } catch {
      return [viewerZone()];
    }
  }
  return [viewerZone()];
}

type Measurable = {
  measureInWindow: (cb: (x: number, y: number, width: number, height: number) => void) => void;
  isFocused?: () => boolean;
};

function reveal(
  field: Measurable | null,
  group: Measurable | null,
  view: Pick<ComponentRef<typeof ScrollView>, "measureInWindow" | "scrollTo"> | null,
  scrollY: number,
  focused = false,
) {
  if (!view || (!focused && !field?.isFocused?.())) return;
  view.measureInWindow((_vx, viewY, _vw, viewHeight) =>
    (group ?? field)?.measureInWindow((_gx, top) => {
      const target = field ?? group;
      target?.measureInWindow((_x, y, _w, height) => {
        if (viewHeight <= 0) return;
        const gap = 12;
        const above = top - (viewY + gap);
        const below = y + height + gap - (viewY + viewHeight);
        const fits = y + height - top + 2 * gap <= viewHeight;
        const shift = !fits ? below : above < 0 ? above : Math.max(0, below);
        if (shift !== 0) view.scrollTo({ y: Math.max(0, scrollY + shift), animated: true });
      });
    }),
  );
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
    <View
      testID={testID}
      style={{
        backgroundColor: c[tone === "danger" ? "danger-soft" : "warn-soft"],
        borderRadius: S["radius-md"],
        padding: S["space-3"],
        gap: S["space-2"],
      }}
    >
      {children}
    </View>
  );
}

function Disclosure({
  label,
  open,
  onToggle,
  testID,
  children,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  testID: string;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <View style={{ gap: S["space-2"] }}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={() => onToggle()}
        style={{
          minHeight: TOUCH.taskRow,
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-2"],
          alignSelf: "flex-start",
        }}
      >
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={c["text-muted"]} />
        </View>
        <Txt weight="medium" color="text-muted">
          {label}
        </Txt>
      </Pressable>
      {open && children}
    </View>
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
  const sheet = useSheetAnimation();
  const { fontScale } = useWindowDimensions();
  const stack = stacked(fontScale);
  const { client, send, redact } = useRuntime();
  const { connection, bots, routines: store } = state;
  const shown = listedBots(state);
  const admin = connection.status === "connected" && connection.canAdmin;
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
  const [original, setOriginal] = useState<RoutineFields | null>(() =>
    initial ? fieldsOf(initial) : null,
  );
  const [accepted, setAccepted] = useState(initial);
  const complete = store.omitted === 0;
  const [draft, setDraft] = useState<Draft>(() =>
    openingDraft(
      initial,
      (target.mode === "new" && target.botId) ||
        (shown.find((each) => each.isDefault) ?? shown[0])?.id ||
        "main",
      store.routines,
      now,
      complete,
    ),
  );
  const offered = bots.filter((each) => shown.includes(each) || each.id === draft.botId);
  const key = useRef(randomId());
  const [save, setSave] = useState<Save>({ status: "idle" });
  const [gone, setGone] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [mine, setMine] = useState<{ draft: Draft; base: RoutineFields } | null>(null);
  const [gateway, setGateway] = useState(connection.gatewayId);
  const [openedTarget] = useState(connection.target);
  const stamp = { gatewayId: gateway, target: openedTarget };
  const [openedAt] = useState(connection.connectedAt);
  const [botsOpen, setBotsOpen] = useState(false);
  const [tzOpen, setTzOpen] = useState(false);
  const [tzQuery, setTzQuery] = useState("");
  const [moreOpen, setMoreOpen] = useState(() => draft.cron.trim() !== "");
  const [yoursOpen, setYoursOpen] = useState(false);
  const attempt = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollY = useRef(0);
  const focusedField = useRef<{
    input: ComponentRef<typeof TextInput> | null;
    group: ComponentRef<typeof View> | null;
  }>({ input: null, group: null });
  const nameRef = useRef<ComponentRef<typeof TextInput>>(null);
  const nameGroup = useRef<ComponentRef<typeof View>>(null);
  const textRef = useRef<ComponentRef<typeof TextInput>>(null);
  const textGroup = useRef<ComponentRef<typeof View>>(null);
  const countRef = useRef<ComponentRef<typeof TextInput>>(null);
  const timeRef = useRef<ComponentRef<typeof TextInput>>(null);
  const dateRef = useRef<ComponentRef<typeof TextInput>>(null);
  const whenGroup = useRef<ComponentRef<typeof View>>(null);
  const whenFieldsRef = useRef<ComponentRef<typeof View>>(null);
  const previewRef = useRef<ComponentRef<typeof View>>(null);
  const [whenChosen, setWhenChosen] = useState(0);
  const cronRef = useRef<ComponentRef<typeof TextInput>>(null);
  const cronGroup = useRef<ComponentRef<typeof View>>(null);
  const tzSearchRef = useRef<ComponentRef<typeof TextInput>>(null);
  const tzGroup = useRef<ComponentRef<typeof View>>(null);

  const trackFocus = (
    input: ComponentRef<typeof TextInput> | null,
    group: ComponentRef<typeof View> | null,
  ) => {
    focusedField.current = { input, group };
    reveal(input, group, scroller.current, scrollY.current, true);
    requestAnimationFrame(() => reveal(input, group, scroller.current, scrollY.current, true));
  };

  const clearFocus = (input: ComponentRef<typeof TextInput> | null) => {
    if (focusedField.current.input === input) focusedField.current = { input: null, group: null };
  };

  const dismissKeyboard = () => {
    Keyboard.dismiss?.();
  };

  useEffect(() => {
    if (whenChosen === 0 || !scroller.current) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        const top = whenFieldsRef.current ?? whenGroup.current;
        const bottom = previewRef.current ?? whenFieldsRef.current ?? whenGroup.current;
        if (bottom) reveal(bottom, top, scroller.current, scrollY.current, true);
      });
    });
    return () => {
      cancelAnimationFrame(outer);
      if (inner) cancelAnimationFrame(inner);
    };
  }, [whenChosen]);

  useEffect(() => {
    const shownSub = Keyboard.addListener("keyboardDidShow", () =>
      reveal(
        focusedField.current.input,
        focusedField.current.group,
        scroller.current,
        scrollY.current,
      ),
    );
    return () => {
      shownSub.remove();
      attempt.current += 1;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  if (gateway === null && connection.gatewayId !== null && connection.connectedAt === openedAt)
    setGateway(connection.gatewayId);
  useEffect(() => {
    if (gateway === null && connection.connectedAt !== openedAt) onClose();
  }, [gateway, connection.connectedAt, openedAt, onClose]);
  useEffect(() => {
    if (gateway !== null && connection.gatewayId !== null && connection.gatewayId !== gateway)
      onClose();
  }, [gateway, connection.gatewayId, onClose]);

  const errors: Problems = checkedAt === null ? {} : problems(draft, checkedAt, on);
  const bot = bots.find((each) => each.id === draft.botId);
  const botName = redact(bot?.name ?? draft.botId);
  const deleted = id !== null && (gone || removed || (read.status === "ready" && !read.value));
  const saving = !deleted && save.status === "saving";
  const busy = saving || (!deleted && save.status === "unknown");

  const newBotMissing = mode.mode === "new" && !busy && !bot;
  const closeMissingBot =
    newBotMissing && (bots.length === 0 || (target.mode === "new" && target.botId === draft.botId));
  const fallbackBotId =
    newBotMissing && !closeMissingBot
      ? ((shown.find((each) => each.isDefault) ?? shown[0])?.id ?? null)
      : null;
  useEffect(() => {
    if (closeMissingBot) onClose();
  }, [closeMissingBot, onClose]);
  if (fallbackBotId) setDraft((each) => forBot(each, fallbackBotId, store.routines, complete));
  useLayoutEffect(() => {
    if (deleted) attempt.current += 1;
  }, [deleted]);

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
            changedFields(fieldsOf(accepted), fieldsOf(live)).length > 0)
        ? live
        : null;

  const set = (change: Partial<Draft>) => setDraft((each) => ({ ...each, ...change }));

  const focusError = (found: Problems) => {
    const first = (["name", "text", "when", "cron"] as const).find((each) => found[each]);
    if (!first) return;
    announce(found[first]!);
    dismissKeyboard();
    if (first === "cron") setMoreOpen(true);
    const group =
      first === "name"
        ? nameGroup.current
        : first === "text"
          ? textGroup.current
          : first === "cron"
            ? cronGroup.current
            : whenGroup.current;
    if (group) {
      reveal(null, group, scroller.current, scrollY.current, true);
      requestAnimationFrame(() => reveal(null, group, scroller.current, scrollY.current, true));
    }
  };

  const submit = (against = accepted, asNew = mode.mode === "new") => {
    if (saving || (asNew && mode.mode === "edit" && !accepted?.canRecreate)) return;
    dismissKeyboard();
    const submittedAt = nowMs();
    setCheckedAt(submittedAt);
    const found = problems(draft, submittedAt, on);
    if (Object.keys(found).length > 0) {
      focusError(found);
      return;
    }
    const fields = fieldsOfDraft(draft);
    if (original && against && (against.payload !== "agentTurn" || against.textCut))
      fields.text = original.text;
    setAccepted(against);
    if (asNew && mode.mode === "edit") {
      setMode({ mode: "new", botId: draft.botId });
      setGone(false);
      setOriginal(null);
    }
    const asked: Asked =
      !asNew && mode.mode === "edit" && original && against
        ? { id: mode.routine.id, original, expected: fieldsOf(against) }
        : { key: key.current };
    const currentAttempt = (attempt.current += 1);
    const sentOn = connection.gatewayId;
    setSave({ status: "saving" });
    const settle = (result: RoutineWrite) => {
      if (currentAttempt !== attempt.current || sentOn !== client.store.get().connection.gatewayId)
        return;
      if (result.status === "saved") onSaved(result.routine, asNew);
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
      else setSave(result);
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
    const request =
      !asNew && mode.mode === "edit" && original && against
        ? send({
            type: "updateRoutine",
            id: mode.routine.id,
            original,
            edit: fields,
            expected: { ...fieldsOf(against), updatedAt: against.updatedAt },
            stamp,
          })
        : send({
            type: "createRoutine",
            input: { ...fields, botId: draft.botId },
            key: key.current,
            stamp,
          });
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
              input: sent,
              stamp,
            })
          : await send({ type: "checkRoutineUpdate", ...asked, edit: sent, stamp });
      if (currentAttempt !== attempt.current) return;
      if (found.status === "missing" && "key" in asked) return at({ status: "missing" });
      if (found.status === "missing") {
        setSave({ status: "idle" });
        setGone(true);
        return;
      }
      if (found.status === "unchanged") return at({ status: "unchanged" });
      if (found.status === "matches" && "key" in asked) return onSaved(found.routine, true);
      if (found.status === "matches") return at({ status: "matches", routine: found.routine });
      if ("key" in asked) {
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
    setMine({ draft, base: original ?? fieldsOfDraft(draft) });
    setDraft(draftOf(current, now));
    setOriginal(fieldsOf(current));
    setAccepted(current);
    setSave({ status: "idle" });
  };

  const bannerKey = [
    save.status === "refused" && "refused",
    save.status === "not-sent" && "not-sent",
    save.status === "unknown" && !deleted && "unknown",
    changed && !deleted && "changed",
    deleted && "deleted",
  ]
    .filter(Boolean)
    .join(" ");
  useEffect(() => {
    if (bannerKey) scroller.current?.scrollTo({ y: 0, animated: true });
  }, [bannerKey]);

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
  const preview =
    !draft.locked && !errors.when && !errors.cron
      ? schedulePreview(draft, checkedAt ?? now, on)
      : null;

  const inputStyle = {
    minHeight: TOUCH.large,
    paddingHorizontal: S["space-3"],
    paddingVertical: S["space-3"],
    borderRadius: S["radius-md"],
    backgroundColor: c["bg-inset"],
    color: c.text,
    fontFamily: FONTS.regular,
    fontSize: TOUCH.bodyText,
  };

  const normalizeTime = () => {
    const match = /^(\d):(\d{2})$/u.exec(draft.time.trim());
    if (match) set({ time: `0${match[1]}:${match[2]}` });
  };

  const close = () => {
    if (!saving) onClose();
  };

  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      presentationStyle="overFullScreen"
      visible
      animationType={sheet}
      onRequestClose={close}
    >
      <ScreenFrame
        testID="routine-editor"
        accessibilityViewIsModal
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        <KeyboardPadding style={{ flex: 1 }}>
          <ScreenScrollHeader bodyID="routine-editor-body">
            <ClockRow
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: S["space-3"],
                padding: S["space-4"],
              }}
            >
              <Pressable accessible={false} onPress={() => dismissKeyboard()} style={{ flex: 1 }}>
                <PageTitle testID="routine-editor-title">
                  {mode.mode === "new" ? "New routine" : "Edit routine"}
                </PageTitle>
              </Pressable>
              {!saving && (
                <RoundButton label="Close" testID="routine-editor-close" onPress={close}>
                  <CloseIcon color={c.text} />
                </RoundButton>
              )}
            </ClockRow>
          </ScreenScrollHeader>
          <ScrollView
            ref={scroller}
            testID="routine-editor-body"
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            onLayout={() =>
              reveal(
                focusedField.current.input,
                focusedField.current.group,
                scroller.current,
                scrollY.current,
              )
            }
            onScroll={(event) => {
              scrollY.current = event.nativeEvent.contentOffset.y;
            }}
            scrollEventThrottle={16}
            contentContainerStyle={{
              flexGrow: 1,
              paddingHorizontal: S["space-4"],
              paddingBottom: S["space-4"],
            }}
          >
            <Pressable
              accessible={false}
              onPress={() => dismissKeyboard()}
              style={{ flexGrow: 1, gap: S["space-4"] }}
            >
              {save.status === "refused" && (
                <Banner tone="danger" testID="routine-editor-refused">
                  <Txt accessibilityRole="alert" color="danger">
                    <Txt weight="strong" color="danger">
                      {who} didn&apos;t save this.
                    </Txt>{" "}
                    {redact(save.error)}
                  </Txt>
                </Banner>
              )}
              {save.status === "not-sent" && (
                <Banner tone="warn" testID="routine-editor-offline">
                  <Txt accessibilityRole="alert">
                    <Txt weight="strong">Not saved.</Txt>{" "}
                    {save.reason === "offline"
                      ? `Clawtrate isn't connected to ${on}, so nothing was sent.`
                      : save.reason === "changed"
                        ? "The connection changed since this was opened, so nothing was sent."
                        : save.reason === "gateway"
                          ? "This changed while you were editing, so nothing was sent. Try again."
                          : "This connection can't change routines."}
                  </Txt>
                </Banner>
              )}
              {save.status === "unknown" && !deleted && (
                <Banner tone="warn" testID="routine-editor-unknown">
                  <Txt accessibilityRole="alert">
                    {save.check.status === "matches" ? (
                      <>
                        <Txt weight="strong">
                          {redact(save.check.routine.name)} now reads as you typed it.
                        </Txt>{" "}
                        That may be your save, or the same change made elsewhere.
                      </>
                    ) : save.check.status === "unchanged" ? (
                      <>
                        <Txt weight="strong">{who} still has this routine as it was.</Txt> The save
                        may not have arrived yet. Check again in a moment.
                      </>
                    ) : save.check.status === "missing" ? (
                      <>
                        <Txt weight="strong">{who} has no routine from this form yet.</Txt> The save
                        may still arrive. Saving again makes a new routine, so if the first save
                        arrives too, there will be two.
                      </>
                    ) : (
                      <>
                        <Txt weight="strong">Not confirmed.</Txt> {redact(save.error)} This may or
                        may not have saved.{" "}
                        {save.check.status === "failed"
                          ? `Couldn't check: ${redact(save.check.error)}`
                          : `Check what ${on} has before saving again.`}
                      </>
                    )}
                  </Txt>
                  <View
                    style={{
                      flexDirection: stack ? "column" : "row",
                      flexWrap: "wrap",
                      gap: S["space-2"],
                    }}
                  >
                    {save.check.status !== "matches" && (
                      <Button
                        testID="routine-editor-check"
                        small
                        large={stack}
                        disabled={save.check.status === "checking"}
                        busy={save.check.status === "checking"}
                        label={
                          save.check.status === "checking"
                            ? `Checking what ${on} has…`
                            : save.check.status === "idle"
                              ? "Check now"
                              : "Check again"
                        }
                        onPress={() => void check()}
                      />
                    )}
                    {save.check.status === "matches" && (
                      <Button small large={stack} label="Close" onPress={onClose} />
                    )}
                    {save.check.status === "missing" && admin && (
                      <Button
                        testID="routine-editor-save-again"
                        small
                        large={stack}
                        label="Save again"
                        onPress={() => {
                          key.current = randomId();
                          submit();
                        }}
                      />
                    )}
                  </View>
                </Banner>
              )}
              {changed && !deleted && (
                <Banner tone="warn" testID="routine-editor-changed">
                  <Txt accessibilityRole="alert">
                    <Txt weight="strong">This routine was changed elsewhere</Txt> while you were
                    editing.
                  </Txt>
                  <View
                    style={{
                      flexDirection: stack ? "column" : "row",
                      flexWrap: "wrap",
                      gap: S["space-2"],
                    }}
                  >
                    <Button
                      testID="routine-editor-show-theirs"
                      small
                      large={stack}
                      label="Show the new version"
                      onPress={() => showTheirs(changed)}
                    />
                    {admin && (
                      <Button
                        testID="routine-editor-save-mine"
                        small
                        large={stack}
                        label="Save mine anyway"
                        onPress={() => submit(changed)}
                      />
                    )}
                  </View>
                </Banner>
              )}
              {deleted && (
                <Banner tone="warn" testID="routine-editor-deleted">
                  <Txt accessibilityRole="alert">
                    <Txt weight="strong">This routine was deleted</Txt> while you were editing.
                  </Txt>
                  <View
                    style={{
                      flexDirection: stack ? "column" : "row",
                      flexWrap: "wrap",
                      gap: S["space-2"],
                    }}
                  >
                    {admin && accepted?.canRecreate && (
                      <Button
                        testID="routine-editor-recreate"
                        small
                        large={stack}
                        label="Save as a new routine"
                        onPress={() => submit(undefined, true)}
                      />
                    )}
                    <Button small large={stack} label="Close" onPress={onClose} />
                  </View>
                </Banner>
              )}

              <View style={{ gap: S["space-2"] }}>
                <Txt weight="medium">Bot</Txt>
                {mode.mode === "new" ? (
                  <>
                    <Pressable
                      testID="routine-bot-picker"
                      accessibilityRole="button"
                      accessibilityLabel={`Bot, ${botName}`}
                      accessibilityState={{ expanded: botsOpen, disabled: busy }}
                      disabled={busy}
                      onPress={() => {
                        dismissKeyboard();
                        setBotsOpen((open) => !open);
                      }}
                      style={({ pressed }) => ({
                        minHeight: TOUCH.taskRow,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: S["space-2"],
                        paddingHorizontal: S["space-3"],
                        paddingVertical: S["space-2"],
                        borderRadius: S["radius-md"],
                        backgroundColor: pressed ? c["bg-selected"] : c["button-fill"],
                        borderWidth: 1,
                        borderColor: c["button-line"],
                      })}
                    >
                      <Txt weight="medium" style={{ flex: 1 }}>
                        {botName}
                      </Txt>
                      <View style={{ transform: [{ rotate: botsOpen ? "90deg" : "0deg" }] }}>
                        <ChevronIcon color={c["text-muted"]} />
                      </View>
                    </Pressable>
                    {botsOpen && (
                      <View
                        accessibilityRole="radiogroup"
                        accessibilityLabel="Bot"
                        style={{ gap: S["space-2"] }}
                      >
                        {offered.map((each) => (
                          <Choice
                            key={each.id}
                            testID={`routine-bot-${redact(each.id)}`}
                            label={redact(each.name)}
                            selected={draft.botId === each.id}
                            disabled={busy}
                            selectedAccessory={<CheckIcon color={c.text} />}
                            onPress={() => {
                              setDraft((current) =>
                                forBot(current, each.id, store.routines, complete),
                              );
                              setBotsOpen(false);
                            }}
                          />
                        ))}
                      </View>
                    )}
                  </>
                ) : (
                  <Txt color="text-muted">
                    {botName}. To run it on another bot, make a new routine.
                  </Txt>
                )}
              </View>

              <View ref={nameGroup} style={{ gap: S["space-2"] }}>
                <Txt weight="medium">Name</Txt>
                <TextInput
                  ref={nameRef}
                  testID="routine-name"
                  accessibilityLabel="Name"
                  placeholder="Morning check-in"
                  placeholderTextColor={c["text-faint"]}
                  keyboardAppearance={scheme}
                  maxLength={MAX_NAME_CHARS}
                  autoCorrect
                  returnKeyType={mode.mode === "edit" ? "done" : "next"}
                  submitBehavior={mode.mode === "edit" ? "blurAndSubmit" : "submit"}
                  editable={!busy}
                  value={draft.name}
                  onChangeText={(name) => set({ name })}
                  onFocus={() => trackFocus(nameRef.current, nameGroup.current)}
                  onBlur={() => clearFocus(nameRef.current)}
                  onSubmitEditing={() => {
                    if (mode.mode === "new") textRef.current?.focus();
                  }}
                  style={inputStyle}
                />
                {errors.name && (
                  <Txt testID="routine-name-error" color="danger" accessibilityRole="alert">
                    {errors.name}
                  </Txt>
                )}
              </View>

              <View ref={textGroup} style={{ gap: S["space-2"] }}>
                <Txt weight="medium">Instruction</Txt>
                <TextInput
                  ref={textRef}
                  testID="routine-instruction"
                  accessibilityLabel="Instruction"
                  placeholder={`What should ${botName} do each time?`}
                  placeholderTextColor={c["text-faint"]}
                  keyboardAppearance={scheme}
                  multiline
                  textAlignVertical="top"
                  editable={!busy}
                  value={draft.text}
                  onChangeText={(text) => set({ text })}
                  onFocus={() => trackFocus(textRef.current, textGroup.current)}
                  onBlur={() => clearFocus(textRef.current)}
                  onContentSizeChange={() =>
                    reveal(textRef.current, textGroup.current, scroller.current, scrollY.current)
                  }
                  style={[inputStyle, { minHeight: 112 }]}
                />
                {errors.text && (
                  <Txt testID="routine-instruction-error" color="danger" accessibilityRole="alert">
                    {errors.text}
                  </Txt>
                )}
              </View>

              {draft.locked ? (
                <View style={{ gap: S["space-2"] }}>
                  <Txt weight="medium">When</Txt>
                  <View
                    testID="routine-locked"
                    style={{
                      padding: S["space-3"],
                      borderRadius: S["radius-md"],
                      backgroundColor: c["bg-bubble"],
                      gap: S["space-1"],
                    }}
                  >
                    <Txt
                      style={
                        scheduleWords(draft.locked).written ? { fontFamily: FONTS.mono } : undefined
                      }
                    >
                      {scheduleWords(draft.locked).text}
                      {draft.locked.tz ? `, ${zoneCity(draft.locked.tz)}` : ""}
                    </Txt>
                    <Txt size={S["text-sm"]} color="text-muted">
                      This schedule can&apos;t be changed in this editor. You can rename the routine
                      and change its instruction here. To run it at other times, make a new routine
                      and delete this one.
                    </Txt>
                  </View>
                </View>
              ) : (
                <>
                  <View ref={whenGroup} style={{ gap: S["space-2"] }}>
                    <Txt weight="medium">When</Txt>
                    {draft.cron.trim() ? (
                      <Txt color="text-muted">Set by the cron expression under More.</Txt>
                    ) : (
                      <>
                        <View
                          accessibilityRole="radiogroup"
                          accessibilityLabel="When"
                          style={{ gap: S["space-2"] }}
                        >
                          {SCHEDULE_KINDS.map(([kind, label]) => (
                            <Choice
                              key={kind}
                              testID={`routine-when-${kind}`}
                              label={label}
                              selected={draft.when === kind}
                              disabled={busy}
                              selectedAccessory={<CheckIcon color={c.text} />}
                              onPress={() => {
                                dismissKeyboard();
                                set({ when: kind });
                                setWhenChosen((count) => count + 1);
                              }}
                            />
                          ))}
                        </View>

                        <View
                          ref={whenFieldsRef}
                          testID="routine-when-fields"
                          style={{ gap: S["space-2"] }}
                        >
                          {draft.when === "days" && (
                            <View
                              accessibilityLabel="Days"
                              style={{
                                flexDirection: "row",
                                flexWrap: "wrap",
                                gap: S["space-2"],
                                paddingTop: S["space-1"],
                              }}
                            >
                              {WEEK_DAYS.map(([day, label]) => {
                                const selected = draft.days.includes(day);
                                return (
                                  <Pressable
                                    key={day}
                                    testID={`routine-day-${day}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={label}
                                    accessibilityState={{ selected, disabled: busy }}
                                    disabled={busy}
                                    onPress={() => {
                                      dismissKeyboard();
                                      set({
                                        days: selected
                                          ? draft.days.filter((each) => each !== day)
                                          : [...draft.days, day],
                                      });
                                    }}
                                    style={({ pressed }) => ({
                                      minHeight: TOUCH.roundButton,
                                      minWidth: 48,
                                      paddingHorizontal: S["space-3"],
                                      borderRadius: 999,
                                      alignItems: "center",
                                      justifyContent: "center",
                                      backgroundColor: selected
                                        ? c["bg-inverse"]
                                        : pressed
                                          ? c["bg-selected"]
                                          : c["bg-bubble"],
                                    })}
                                  >
                                    <Txt
                                      weight={selected ? "strong" : "regular"}
                                      color={selected ? "text-inverse" : "text"}
                                      size={S["text-sm"]}
                                    >
                                      {label}
                                    </Txt>
                                  </Pressable>
                                );
                              })}
                            </View>
                          )}

                          {(draft.when === "daily" ||
                            draft.when === "weekdays" ||
                            draft.when === "days") && (
                            <View style={{ gap: S["space-1"], paddingTop: S["space-1"] }}>
                              <Txt size={S["text-sm"]} color="text-muted">
                                At (24-hour, HH:MM)
                              </Txt>
                              <TextInput
                                ref={timeRef}
                                testID="routine-time"
                                accessibilityLabel="At"
                                placeholder="08:00"
                                placeholderTextColor={c["text-faint"]}
                                keyboardType="numbers-and-punctuation"
                                keyboardAppearance={scheme}
                                autoCorrect={false}
                                editable={!busy}
                                value={draft.time}
                                onChangeText={(time) => set({ time })}
                                onBlur={() => {
                                  clearFocus(timeRef.current);
                                  normalizeTime();
                                }}
                                onFocus={() => trackFocus(timeRef.current, whenGroup.current)}
                                style={inputStyle}
                              />
                            </View>
                          )}

                          {draft.when === "every" && (
                            <View style={{ gap: S["space-2"], paddingTop: S["space-1"] }}>
                              <Txt size={S["text-sm"]} color="text-muted">
                                Every
                              </Txt>
                              <View
                                style={{
                                  flexDirection: stack ? "column" : "row",
                                  alignItems: stack ? "stretch" : "center",
                                  gap: S["space-2"],
                                }}
                              >
                                <TextInput
                                  ref={countRef}
                                  testID="routine-count"
                                  accessibilityLabel="Every"
                                  placeholder="30"
                                  placeholderTextColor={c["text-faint"]}
                                  keyboardType="number-pad"
                                  keyboardAppearance={scheme}
                                  editable={!busy}
                                  value={draft.count}
                                  onChangeText={(count) => set({ count })}
                                  onFocus={() => trackFocus(countRef.current, whenGroup.current)}
                                  onBlur={() => clearFocus(countRef.current)}
                                  style={[inputStyle, !stack && { width: 96 }]}
                                />
                                <View
                                  accessibilityRole="radiogroup"
                                  accessibilityLabel="Unit"
                                  style={{
                                    flexDirection: "row",
                                    gap: S["space-1"],
                                    flex: stack ? undefined : 1,
                                  }}
                                >
                                  {(["minutes", "hours"] as const).map((unit) => {
                                    const selected = draft.unit === unit;
                                    return (
                                      <Pressable
                                        key={unit}
                                        testID={`routine-unit-${unit}`}
                                        accessibilityRole="radio"
                                        accessibilityLabel={unit}
                                        accessibilityState={{ checked: selected, disabled: busy }}
                                        disabled={busy}
                                        onPress={() => {
                                          dismissKeyboard();
                                          set({ unit });
                                        }}
                                        style={({ pressed }) => ({
                                          flex: 1,
                                          minHeight: TOUCH.large,
                                          paddingHorizontal: S["space-3"],
                                          borderRadius: S["radius-md"],
                                          alignItems: "center",
                                          justifyContent: "center",
                                          backgroundColor: selected
                                            ? c["bg-inverse"]
                                            : pressed
                                              ? c["bg-selected"]
                                              : c["bg-bubble"],
                                        })}
                                      >
                                        <Txt
                                          weight={selected ? "strong" : "regular"}
                                          color={selected ? "text-inverse" : "text"}
                                        >
                                          {unit}
                                        </Txt>
                                      </Pressable>
                                    );
                                  })}
                                </View>
                              </View>
                            </View>
                          )}

                          {draft.when === "once" && (
                            <View style={{ gap: S["space-2"], paddingTop: S["space-1"] }}>
                              <View style={{ gap: S["space-1"] }}>
                                <Txt size={S["text-sm"]} color="text-muted">
                                  On (YYYY-MM-DD)
                                </Txt>
                                <TextInput
                                  ref={dateRef}
                                  testID="routine-date"
                                  accessibilityLabel="On"
                                  placeholder="2026-12-20"
                                  placeholderTextColor={c["text-faint"]}
                                  keyboardType="numbers-and-punctuation"
                                  keyboardAppearance={scheme}
                                  autoCorrect={false}
                                  editable={!busy}
                                  value={draft.date}
                                  onChangeText={(date) => set({ date })}
                                  onFocus={() => trackFocus(dateRef.current, whenGroup.current)}
                                  onBlur={() => clearFocus(dateRef.current)}
                                  style={inputStyle}
                                />
                              </View>
                              <View style={{ gap: S["space-1"] }}>
                                <Txt size={S["text-sm"]} color="text-muted">
                                  At (24-hour, HH:MM)
                                </Txt>
                                <TextInput
                                  ref={timeRef}
                                  testID="routine-time"
                                  accessibilityLabel="At"
                                  placeholder="08:00"
                                  placeholderTextColor={c["text-faint"]}
                                  keyboardType="numbers-and-punctuation"
                                  keyboardAppearance={scheme}
                                  autoCorrect={false}
                                  editable={!busy}
                                  value={draft.time}
                                  onChangeText={(time) => set({ time })}
                                  onBlur={normalizeTime}
                                  onFocus={() => trackFocus(timeRef.current, whenGroup.current)}
                                  style={inputStyle}
                                />
                              </View>
                            </View>
                          )}
                        </View>
                      </>
                    )}
                    {errors.when && (
                      <Txt testID="routine-when-error" color="danger" accessibilityRole="alert">
                        {errors.when}
                      </Txt>
                    )}
                  </View>

                  {showZone && (
                    <View ref={tzGroup} style={{ gap: S["space-2"] }}>
                      <Txt weight="medium">Time zone</Txt>
                      <Pressable
                        testID="routine-tz-picker"
                        accessibilityRole="button"
                        accessibilityLabel={`Time zone, ${draft.tz === "auto" ? `Auto-detect (${zoneCity(viewerZone())})` : `${zoneCity(draft.tz)} (${draft.tz})`}`}
                        accessibilityState={{ expanded: tzOpen, disabled: busy }}
                        disabled={busy}
                        onPress={() => {
                          dismissKeyboard();
                          setTzOpen((open) => !open);
                        }}
                        style={({ pressed }) => ({
                          minHeight: TOUCH.taskRow,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: S["space-2"],
                          paddingHorizontal: S["space-3"],
                          paddingVertical: S["space-2"],
                          borderRadius: S["radius-md"],
                          backgroundColor: pressed ? c["bg-selected"] : c["button-fill"],
                          borderWidth: 1,
                          borderColor: c["button-line"],
                        })}
                      >
                        <Txt weight="medium" style={{ flex: 1 }}>
                          {draft.tz === "auto"
                            ? `Auto-detect (${zoneCity(viewerZone())})`
                            : `${zoneCity(draft.tz)} (${draft.tz})`}
                        </Txt>
                        <View style={{ transform: [{ rotate: tzOpen ? "90deg" : "0deg" }] }}>
                          <ChevronIcon color={c["text-muted"]} />
                        </View>
                      </Pressable>
                      {tzOpen && (
                        <View style={{ gap: S["space-2"] }}>
                          <TextInput
                            ref={tzSearchRef}
                            testID="routine-tz-search"
                            accessibilityLabel="Filter time zones"
                            placeholder="Filter city or zone"
                            placeholderTextColor={c["text-faint"]}
                            keyboardAppearance={scheme}
                            autoCorrect={false}
                            autoCapitalize="none"
                            editable={!busy}
                            value={tzQuery}
                            onChangeText={setTzQuery}
                            onFocus={() => trackFocus(tzSearchRef.current, tzGroup.current)}
                            style={inputStyle}
                          />
                          <Choice
                            testID="routine-tz-auto"
                            label={`Auto-detect (${zoneCity(viewerZone())})`}
                            selected={draft.tz === "auto"}
                            disabled={busy}
                            selectedAccessory={<CheckIcon color={c.text} />}
                            onPress={() => {
                              set({ tz: "auto", tzChosen: true });
                              setTzOpen(false);
                            }}
                          />
                          {botZones.map((zone) => (
                            <Choice
                              key={zone}
                              testID={`routine-tz-${zone}`}
                              label={`${zoneCity(zone)} (${zone})`}
                              selected={draft.tz === zone}
                              disabled={busy}
                              selectedAccessory={<CheckIcon color={c.text} />}
                              onPress={() => {
                                set({ tz: zone, tzChosen: true });
                                setTzOpen(false);
                              }}
                            />
                          ))}
                          {filteredZones.map((zone) => (
                            <Choice
                              key={zone}
                              testID={`routine-tz-${zone}`}
                              label={`${zoneCity(zone)} (${zone})`}
                              selected={draft.tz === zone}
                              disabled={busy}
                              selectedAccessory={<CheckIcon color={c.text} />}
                              onPress={() => {
                                set({ tz: zone, tzChosen: true });
                                setTzOpen(false);
                              }}
                            />
                          ))}
                        </View>
                      )}
                      {draft.tz === "auto" && (
                        <Txt size={S["text-sm"]} color="text-muted">
                          Writes this device&apos;s zone, {viewerZone()}. It does not follow the
                          device later.
                        </Txt>
                      )}
                    </View>
                  )}

                  {preview && (
                    <View ref={previewRef} testID="routine-preview-row">
                      <Txt
                        testID="routine-preview"
                        size={S["text-sm"]}
                        color="text-muted"
                        accessibilityLiveRegion={preview.hasNext ? "polite" : "none"}
                      >
                        {preview.text}
                      </Txt>
                    </View>
                  )}
                </>
              )}

              <Disclosure
                label="More"
                open={moreOpen}
                onToggle={() => setMoreOpen((open) => !open)}
                testID="routine-more"
              >
                <View style={{ gap: S["space-3"] }}>
                  {!draft.locked && (
                    <View ref={cronGroup} style={{ gap: S["space-2"] }}>
                      <Txt weight="medium">Cron expression</Txt>
                      <TextInput
                        ref={cronRef}
                        testID="routine-cron"
                        accessibilityLabel="Cron expression"
                        placeholder="0 8 * * 1-5"
                        placeholderTextColor={c["text-faint"]}
                        keyboardAppearance={scheme}
                        autoCorrect={false}
                        autoCapitalize="none"
                        editable={!busy}
                        value={draft.cron}
                        onChangeText={(cron) => set({ cron })}
                        onFocus={() => trackFocus(cronRef.current, cronGroup.current)}
                        onBlur={() => clearFocus(cronRef.current)}
                        style={[inputStyle, { fontFamily: FONTS.mono }]}
                      />
                      {errors.cron && (
                        <Txt testID="routine-cron-error" color="danger" accessibilityRole="alert">
                          {errors.cron}
                        </Txt>
                      )}
                    </View>
                  )}
                  <View style={{ gap: S["space-2"] }}>
                    <Txt weight="medium">Runs in</Txt>
                    {mode.mode === "new" ? (
                      <View
                        accessibilityRole="radiogroup"
                        accessibilityLabel="Runs in"
                        style={{ gap: S["space-2"] }}
                      >
                        {ENGINE_TARGETS.map(([value, words]) => (
                          <Choice
                            key={value}
                            testID={`routine-target-${value}`}
                            label={words}
                            selected={draft.target === value}
                            disabled={busy}
                            selectedAccessory={<CheckIcon color={c.text} />}
                            onPress={() => set({ target: value })}
                          />
                        ))}
                      </View>
                    ) : (
                      <Txt color="text-muted">
                        {ENGINE_TARGETS.find(([value]) => value === draft.target)?.[1] ?? ""}
                      </Txt>
                    )}
                  </View>
                </View>
              </Disclosure>

              {mine && (
                <Disclosure
                  label="Your version"
                  open={yoursOpen}
                  onToggle={() => setYoursOpen((open) => !open)}
                  testID="routine-your-version"
                >
                  <View
                    style={{
                      padding: S["space-3"],
                      borderRadius: S["radius-md"],
                      backgroundColor: c["bg-bubble"],
                      gap: S["space-2"],
                    }}
                  >
                    <Txt>
                      <Txt weight="strong">{redact(mine.draft.name)}</Txt> ·{" "}
                      {whenWords(fieldsOfDraft(mine.draft))}
                    </Txt>
                    <Txt color="text-muted">{redact(mine.draft.text)}</Txt>
                    <Button
                      testID="routine-use-mine"
                      small
                      disabled={busy}
                      label="Use my version"
                      onPress={() => setDraft(mineOver(draft, mine))}
                    />
                  </View>
                </Disclosure>
              )}

              {mode.mode === "new" && (
                <Txt size={S["text-sm"]} color="text-muted">
                  It runs first at its next time; creating it doesn&apos;t run it.
                </Txt>
              )}
            </Pressable>
          </ScrollView>

          {admin && (
            <View
              style={{
                padding: S["space-4"],
                borderTopWidth: 1,
                borderTopColor: c.border,
                flexDirection: stack ? "column" : "row",
                justifyContent: "flex-end",
                gap: S["space-2"],
              }}
            >
              <Button
                testID="routine-editor-cancel"
                label="Cancel"
                large={stack}
                disabled={saving}
                onPress={close}
              />
              {save.status !== "unknown" && !deleted && !changed && (
                <Button
                  testID="routine-editor-save"
                  label={saving ? "Saving…" : "Save"}
                  variant="primary"
                  large={stack}
                  disabled={saving}
                  busy={saving}
                  onPress={() => submit()}
                />
              )}
            </View>
          )}
        </KeyboardPadding>
      </ScreenFrame>
    </Modal>
  );
}
