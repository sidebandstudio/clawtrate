// Search on iPhone (docs/design/search.md, section 11): a full screen pushed over Home from its
// round search button. At the top the field as a pill, with the keyboard up, and Cancel; under
// it the scope bar (All, Messages, Bots); then only what matched, in groups. Bots, task titles
// and links are filtered at once from what the phone holds, and messages are asked of the gateway
// when typing pauses (`search.ts`). A result pushes its place over Search, which stays in the
// stack with its query, scope, results and scroll; Cancel clears it all and returns Home. A
// message opens its chat at that message once its task's history holds it; otherwise its row says
// why, in the desktop's words. Once nothing in view is pending, VoiceOver hears how many results
// there are and of which kinds.

import { MAX_SEARCH_QUERY_CHARS, type ClawtrateState } from "@clawtrate/core";
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  goneLine,
  openingOutcome,
  reason,
  SAY_AFTER_MS,
  SEARCH_WORDS,
  unheldLine,
  type GroupId,
} from "../../../../packages/ui/src/search/rules.ts";
import { Avatar } from "../components/Avatar.tsx";
import { LinkIcon, SearchIcon } from "../components/icons.tsx";
import { Button, Txt } from "../components/ui.tsx";
import {
  SCOPES,
  SEARCH_SCREEN_WORDS as W,
  searchView,
  type Opening,
  type SearchRow,
} from "../presentation/search.ts";
import { useRuntime } from "../runtime.ts";
import { createSearch } from "../search.ts";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";

/** Where a result goes: the app pushes it over Search. */
export type SearchTarget =
  | { kind: "bot"; botId: string }
  | { kind: "task"; botId: string; key: string }
  | { kind: "message"; botId: string; key: string; messageId: string; said: string };

export function Search({
  state,
  kept,
  now,
  covered,
  onCancel,
  onOpen,
}: {
  state: ClawtrateState;
  /** The bot kept on Home (F-562). */
  kept: string | null;
  now: number;
  /** A place opened from it is over it: it keeps its state and hears nothing. */
  covered: boolean;
  onCancel: () => void;
  onOpen: (target: SearchTarget) => void;
}) {
  const { send, redact, client } = useRuntime();
  const { c, scheme } = useTheme();
  const stack = stacked(useWindowDimensions().fontScale);
  const [search] = useState(() =>
    createSearch({
      ask: (query, botId) => send({ type: "searchMessages", query, botId }),
      read: client.store.get,
    }),
  );
  const now_ = useSyncExternalStore(search.subscribe, search.get);
  const query = now_.text.trim();
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  // "Show all" and the result being opened belong to one generation.
  const [shown, setShown] = useState<ReadonlySet<GroupId>>(() => new Set());
  const [opening, setOpening] = useState<Opening | null>(null);
  const [generation, setGeneration] = useState(now_.generation);
  if (generation !== now_.generation) {
    setGeneration(now_.generation);
    setShown(new Set());
    setOpening(null);
  }
  /** The task whose history Search holds while it reads it for a message: one at a time. */
  const held = useRef<string | null>(null);

  useEffect(() => search.connection(state.connection), [search, state.connection]);
  useEffect(
    () => () => {
      search.dispose();
      if (held.current) void send({ type: "closeSession", key: held.current }).catch(() => {});
    },
    [search, send],
  );
  // A place pushed over Search takes the keyboard away with it.
  useEffect(() => {
    if (covered) field.current?.blur();
  }, [covered]);

  const view = searchView({
    query,
    scope: now_.scope,
    state,
    kept,
    messages: now_.messages,
    shown,
    opening,
    now,
    redact,
  });

  // The live region speaks once nothing in view is pending, for the chosen scope only; one
  // waiting is dropped when the text, the scope or what it would say changes. Coming Back to
  // Search, what it said already isn't said again.
  const said = useRef("");
  useEffect(() => {
    const words = `${now_.generation}\n${now_.scope}\n${view.said}`;
    if (!query || view.pending || covered || !view.said || said.current === words) return;
    const timer = setTimeout(() => {
      said.current = words;
      AccessibilityInfo.announceForAccessibilityWithOptions(view.said, { queue: true });
    }, SAY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [query, now_.generation, now_.scope, view.pending, view.said, covered]);

  const botName = (id: string) =>
    redact(client.store.get().bots.find((bot) => bot.id === id)?.name ?? id);

  // The result being opened, as last asked: what comes back for an earlier one changes nothing.
  const asked = useRef<Opening | null>(null);
  const showOpening = (open: Opening | null) => {
    asked.current = open;
    setOpening(open);
  };
  // A message opens only once its task's loaded history holds it (search.md §9), in the
  // generation it was asked in, and only while the task still holds the session it came from.
  const finishOpening = (open: Opening) => {
    if (asked.current !== open || open.reread || open.generation !== search.get().generation)
      return;
    const outcome = openingOutcome(client.store.get(), botName, open.hit);
    if (outcome === null) return;
    if (outcome.status !== "open")
      return showOpening({ ...open, status: outcome.status, line: outcome.line });
    showOpening(null);
    onOpen({
      kind: "message",
      botId: open.hit.botId,
      key: open.hit.key,
      messageId: open.hit.messageId,
      said: open.said,
    });
  };
  // While its history loads, each change to what the phone holds is checked.
  useEffect(() => {
    if (opening?.status !== "loading" || opening.reread) return;
    return client.store.subscribe(() => finishOpening(opening));
  });

  const failedOpen = (open: Opening, error: unknown) => {
    if (asked.current === open)
      showOpening({ ...open, status: "failed", line: SEARCH_WORDS.loadFailed(reason(error)) });
  };
  /** Hold a task while its history is read, letting go of the one held before. */
  const hold = async (key: string) => {
    if (held.current === key) return;
    if (held.current) void send({ type: "closeSession", key: held.current }).catch(() => {});
    held.current = key;
    try {
      await send({ type: "openSession", key });
    } catch (error) {
      if (held.current === key) held.current = null;
      throw error;
    }
  };

  const press = (row: SearchRow) => {
    const { open } = row;
    switch (open.kind) {
      case "bot":
      case "task":
        return onOpen(open);
      case "message": {
        const gone = goneLine(state, botName, open.hit.botId, open.hit.key, open.hit.sessionId);
        const next: Opening = {
          rowKey: row.key,
          hit: open.hit,
          said: open.said,
          status: gone ? "gone" : "loading",
          line: gone,
          generation: now_.generation,
          reread: false,
        };
        showOpening(next);
        if (gone) return;
        // The task's history, if the phone doesn't hold it yet; Home stays as it was meanwhile.
        if (state.transcripts[open.hit.key]) return finishOpening(next);
        hold(open.hit.key).then(
          () => finishOpening(next),
          (error: unknown) => failedOpen(next, error),
        );
        return;
      }
      case "messages": {
        const { action } = open;
        if (action.kind === "retry") return search.retry();
        if (action.kind === "retry-bot") return search.retryBot(action.botId);
        return search.searchEach(action.bots);
      }
      case "show-all":
        return setShown((was) => new Set([...was, open.group]));
      case "see-all":
        return search.choose(open.scope);
      case "latest": {
        if (!opening) return;
        const { botId, key } = opening.hit;
        const gone = goneLine(state, botName, botId, key, null) ?? unheldLine(state, key, true);
        if (gone) return showOpening({ ...opening, status: "gone", line: gone });
        showOpening(null);
        return onOpen({ kind: "task", botId, key });
      }
      case "retry-open": {
        if (!opening) return;
        // Read again under a hold of Search's own; the failed history counts once the read began.
        const again: Opening = { ...opening, status: "loading", line: null, reread: true };
        showOpening(again);
        const { key } = again.hit;
        hold(key)
          .then(() => send({ type: "reloadSession", key }))
          .then(
            () => {
              if (asked.current !== again) return;
              const read: Opening = { ...again, reread: false };
              showOpening(read);
              finishOpening(read);
            },
            (error: unknown) => failedOpen(again, error),
          );
        return;
      }
    }
  };

  const scopeLabel = SCOPES.find((scope) => scope.id === now_.scope)!.label;
  const statusLines = view.status.length > 0 && (
    <View testID="search-status" style={{ gap: S["space-1"], padding: S["space-3"] }}>
      {view.status.map((line) => (
        <Txt key={line} size={S["text-md"]} color="text-muted">
          {redact(line)}
        </Txt>
      ))}
    </View>
  );

  return (
    <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1, backgroundColor: c.bg }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-2"],
          paddingHorizontal: S["space-3"],
          paddingTop: S["space-2"],
        }}
      >
        <View
          style={{
            flex: 1,
            minHeight: TOUCH.searchField,
            flexDirection: "row",
            alignItems: "center",
            gap: S["space-2"],
            paddingHorizontal: S["space-3"],
            borderRadius: 999,
            backgroundColor: c["bg-bubble"],
          }}
        >
          <SearchIcon color={c["text-faint"]} />
          <TextInput
            ref={field}
            testID="search-field"
            accessibilityLabel={W.search}
            placeholder={W.search}
            placeholderTextColor={c["text-faint"]}
            value={now_.text}
            onChangeText={search.type}
            autoFocus
            maxLength={MAX_SEARCH_QUERY_CHARS}
            // The return key hides the keyboard and opens nothing: the gateway was asked on the pause.
            returnKeyType="search"
            // Nothing the keyboard could learn and offer again.
            autoCorrect={false}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="none"
            textContentType="none"
            clearButtonMode="while-editing"
            keyboardAppearance={scheme}
            style={{
              flex: 1,
              minHeight: TOUCH.searchField,
              fontFamily: FONTS.regular,
              fontSize: TOUCH.bodyText,
              color: c.text,
            }}
          />
        </View>
        <Button testID="search-cancel" label={W.cancel} variant="quiet" onPress={onCancel} />
      </View>
      <View accessibilityRole="tablist" style={{ paddingVertical: S["space-2"] }}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: S["space-2"], paddingHorizontal: S["space-3"] }}
        >
          {SCOPES.map((scope) => {
            const chosen = scope.id === now_.scope;
            return (
              <Pressable
                key={scope.id}
                testID={`search-scope-${scope.id}`}
                accessibilityRole="tab"
                accessibilityLabel={scope.label}
                accessibilityState={{ selected: chosen }}
                onPress={() => search.choose(scope.id)}
                style={({ pressed }) => ({
                  minHeight: S["tap-min"],
                  paddingHorizontal: S["space-4"],
                  borderRadius: 999,
                  justifyContent: "center",
                  backgroundColor: chosen
                    ? c["bg-inverse"]
                    : pressed
                      ? c["bg-selected"]
                      : c["bg-bubble"],
                })}
              >
                <Txt weight="medium" color={chosen ? "text-inverse" : "text"}>
                  {scope.label}
                </Txt>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      <ScrollView
        testID="search-results"
        accessibilityLabel={scopeLabel}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingHorizontal: S["space-2"], paddingBottom: S["space-8"] }}
      >
        {/* With nothing found the lines come first, above an action that searches further. */}
        {view.found === 0 && statusLines}
        {view.groups.map((group) => (
          <View
            key={group.id}
            testID={`search-group-${group.id}`}
            style={{ marginTop: S["space-3"] }}
          >
            <View style={{ paddingHorizontal: 10, paddingVertical: S["space-1"], gap: 2 }}>
              <Txt
                accessibilityRole="header"
                accessibilityLabel={group.spoken}
                size={S["text-sm"]}
                weight="medium"
                color="text-muted"
              >
                {group.heading}
              </Txt>
              {group.lines.map((line) => (
                <Txt
                  key={line}
                  testID="search-group-line"
                  size={S["text-sm"]}
                  color={group.tone === "danger" ? "danger" : "text-faint"}
                >
                  {line}
                </Txt>
              ))}
            </View>
            {group.sections.map((section, i) => (
              <View key={i}>
                {section.line !== null && (
                  <Txt
                    testID="search-section-line"
                    size={S["text-sm"]}
                    color={section.tone === "danger" ? "danger" : "text-faint"}
                    style={{ paddingHorizontal: 10, paddingVertical: S["space-1"] }}
                  >
                    {section.line}
                  </Txt>
                )}
                {section.rows.map((row) => (
                  <Row
                    key={row.key}
                    row={row}
                    state={state}
                    stack={stack}
                    onPress={() => press(row)}
                  />
                ))}
              </View>
            ))}
            {group.actions.map((row) => (
              <Row key={row.key} row={row} state={state} stack={stack} onPress={() => press(row)} />
            ))}
          </View>
        ))}
        {view.found > 0 && statusLines}
      </ScrollView>
    </SafeAreaView>
  );
}

/** A result or an action, read whole as one button. */
function Row({
  row,
  state,
  stack,
  onPress,
}: {
  row: SearchRow;
  state: ClawtrateState;
  stack: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const bot = row.botId === null ? undefined : state.bots.find((each) => each.id === row.botId);
  const first =
    row.mark === null ? (
      row.first
    ) : (
      <>
        {row.first.slice(0, row.mark[0])}
        <Txt size={TOUCH.bodyText} weight="medium" color="text">
          {row.first.slice(row.mark[0], row.mark[1])}
        </Txt>
        {row.first.slice(row.mark[1])}
      </>
    );
  return (
    <Pressable
      testID={`search-option-${redact(row.key)}`}
      accessibilityRole="button"
      accessibilityLabel={row.spoken}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: TOUCH.searchRow,
        flexDirection: "row",
        alignItems: stack ? "flex-start" : "center",
        gap: S["space-3"],
        paddingHorizontal: 10,
        paddingVertical: S["space-2"],
        borderRadius: S["radius-sm"],
        backgroundColor: pressed ? c["bg-selected"] : "transparent",
      })}
    >
      {bot ? (
        <Avatar bot={bot} size={TOUCH.avatarSearch} />
      ) : row.kind === "link" ? (
        <View
          style={{
            width: TOUCH.avatarSearch,
            height: TOUCH.avatarSearch,
            borderRadius: TOUCH.avatarSearch / 2,
            backgroundColor: c["bg-bubble"],
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <LinkIcon color={c["text-muted"]} />
        </View>
      ) : null}
      <View style={{ flex: 1, gap: 2 }}>
        <Txt
          size={row.kind === "action" ? S["text-base"] : TOUCH.bodyText}
          weight={row.kind === "action" ? "medium" : "regular"}
          color={row.mark === null ? "text" : "text-muted"}
          numberOfLines={stack ? undefined : 1}
        >
          {first}
        </Txt>
        {row.address !== null && (
          <Txt
            size={S["text-xs"]}
            color="text-muted"
            numberOfLines={stack ? undefined : 2}
            style={{ fontFamily: FONTS.mono }}
          >
            {row.address}
          </Txt>
        )}
        {row.second !== null && (
          <Txt
            size={S["text-md"]}
            color="text-muted"
            numberOfLines={stack ? undefined : row.kind === "message" ? 2 : 1}
          >
            {row.second}
          </Txt>
        )}
        {row.note && (
          <Txt
            testID="search-row-note"
            size={S["text-sm"]}
            color={row.note.tone === "danger" ? "danger" : "text-faint"}
          >
            {row.note.text}
          </Txt>
        )}
      </View>
    </Pressable>
  );
}
