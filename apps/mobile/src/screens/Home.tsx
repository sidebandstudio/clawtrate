// Home (visual-language.md, section 12): the bots, pinned tiles first, then
// rows at touch size with the avatar, the name, the newest task's line, the
// time, the unread dot and the state mark, and hidden bots apart in a section
// that folds at the foot. A row does not unfold; it is the bot's summary and
// opens the bot's task list. Touching and holding a row or a tile offers its
// bot's actions, and swiping a row shows Pin or Unpin and Hide
// (components/BotActions.tsx). Pulling the list down asks the gateway for its
// bots and tasks again, as Retry now does.

import type { ClawtrateState } from "@clawtrate/core";
import { LIST_WORDS, listNote } from "../presentation/summary.ts";
import type { SeenMap } from "../../../../packages/ui/src/unread.ts";
import { useCallback, useState } from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  useWindowDimensions,
  View,
  type FlatListProps,
} from "react-native";
import { ScreenFrame } from "../components/ScreenFrame.tsx";
import { Avatar } from "../components/Avatar.tsx";
import { useBotActions } from "../components/BotActions.tsx";
import { ChevronIcon } from "../components/icons.tsx";
import { SwipeRow } from "../components/SwipeRow.tsx";
import type { HeldRow } from "../components/TaskActions.tsx";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { PlusIcon, SortIcon } from "../components/icons.tsx";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { barAction } from "../presentation/vertical-bar.ts";
import {
  SearchButton,
  SettingsButton,
  settingsButtonLabel,
  settingsButtonValue,
  Top,
} from "../components/Top.tsx";
import { Button, Name, RoundButton, Txt, UnreadDot } from "../components/ui.tsx";
import { StateMark } from "../components/StateMark.tsx";
import { PriorityRow } from "../components/PriorityRow.tsx";
import { homeModel, type BotRow } from "../lists.ts";
import { BOT_ACTION_WORDS, hiddenToggleWords, movesAt } from "../presentation/bot-actions.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";

type BotItem = { row: BotRow; onOpen: () => void; held: HeldRow; animate: boolean };

function Row({ row, onOpen, held, animate }: BotItem) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const { fontScale } = useWindowDimensions();
  const stack = stacked(fontScale);
  const nameText = redact(row.name);
  // One line, so the width the row measures is the whole label's.
  const labelText = row.label ? redact(row.label).replace(/\s+/g, " ") : null;
  const name = (
    <Name
      testID={`bot-name-${redact(row.bot.id)}`}
      size={TOUCH.bodyText}
      weight="strong"
      numberOfLines={stack ? undefined : 1}
    >
      {nameText}
    </Name>
  );
  const label = labelText && (
    <Txt
      testID={`bot-label-${redact(row.bot.id)}`}
      size={S["text-xs"]}
      color="text-muted"
      numberOfLines={stack ? undefined : 1}
    >
      {labelText}
    </Txt>
  );
  const pill = { backgroundColor: c["bg-bubble"], borderRadius: 999, paddingVertical: 1 };
  const time = row.time ? (
    <Txt
      testID={`bot-time-${redact(row.bot.id)}`}
      size={S["text-xs"]}
      color="text-faint"
      numberOfLines={1}
      style={{ fontVariant: ["tabular-nums"] }}
    >
      {row.time}
    </Txt>
  ) : null;
  const preview = row.preview !== "" && (
    <Txt
      testID={`bot-preview-${redact(row.bot.id)}`}
      size={S["text-md"]}
      color="text-muted"
      numberOfLines={stack ? 2 : 1}
      style={{ flex: 1 }}
    >
      {redact(row.preview)}
    </Txt>
  );
  return (
    <Pressable
      testID={`bot-${redact(row.bot.id)}`}
      accessibilityRole="button"
      accessibilityLabel={redact(row.spoken)}
      {...held}
      onPress={() => onOpen()}
      style={({ pressed }) => ({
        minHeight: TOUCH.row,
        flexDirection: "row",
        alignItems: stack ? "flex-start" : "center",
        gap: S["space-3"],
        paddingHorizontal: 10,
        paddingVertical: stack ? S["space-2"] : 0,
        borderRadius: S["radius-lg"],
        backgroundColor: pressed ? c["bg-hover"] : "transparent",
      })}
    >
      <Avatar
        bot={row.bot}
        size={TOUCH.avatarRow}
        native
        animate={animate}
        primary={row.primary}
        state={row.state === "done-with-failures" ? "done" : (row.state ?? "idle")}
      />
      {stack ? (
        <View style={{ flex: 1, gap: 4 }}>
          {name}
          {label && (
            // A job that wraps sits in a rounded box: a round pill would cut its first and last lines.
            <View
              style={{
                ...pill,
                alignSelf: "flex-start",
                paddingHorizontal: 8,
                borderRadius: S["radius-sm"],
              }}
            >
              {label}
            </View>
          )}
          <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
            {row.state && <StateMark state={row.state} />}
            {preview}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
            {time}
            {row.unread && <UnreadDot />}
          </View>
        </View>
      ) : (
        <View style={{ flex: 1, gap: 2 }}>
          <PriorityRow
            name={name}
            nameKey={nameText}
            time={time}
            {...(labelText && label
              ? { tag: { text: labelText, node: label, padding: 8, style: pill, whole: true } }
              : {})}
            gap={S["space-2"]}
            alignTimeRight
          />
          <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
            {row.state && <StateMark state={row.state} />}
            {preview}
            {row.unread && <UnreadDot />}
          </View>
        </View>
      )}
    </Pressable>
  );
}

function Tile({
  row,
  onOpen,
  held,
  animate,
  featured = false,
  pinned = true,
}: BotItem & { featured?: boolean; pinned?: boolean }) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  // As in the rows: the name stays whole at the sizes where rows stack.
  const stack = stacked(useWindowDimensions().fontScale);
  return (
    <Pressable
      testID={`${pinned ? "pin" : "bot"}-${redact(row.bot.id)}`}
      accessibilityRole="button"
      accessibilityLabel={redact(row.spoken)}
      {...held}
      onPress={() => onOpen()}
      style={({ pressed }) => ({
        width: featured ? "100%" : "33.333%",
        alignItems: "center",
        gap: 6,
        paddingVertical: 10,
        borderRadius: S["radius-lg"],
        backgroundColor: pressed ? c["bg-hover"] : "transparent",
      })}
    >
      <View testID={featured ? "main-bot-face" : undefined} collapsable={false}>
        <Avatar
          bot={row.bot}
          size={featured ? 84 : S["avatar-pin"]}
          centred={featured}
          native
          animate={animate}
          primary={row.primary}
          state={row.state === "done-with-failures" ? "done" : (row.state ?? "idle")}
        />
        {row.state && (
          <View
            style={{
              position: "absolute",
              top: -2,
              right: -2,
              padding: 2,
              borderRadius: 8,
              backgroundColor: c.bg,
            }}
          >
            <StateMark state={row.state} />
          </View>
        )}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "90%" }}>
        <Name
          testID={`${pinned ? "pin" : "bot"}-name-${redact(row.bot.id)}`}
          size={featured ? TOUCH.bodyText : S["text-sm"]}
          weight={featured ? "medium" : "regular"}
          numberOfLines={stack ? undefined : 1}
          style={{ flexShrink: 1 }}
        >
          {redact(row.name)}
        </Name>
        {row.unread && <UnreadDot />}
      </View>
    </Pressable>
  );
}

type Entry =
  | { kind: "main"; id: string; row: BotRow; group: BotRow[]; pinned: boolean }
  | { kind: "pin"; id: string; rows: BotRow[] }
  | { kind: "row"; id: string; row: BotRow; group: BotRow[] }
  | { kind: "section"; id: string; name: string }
  | { kind: "hidden-toggle"; id: string }
  | { kind: "hidden"; id: string; row: BotRow };

export function Home({
  state,
  showStatus = true,
  besideChat = false,
  seen,
  now,
  kept,
  active = true,
  onOpenBot,
  onNewBot,
  onProfile,
  onNewTask,
  onSettings,
  onSearch,
}: {
  state: ClawtrateState;
  showStatus?: boolean;
  besideChat?: boolean;
  seen: SeenMap;
  now: number;
  /** The bot the person keeps open, listed even when F-562 would leave it out. */
  kept: string | null;
  active?: boolean;
  onOpenBot: (botId: string) => void;
  onNewBot?: () => void;
  onProfile: (botId: string) => void;
  /** A held bot's New task: its new task's chat. */
  onNewTask: (botId: string) => void;
  onSettings: () => void;
  /** The round button at the top right: Search, pushed over Home. */
  onSearch: () => void;
}) {
  const { send, redact, sample } = useRuntime();
  const { c } = useTheme();
  const [refreshing, setRefreshing] = useState(false);
  const actions = useBotActions({ state, kept, onNewTask, onProfile });
  const vertical = useVerticalBar();
  const settingsValue = settingsButtonValue(state);
  const model = homeModel(state, seen, now, kept, actions.arrangement);
  // The engine has no Main Bot: there Home starts with the list, as the sample bots' Home does.
  const mainId = state.connection.engine === true ? null : "clawtrate-main-bot";
  const mainGroup = [model.pinned, model.rows, ...model.sections.map(({ rows }) => rows)].find(
    (group) => group.some(({ bot }) => bot.id === mainId),
  );
  const main = mainGroup?.find(({ bot }) => bot.id === mainId);
  const [visible, setVisible] = useState<Set<string>>(() => new Set());
  const onViewableItemsChanged = useCallback<
    NonNullable<FlatListProps<Entry>["onViewableItemsChanged"]>
  >(({ viewableItems }) => {
    setVisible(new Set(viewableItems.map(({ item }) => item.id)));
  }, []);
  // The row swiped open: one at a time, closed by a scroll or a tap on any row, and when its bot
  // leaves the rows, as one pinned or hidden on another device does.
  const [swiped, setSwiped] = useState<string | null>(null);
  const listedRows = [...model.rows, ...model.sections.flatMap((section) => section.rows)];
  if (swiped !== null && !listedRows.some((row) => row.bot.id === swiped)) setSwiped(null);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  // The section goes with its last bot, and comes back folded.
  if (hiddenOpen && model.hidden.length === 0) setHiddenOpen(false);
  const everyBotHidden =
    model.hidden.length > 0 &&
    model.pinned.length === 0 &&
    model.rows.length === 0 &&
    model.sections.length === 0;
  const sort = [model.pinned, model.rows, ...model.sections.map((s) => s.rows)].some(
    (group) => group.length > 1,
  )
    ? actions.sort
    : null;
  const open = (botId: string) => {
    if (swiped !== null) return setSwiped(null);
    onOpenBot(botId);
  };
  /** A row of the list or a section: held for its sheet, swiped for Pin or Unpin and Hide. */
  const listed = (row: BotRow, index: number, group: BotRow[], animate: boolean) => {
    const id = row.bot.id;
    const swipe = actions.swipe(row.bot, () => setSwiped(null));
    const drawn = (key?: string) => (
      <Row
        key={key}
        row={row}
        animate={animate}
        onOpen={() => open(id)}
        held={actions.held(row.bot, {
          pinned: false,
          hidden: false,
          moves: movesAt(index, group.length),
        })}
      />
    );
    return swipe.length === 0 ? (
      drawn(id)
    ) : (
      <SwipeRow
        key={id}
        actions={swipe}
        open={swiped === id}
        onOpenChange={(opened) => setSwiped(opened ? id : null)}
      >
        {drawn()}
      </SwipeRow>
    );
  };
  const refresh = async () => {
    setRefreshing(true);
    try {
      // Connected, this reloads the bots and tasks; otherwise it reconnects now.
      await send({ type: "retry" });
    } catch {
      // The strip says what went wrong.
    } finally {
      setRefreshing(false);
    }
  };
  // No bots: loading, a failed read (never "No bots" then), or a gateway that has none.
  const note = listNote(state.bots.length, state.discovery, engineMachine(state.connection));
  const newBot = !!onNewBot && canWrite(state.connection);
  const entries: Entry[] = [];
  const addMain = (row: BotRow, group: BotRow[], pinned: boolean) =>
    entries.push({ kind: "main", id: `main:${row.bot.id}`, row, group, pinned });
  // With no saved position, show the Main Bot first. A pin or an edited order
  // gives it a place in its own group, like any other bot.
  const lifted = main && mainGroup !== model.pinned && !actions.arrangement?.order.length;
  if (lifted && main && mainGroup) addMain(main, mainGroup, false);
  let tiles: BotRow[] = [];
  const addTiles = () => {
    if (tiles.length) entries.push({ kind: "pin", id: `pin:${tiles[0]!.bot.id}`, rows: tiles });
    tiles = [];
  };
  for (const row of model.pinned) {
    if (row === main) {
      addTiles();
      addMain(row, model.pinned, true);
    } else {
      tiles.push(row);
      if (tiles.length === 3) addTiles();
    }
  }
  addTiles();
  const addRows = (group: BotRow[]) => {
    for (const row of group) {
      if (row !== main) entries.push({ kind: "row", id: `row:${row.bot.id}`, row, group });
      else if (!lifted) addMain(row, group, false);
    }
  };
  addRows(model.rows);
  for (const section of model.sections) {
    if (lifted && section.rows.every((row) => row === main)) continue;
    entries.push({ kind: "section", id: `section:${section.name}`, name: section.name });
    addRows(section.rows);
  }
  if (model.hidden.length) entries.push({ kind: "hidden-toggle", id: "hidden-toggle" });
  if (hiddenOpen)
    for (const row of model.hidden)
      entries.push({ kind: "hidden", id: `hidden:${row.bot.id}`, row });

  const hiddenToggle = (
    <View testID="hidden-section" style={{ marginTop: S["space-2"] }}>
      <Pressable
        testID="hidden-toggle"
        accessibilityRole="button"
        accessibilityLabel={`${hiddenToggleWords(everyBotHidden, hiddenOpen)}, ${model.hidden.length}`}
        accessibilityState={{ expanded: hiddenOpen }}
        onPress={() => setHiddenOpen((was) => !was)}
        style={({ pressed }) => ({
          minHeight: TOUCH.taskRow,
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-2"],
          paddingHorizontal: 10,
          borderRadius: S["radius-sm"],
          backgroundColor: pressed ? c["bg-hover"] : "transparent",
        })}
      >
        <View style={{ transform: [{ rotate: hiddenOpen ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={c["text-faint"]} />
        </View>
        <Txt size={S["text-base"]} color="text-muted">
          {hiddenToggleWords(everyBotHidden, hiddenOpen)}
        </Txt>
        <Txt size={S["text-sm"]} color="text-faint">
          {String(model.hidden.length)}
        </Txt>
      </Pressable>
    </View>
  );
  if (actions.orderEditor) return actions.orderEditor;
  return (
    <ScreenFrame
      rail={vertical}
      pane={besideChat ? "list" : undefined}
      bottom={false}
      style={{ flex: 1, backgroundColor: c.bg }}
    >
      {vertical && (
        <VerticalBar
          actions={[
            barAction("settings-button", "slider.horizontal.3", "Settings", "leading", onSettings, {
              label: sample ? "Settings" : settingsButtonLabel(state),
              ...(!sample && settingsValue !== undefined && { value: settingsValue }),
            }),
            ...(sort
              ? [barAction("home-sort", "line.3.horizontal.decrease", "Sort", "pinned", sort)]
              : []),
            // New bot, where the in-app header has it: only on a connection that writes.
            ...(newBot
              ? [barAction("new-bot-open", "plus", "New bot", "pinned", () => onNewBot?.())]
              : []),
            barAction("search-button", "magnifyingglass", "Search", "pinned", onSearch),
          ]}
        />
      )}
      <Top
        vertical={vertical}
        state={state}
        showStatus={showStatus}
        left={
          !vertical && (
            <SettingsButton state={state} onPress={onSettings} showConnection={!sample} />
          )
        }
        right={
          !vertical && (
            <View style={{ flexDirection: "row", gap: 12 }}>
              {sort && (
                <RoundButton label="Sort" testID="home-sort" onPress={sort}>
                  <SortIcon color={c.text} />
                </RoundButton>
              )}
              {newBot && (
                <RoundButton label="New bot" testID="new-bot-open" onPress={onNewBot}>
                  <PlusIcon color={c.text} />
                </RoundButton>
              )}
              <SearchButton onPress={onSearch} />
            </View>
          )
        }
      />
      {sample && (
        <View
          testID="sample-bots-strip"
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            columnGap: S["space-2"],
            rowGap: S["space-1"],
            paddingHorizontal: S["space-3"],
            paddingVertical: S["space-2"],
            marginHorizontal: S["space-3"],
            marginBottom: S["space-2"],
            borderRadius: S["radius-sm"],
            // The pill's fill would not show on a raised fill: a hairline, no fill.
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
          }}
        >
          <Txt size={S["text-sm"]} color="text-muted" style={{ flexShrink: 1 }}>
            Sample bots. Nothing here is real.
          </Txt>
          <Button
            label="Connect to your computer"
            small
            onPress={sample.leave}
            testID="leave-sample-bots"
          />
        </View>
      )}
      {/* A refused change, where it is seen however far Home is scrolled. */}
      {actions.notice && <View style={{ paddingHorizontal: S["space-2"] }}>{actions.notice}</View>}
      <FlatList
        testID="home"
        accessibilityLabel="Bots"
        data={entries}
        keyExtractor={(entry) => entry.id}
        onViewableItemsChanged={onViewableItemsChanged}
        onScrollBeginDrag={() => {
          actions.scrolled();
          setSwiped(null);
        }}
        contentContainerStyle={{ paddingHorizontal: S["space-2"], paddingBottom: S["space-8"] }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        renderItem={({ item }) => {
          const animate = active && visible.has(item.id);
          switch (item.kind) {
            case "main":
              return (
                <Tile
                  row={item.row}
                  featured
                  pinned={item.pinned}
                  animate={animate}
                  onOpen={() => open(item.row.bot.id)}
                  held={actions.held(item.row.bot, {
                    pinned: item.pinned,
                    hidden: false,
                    moves: movesAt(item.group.indexOf(item.row), item.group.length),
                  })}
                />
              );
            case "pin":
              return (
                <View style={{ flexDirection: "row", marginBottom: S["space-2"] }}>
                  {item.rows.map((row) => (
                    <Tile
                      key={row.bot.id}
                      row={row}
                      animate={animate}
                      onOpen={() => open(row.bot.id)}
                      held={actions.held(row.bot, {
                        pinned: true,
                        hidden: false,
                        moves: movesAt(model.pinned.indexOf(row), model.pinned.length),
                      })}
                    />
                  ))}
                </View>
              );
            case "row":
              return listed(item.row, item.group.indexOf(item.row), item.group, animate);
            case "section":
              return (
                <Txt
                  accessibilityRole="header"
                  testID={`section-${redact(item.name)}`}
                  size={S["text-sm"]}
                  color="text-faint"
                  style={{ marginTop: 14, marginBottom: 6, paddingHorizontal: 10 }}
                >
                  {redact(item.name)}
                </Txt>
              );
            case "hidden-toggle":
              return hiddenToggle;
            case "hidden": {
              const { row } = item;
              const unhide = actions.unhide(row.bot);
              return (
                <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
                  <View style={{ flex: 1 }}>
                    <Row
                      row={row}
                      animate={animate}
                      onOpen={() => open(row.bot.id)}
                      held={actions.held(row.bot, { pinned: false, hidden: true })}
                    />
                  </View>
                  {unhide && (
                    <Button
                      testID={`unhide-${redact(row.bot.id)}`}
                      label={BOT_ACTION_WORDS.unhide}
                      spoken={redact(`${BOT_ACTION_WORDS.unhide} ${row.name}`)}
                      style={{ minHeight: TOUCH.taskRow }}
                      onPress={unhide}
                    />
                  )}
                </View>
              );
            }
          }
        }}
        ListFooterComponent={
          <>
            {note && (
              <View
                testID={`list-note-${note.state}`}
                style={{ padding: S["space-5"], gap: S["space-1"] }}
                accessibilityState={{ busy: note.state === "loading" }}
              >
                <Txt weight="medium">{note.title}</Txt>
                <Txt size={S["text-sm"]} color="text-faint">
                  {redact(note.body)}
                </Txt>
              </View>
            )}
            {state.discovery.partial && (
              <Txt size={S["text-sm"]} color="text-faint" style={{ padding: 10 }}>
                {LIST_WORDS.partial}
              </Txt>
            )}
          </>
        }
      />
      {actions.sectionSheet}
    </ScreenFrame>
  );
}
