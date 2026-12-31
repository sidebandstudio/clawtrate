// The composer's "/" and "@" menus on iPhone (F-071, F-070; `presentation/composer-menus.ts`): the
// list on the composer, above the keyboard, and the chip a skill or command becomes. The list is
// core's read for the task (`readComposerMenu`), asked each time a menu opens or its trigger
// changes; only the latest answer, for the task and gateway it was asked for, is drawn. It
// scrolls within a quarter of the window, less where the keyboard, the reply bar and the
// attached files leave little room (`menuMaxHeight`), its rows 44 points at least, wrapping at
// every text size. Choosing a row keeps the keyboard up (`keyboardShouldPersistTaps`). VoiceOver
// hears how many match as that changes and at the top of the list. What a row shows and says is
// scrubbed of any credential this device holds before rows are matched (`shownRows`), and the
// row chosen is the scrubbed one. The chip is one element, read with its tag, with Remove as its
// action.

import { MAX_MENU_QUERY_CHARS, menuRowsOf, type MenuRow } from "@clawtrate/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  AccessibilityInfo,
  Keyboard,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { AT_MENU_WORDS } from "../../../../packages/ui/src/at-menu.ts";
import { chipTag, MENU_WORDS, shown } from "../../../../packages/ui/src/menu-rows.ts";
import type { SkillSelection } from "./useComposerSkill.ts";
import { scrubText } from "../presentation/action-details.ts";
import { refusalWords } from "../presentation/composer.ts";
import {
  chipLabel,
  countWords,
  MENU_PHONE_WORDS as W,
  menuMaxHeight,
  rowLabel,
  rowTag,
  shownRows,
} from "../presentation/composer-menus.ts";
import { keyboardNow } from "../keyboard-now.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { CloseIcon } from "./icons.tsx";
import { Button, Txt } from "./ui.tsx";

/** How tall the screen's keyboard is now: 0 while it is down, or a hardware keyboard is used. */
export function useKeyboardHeight(enabled = true): number {
  const [height, setHeight] = useState<number | null>(null);
  // Off, it hears nothing: on again, it starts from the keyboard as it is, not as it last heard.
  const [was, setWas] = useState(enabled);
  if (was !== enabled) {
    setWas(enabled);
    setHeight(null);
  }
  useEffect(() => {
    if (!enabled) return;
    const shown = Keyboard.addListener("keyboardWillShow", ({ endCoordinates }) =>
      setHeight(endCoordinates.height),
    );
    // A keyboard that stays up can change size with no show: an iPhone Duo unfolding, or a
    // hardware keyboard leaving only the bar above it (#2265).
    const changed = Keyboard.addListener("keyboardWillChangeFrame", ({ endCoordinates }) =>
      setHeight((now) => ((now ?? keyboardNow()?.height) ? endCoordinates.height : now)),
    );
    const hidden = Keyboard.addListener("keyboardWillHide", () => setHeight(0));
    return () => {
      shown.remove();
      changed.remove();
      hidden.remove();
    };
  }, [enabled]);
  return enabled ? (height ?? keyboardNow()?.height ?? 0) : 0;
}

/** Taps on the screen outside the composer: an open menu closes on one. */
export type Outside = { tap: () => void; subscribe: (listener: () => void) => () => void };

export function useOutside(): Outside {
  const [outside] = useState<Outside>(() => {
    const listeners = new Set<() => void>();
    return {
      tap: () => {
        for (const listener of listeners) listener();
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    };
  });
  return outside;
}

/** How long typing rests before what was typed after "@" is searched for. */
const SEARCH_AFTER_MS = 200;

type Read = {
  draft: string;
  trigger: "/" | "@";
  rows: MenuRow[] | null;
  partial: boolean;
  error: string | null;
};

/**
 * What the search of the bot's files for the words typed after "@" has said: nothing yet, that it
 * didn't get to them all, or why it failed. Null once the rows are all there are.
 */
export type FileSearch = "looking" | "partial" | { failed: string } | null;

/**
 * The open menu's rows, read from core each time it opens or its trigger changes, for the task
 * (`taskKey`, null for a new task) and the draft's gateway (`draft`): an answer for an earlier
 * read, a menu since closed, another task or another gateway is dropped. Where an "@" list holds only
 * the start of a big bot's folder, its files are searched for what is typed (`query`) too.
 */
export function useMenuRead(
  taskKey: string | null,
  draft: string,
  trigger: "/" | "@" | null,
  hello: number | null,
  skillWrites: readonly MenuRow[],
  query: string,
) {
  const { send, redact } = useRuntime();
  const [read, setRead] = useState<Read | null>(null);
  const [found, setFound] = useState<{ query: string; rows: MenuRow[]; said: FileSearch }>();
  // Each opening, trigger and draft reads anew, shown loading until it answers; so does Try again.
  const changing = trigger === "/" ? skillWrites : null;
  const [asked, setAsked] = useState({ trigger, draft, hello, changing });
  if (
    asked.trigger !== trigger ||
    asked.draft !== draft ||
    asked.hello !== hello ||
    asked.changing !== changing
  ) {
    setAsked({ trigger, draft, hello, changing });
    setRead(null);
    setFound(undefined);
  }
  const current = read && read.draft === draft && read.trigger === trigger ? read : null;
  const searches =
    trigger === "@" &&
    current?.partial === true &&
    query !== "" &&
    query.length <= MAX_MENU_QUERY_CHARS;
  useEffect(() => {
    if (!searches) return;
    let waited = true;
    const timer = setTimeout(() => {
      send({ type: "readComposerMenu", key: taskKey, trigger: "@", query }).then(
        (answer) => {
          if (!waited) return;
          const rows = menuRowsOf(answer);
          const files = rows.filter((row) => row.kind === "file");
          setFound({ query, rows: files, said: rows === answer ? null : "partial" });
        },
        (error: unknown) => {
          if (waited) setFound({ query, rows: [], said: { failed: refusalWords(error, redact) } });
        },
      );
    }, SEARCH_AFTER_MS);
    return () => {
      waited = false;
      clearTimeout(timer);
    };
  }, [searches, send, redact, taskKey, draft, query, hello]);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (trigger === null) return;
    // A read this menu no longer waits for lands nowhere.
    let waited = true;
    send({ type: "readComposerMenu", key: taskKey, trigger }).then(
      (answer) => {
        if (!waited) return;
        const rows = menuRowsOf(answer);
        setRead({ draft, trigger, rows, partial: rows !== answer, error: null });
      },
      (error: unknown) => {
        if (waited)
          setRead({
            draft,
            trigger,
            rows: null,
            partial: false,
            error: refusalWords(error, redact),
          });
      },
    );
    return () => {
      waited = false;
    };
  }, [send, redact, taskKey, draft, trigger, attempt, hello, changing]);
  const opened = current?.rows ?? null;
  const rows = useMemo(() => {
    if (opened === null || found === undefined) return opened;
    const listed = new Set(opened.map((row) => row.insert));
    return [...opened, ...found.rows.filter((row) => !listed.has(row.insert))];
  }, [opened, found]);
  return {
    rows,
    error: current?.error ?? null,
    search: !searches ? null : found?.query === query ? found.said : ("looking" as const),
    retry: () => {
      setRead(null);
      setFound(undefined);
      setAttempt((count) => count + 1);
    },
  };
}

/**
 * A row's grey detail (`rowTag`): its tag, or "<Bot>'s own" on one line, cut in the middle so
 * "'s own" stays attached to the name's end (the desk, 12-09).
 */
function RowTag({ row, bot }: { row: MenuRow; bot: string }) {
  const tag = rowTag(row, bot);
  if (tag === null) return null;
  if (tag.bot === null)
    return (
      <Txt size={S["text-sm"]} color="text-faint" style={{ alignSelf: "center" }}>
        {tag.words}
      </Txt>
    );
  return (
    <View
      testID="composer-menu-own"
      style={{ flexDirection: "row", flexShrink: 1, maxWidth: "100%", alignSelf: "center" }}
    >
      <Txt
        size={S["text-sm"]}
        color="text-faint"
        numberOfLines={1}
        ellipsizeMode="middle"
        style={{ flexShrink: 1 }}
      >
        {tag.bot + tag.words}
      </Txt>
    </View>
  );
}

/** The open menu: loading, why it couldn't load with Try again, no matches, or the rows. */
export function ComposerMenu({
  bot,
  trigger,
  query,
  rows,
  error: unread,
  search,
  onChoose,
  onRetry,
  taken,
}: {
  /** The task's bot's name, for the mark on its own skills. */
  bot: string;
  trigger: "/" | "@";
  query: string;
  rows: MenuRow[] | null;
  error: string | null;
  search: FileSearch;
  onChoose: (row: MenuRow) => void;
  onRetry: () => void;
  /** The height the reply bar and the attached files take beside the keyboard's. */
  taken: number;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const { height, fontScale } = useWindowDimensions();
  const keyboard = useKeyboardHeight();
  const listed = rows === null ? null : shownRows(rows, query, redact);
  const botName = scrubText(bot, redact);
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const [labelHeight, setLabelHeight] = useState(0);
  // At accessibility sizes the wrapping heading can fill the list. Bring matches into view
  // as the person types, and keep the full heading at the top of the scroll area.
  const largeMention = trigger === "@" && stacked(fontScale);
  const scrollStart = query ? labelHeight : 0;
  useLayoutEffect(() => {
    if (largeMention) list.current?.scrollTo({ y: scrollStart, animated: false });
  }, [largeMention, query, scrollStart]);
  const none = listed?.length === 0;
  const failed = typeof search === "object" ? search?.failed : undefined;
  const error = unread ?? (none ? failed : null) ?? null;
  const loading = listed === null || (none && search === "looking");
  const partial = search === "partial" || failed !== undefined;
  const count = error === null && !loading ? listed.length : null;
  // VoiceOver hears how many match each time that changes, the field keeping the focus.
  useEffect(() => {
    if (count !== null)
      AccessibilityInfo.announceForAccessibilityWithOptions(
        partial ? `${countWords(count)}. ${AT_MENU_WORDS.partial}` : countWords(count),
        { queue: false },
      );
  }, [count, partial]);
  const note = { padding: S["space-3"], gap: S["space-2"] };
  return (
    <View
      testID="composer-menu"
      style={{
        borderRadius: S["radius-md"],
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c["bg-raised"],
        overflow: "hidden",
      }}
    >
      {error !== null ? (
        <View style={note}>
          <Txt testID="composer-menu-error" accessibilityRole="alert" size={S["text-sm"]}>
            {MENU_WORDS.failed(error)}
          </Txt>
          <Button testID="composer-menu-retry" label={W.tryAgain} onPress={onRetry} />
        </View>
      ) : loading ? (
        <View style={note}>
          <Txt testID="composer-menu-loading" size={S["text-sm"]} color="text-muted">
            {MENU_WORDS.loading[trigger]}
          </Txt>
        </View>
      ) : listed.length === 0 ? (
        <View style={note}>
          <Txt testID="composer-menu-empty" size={S["text-sm"]} color="text-muted">
            {W.noMatches}
          </Txt>
        </View>
      ) : (
        <ScrollView
          ref={list}
          testID="composer-menu-list"
          style={{ maxHeight: menuMaxHeight(height, keyboard + taken) }}
          onContentSizeChange={
            largeMention
              ? () => list.current?.scrollTo({ y: scrollStart, animated: false })
              : undefined
          }
          // A tap on a row chooses it; the field keeps the keyboard.
          keyboardShouldPersistTaps="always"
        >
          <Txt
            testID="composer-menu-label"
            accessibilityRole="header"
            accessibilityLabel={`${MENU_WORDS.label[trigger]}, ${countWords(listed.length)}`}
            size={S["text-sm"]}
            color="text-faint"
            onLayout={
              largeMention
                ? ({ nativeEvent }) => setLabelHeight(nativeEvent.layout.height)
                : undefined
            }
            style={{ paddingHorizontal: S["space-3"], paddingTop: S["space-2"] }}
          >
            {MENU_WORDS.label[trigger]}
          </Txt>
          {listed.map((row) => (
            <Pressable
              key={`${row.kind}:${row.insert}`}
              testID="composer-menu-row"
              accessibilityRole="button"
              accessibilityLabel={rowLabel(row, botName)}
              onPress={() => onChoose(row)}
              style={({ pressed }) => ({
                minHeight: TOUCH.taskRow,
                justifyContent: "center",
                paddingHorizontal: S["space-3"],
                paddingVertical: S["space-2"],
                backgroundColor: pressed ? c["bg-hover"] : undefined,
              })}
            >
              <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: S["space-2"] }}>
                <Txt weight="medium" style={{ flexShrink: 1 }}>
                  {shown(row)}
                </Txt>
                <RowTag row={row} bot={botName} />
              </View>
              {row.description && (
                <Txt size={S["text-sm"]} color="text-muted">
                  {row.description}
                </Txt>
              )}
            </Pressable>
          ))}
        </ScrollView>
      )}
      {partial && count !== null && (
        <Txt
          testID="composer-menu-partial"
          size={S["text-sm"]}
          color="text-muted"
          style={{ padding: S["space-3"] }}
        >
          {AT_MENU_WORDS.partial}
        </Txt>
      )}
    </View>
  );
}

/** A task attachment is undone only from its confirmation. Removing the chip just edits the draft. */
export function SkillLine({
  state,
  undo,
  undoDisabled,
  dismiss,
}: {
  state: SkillSelection;
  undo: () => void;
  undoDisabled: boolean;
  dismiss: () => void;
}) {
  const { redact } = useRuntime();
  const name = scrubText(state.row.name, redact);
  const lines = {
    attaching: `Attaching ${name} to this task…`,
    attached: `Attached ${name} to this task.`,
    detaching: `Detaching ${name} from this task…`,
    detached: `Detached ${name} from this task.`,
    failed: "",
  };
  const line = state.error ? scrubText(state.error, redact) : lines[state.phase];
  const busy = state.phase === "attaching" || state.phase === "detaching";
  useEffect(() => {
    AccessibilityInfo.announceForAccessibilityWithOptions(line, { queue: true });
  }, [line]);
  return (
    <View
      style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: S["space-1"] }}
    >
      <Txt testID="skill-line" size={S["text-sm"]} style={{ flexGrow: 1, flexShrink: 1 }}>
        {line}
      </Txt>
      {state.phase === "attached" && (
        <Button
          testID="skill-undo"
          label="Undo"
          spoken={`Undo: attached ${name} to this task`}
          onPress={undo}
          disabled={undoDisabled}
        />
      )}
      {!busy && (
        <Button
          testID="skill-dismiss"
          label="Dismiss"
          spoken="Dismiss skill notice"
          variant="quiet"
          onPress={dismiss}
        />
      )}
    </View>
  );
}

/**
 * The skill or command chosen from "/": sent in front of the words, one element for VoiceOver.
 * `chip` is as shown, scrubbed (`scrubbedRow`).
 */
export function TokenChip({ chip, onRemove }: { chip: MenuRow; onRemove: () => void }) {
  const { c } = useTheme();
  const engine = useRuntime().engine === true;
  return (
    <View
      testID="token-chip"
      accessible
      accessibilityLabel={chipLabel(chip, engine)}
      accessibilityActions={[{ name: "remove", label: MENU_WORDS.remove(chip) }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === "remove") onRemove();
      }}
      style={{
        alignSelf: "flex-start",
        maxWidth: "100%",
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: 10,
        borderRadius: S["radius-md"],
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c["bg-inset"],
      }}
    >
      <View
        style={{
          flexShrink: 1,
          flexDirection: "row",
          flexWrap: "wrap",
          columnGap: S["space-2"],
          paddingVertical: 6,
        }}
      >
        <Txt size={S["text-sm"]} color="text-muted">
          {chipTag(chip.kind, engine)}
        </Txt>
        <Txt size={S["text-sm"]} weight="medium" style={{ flexShrink: 1 }}>
          {shown(chip)}
        </Txt>
      </View>
      <Pressable
        testID="token-chip-remove"
        accessibilityRole="button"
        accessibilityLabel={MENU_WORDS.remove(chip)}
        onPress={() => onRemove()}
        style={{
          width: TOUCH.taskRow,
          minHeight: TOUCH.taskRow,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <CloseIcon color={c["text-muted"]} />
      </Pressable>
    </View>
  );
}
