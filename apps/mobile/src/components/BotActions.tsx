// A bot's actions on Home (F-014, F-027, F-244, F-399): touching and holding its row or pinned tile
// opens the system's sheet, headed by its name, with Profile, New task where the connection writes, Pin or
// Unpin, and Hide from sidebar (Unhide for a hidden bot); swiping a row gives Pin or Unpin and Hide;
// VoiceOver gets the same choices as the row's actions. A change goes where the arrangement lives
// (presentation/bot-actions.ts): to the gateway through core (`changeSidebar`, a compare-and-set,
// stamped with the gateway it was offered on), one at a time, shown at once and put back with the
// gateway's words if refused, or to this phone's own for that gateway (arrangements.ts), where the
// sheet says "This device only". A choice acts only while its gateway, its bot, where the
// arrangement is kept and what the bot offers are as they were when it was offered, and a hold
// opens the sheet only when Home stayed still under the finger. A newer sheet takes an older one's
// place. A Hide is said once it is kept. Every word handed to the system, and every announcement,
// is scrubbed of the credentials this host holds (`redact`).

import {
  CONNECTION_CHANGED_AFTER_SEND,
  gatewayStamp,
  sameStamp,
  type Bot,
  type ClawtrateState,
  type GatewayStamp,
  type SidebarChange,
  type SidebarOrderGroup,
  type Task,
} from "@clawtrate/core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, AppState, Modal } from "react-native";
import { SHEET_TURNS } from "./ui.tsx";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { NOTICE_MS } from "../../../../packages/ui/src/task-menu.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";
import { homeArrangement } from "../lists.ts";
import { copyOffer } from "../../../../packages/ui/src/bots/copy-words.ts";
import { createViewer } from "../host/share.ts";
import {
  arranges,
  arrangementPlace,
  BOT_ACTION_WORDS as W,
  botActions,
  botActionWords,
  botMove,
  botSheet,
  changeFor,
  homeSheetGateway,
  isMove,
  mainTaskForCopy,
  placeOf,
  shownArrangement,
  spokenBotWords,
  stillPending,
  swipeActions,
  type BotAction,
  type MoveAction,
  type PendingChange,
} from "../presentation/bot-actions.ts";
import { refusalWords, sendWait } from "../presentation/composer.ts";
import { stillOn, TASK_ACTION_WORDS } from "../presentation/task-actions.ts";
import type { MenuActions } from "../presentation/chat-menu.ts";
import { useRuntime } from "../runtime.ts";
import { dismissSheet, showSheet as showSystemSheet } from "../system-sheet.ts";
import { useTheme } from "../theme/index.ts";
import type { SwipeAction } from "./SwipeRow.tsx";
import { BotOrderEditor, type OrderGroup } from "./BotOrderEditor.tsx";
import { BotSectionSheet, type SectionChoice } from "./BotSectionSheet.tsx";
import { DuplicateSheet, shareBot } from "./BotCopy.tsx";
import { HOLD_MS, TaskNotice, type HeldRow } from "./TaskActions.tsx";

export type HeldBot = HeldRow & { context?: MenuActions };
const symbols: Record<BotAction, string> = {
  new: "square.and.pencil",
  profile: "person.crop.circle",
  copy: "link",
  duplicate: "plus.square.on.square",
  share: "square.and.arrow.up",
  pin: "pin",
  unpin: "pin.slash",
  section: "folder",
  "move-up": "arrow.up",
  "move-down": "arrow.down",
  hide: "eye.slash",
  unhide: "eye",
};
/** Where a bot is shown on Home. */
type BotPlace = { pinned: boolean; hidden: boolean; moves?: MoveAction[] };
/** Where a choice was offered: the gateway, and whether its arrangement was the gateway's. */
type Offer = { at: GatewayStamp; synced: boolean; pinned?: boolean };

/**
 * The change to the gateway's arrangement going now, per client: the next starts once it settles,
 * so it starts from what the gateway kept of the one before (a slow Pin never lands after a later
 * Unpin), even after Home was drawn again.
 */
const saving = new WeakMap<object, Promise<unknown>>();

function saveInTurn(client: object, write: () => Promise<void>) {
  const saved = (saving.get(client) ?? Promise.resolve()).then(write);
  saving.set(
    client,
    saved.catch(() => {}),
  );
  return saved;
}

export function useBotActions({
  state,
  kept,
  onNewTask,
  onProfile,
  onOpenBot,
  active = true,
}: {
  state: ClawtrateState;
  kept: string | null;
  /** Open a new task's chat for the bot. */
  onNewTask: (botId: string) => void;
  onProfile: (botId: string) => void;
  /** Open a bot, such as the copy Duplicate made: without it, Duplicate… isn't offered. */
  onOpenBot?: (botId: string) => void;
  /** Home on screen, not covered by Settings or New bot. */
  active?: boolean;
}) {
  const { send, redact, arrangements, client, shareFile } = useRuntime();
  const { scheme } = useTheme();
  const writes = canWrite(state.connection);
  const gatewayId = state.connection.gatewayId;
  const stamp = gatewayStamp(state.connection);
  const local = useSyncExternalStore(arrangements.subscribe, () => arrangements.get(gatewayId));
  // An engine keeps no arrangement and no bot pins: this phone keeps its own (#2379 item 58).
  const engine = state.connection.engine === true;
  const place = arrangementPlace(state.sidebar, writes, gatewayId, engine);
  const [pending, setPending] = useState<PendingChange[]>([]);
  const still = stillPending(pending, state.sidebar, stamp);
  if (still !== pending) setPending(still);
  const arrangement = shownArrangement(place, state.sidebar, local, still, stamp);
  const [editing, setEditing] = useState<{
    groups: OrderGroup[];
    offer: Offer;
  } | null>(null);
  // Keep open while a same-gateway reconnect reads `gateway.identity.get` (`gatewayId` is briefly null).
  const editingPlace = editing
    ? arrangementPlace(state.sidebar, writes, stamp.gatewayId ?? editing.offer.at.gatewayId, engine)
    : place;
  if (
    editing &&
    (!writes ||
      !editingPlace.editable ||
      !stillOn(editing.offer.at, stamp) ||
      editing.offer.synced !== editingPlace.synced)
  )
    setEditing(null);
  const [moving, setMoving] = useState<{ bot: Bot; offer: Offer } | null>(null);
  const movingPlace = moving
    ? arrangementPlace(state.sidebar, writes, stamp.gatewayId ?? moving.offer.at.gatewayId, engine)
    : place;
  if (
    moving &&
    (!stillOn(moving.offer.at, stamp) ||
      moving.offer.synced !== movingPlace.synced ||
      !movingPlace.editable ||
      !state.bots.some((bot) => bot.id === moving.bot.id) ||
      (stamp.gatewayId !== null &&
        !botActions({
          writes,
          editable: place.editable,
          pins: !engine,
          ...placeOf(arrangement, moving.bot.id),
        }).includes("section")))
  )
    setMoving(null);
  const [duplicating, setDuplicating] = useState<Bot | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "danger" } | null>(null);
  // What Home drew last, for a choice made later.
  const latest = useRef({ onNewTask, onProfile, onOpenBot, pending: still, kept });
  useEffect(() => {
    latest.current = { onNewTask, onProfile, onOpenBot, pending: still, kept };
  });
  const mounted = useRef(false);
  // Home on screen: a Share… whose file is written after Home has gone or been covered presents
  // no sheet.
  const viewer = useRef(createViewer());
  useEffect(() => {
    viewer.current.leave();
    if (!active) return;
    const shown = createViewer();
    viewer.current = shown;
    return () => shown.leave();
  }, [active]);
  // The owner of Home's sheets: putting them away never closes another screen's.
  const owner = useRef({});
  const dismiss = () => dismissSheet(owner.current);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      dismiss();
    };
  }, []);
  // A reconnect to the same target clears gatewayId until identity returns; keep the sheet until
  // the target changes or a different gateway answers.
  const seenGateway = useRef(stamp);
  useEffect(() => {
    const step = homeSheetGateway(seenGateway.current, { gatewayId, target: stamp.target });
    seenGateway.current = step.seen;
    if (step.close) dismiss();
  }, [gatewayId, stamp.target]);
  // The newest sheet: an older one's choice acts on nothing.
  const asked = useRef(0);
  // How many times Home has scrolled: a hold it scrolled during opens nothing.
  const scrolls = useRef(0);
  const heldAt = useRef<number | null>(null);
  // Every line goes after the desktop's time for it.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const say = (words: string) =>
    AccessibilityInfo.announceForAccessibilityWithOptions(redact(words), { queue: true });
  /** A refusal, in the line above Home and said by VoiceOver, scrubbed. */
  const tell = (text: string) => {
    if (!mounted.current) return;
    const words = redact(text);
    setNotice({ text: words, tone: "danger" });
    say(words);
  };

  /**
   * Act on a choice offered on `offer`, read again from core's state now: only on that gateway,
   * for a bot still there, kept where it was, and offering that choice still.
   */
  const act = (
    bot: Bot,
    action: Exclude<BotAction, "copy" | "duplicate" | "share">,
    offer: Offer,
    choice?: SectionChoice,
  ) => {
    const now = client.store.get();
    const at = gatewayStamp(now.connection);
    if (!sameStamp(offer.at, at)) return tell(TASK_ACTION_WORDS.connectionChanged);
    const writes = canWrite(now.connection);
    const onEngine = now.connection.engine === true;
    const where = arrangementPlace(now.sidebar, writes, at.gatewayId, onEngine);
    const local = arrangements.get(at.gatewayId);
    const shown = shownArrangement(where, now.sidebar, local, latest.current.pending, at);
    const botPlace = placeOf(shown, bot.id);
    const move = isMove(action)
      ? botMove(
          homeArrangement(now, latest.current.kept, shown),
          bot.id,
          botPlace.pinned,
          action,
          now.bots.map((each) => each.id),
        )
      : null;
    if (
      !now.bots.some((each) => each.id === bot.id) ||
      where.synced !== offer.synced ||
      (isMove(action) && botPlace.pinned !== offer.pinned) ||
      !botActions({
        writes,
        editable: where.editable,
        pins: !onEngine,
        ...botPlace,
        moves: move && isMove(action) ? [action] : [],
      }).includes(action)
    )
      return tell(W.changed);
    if (action === "new") return latest.current.onNewTask(bot.id);
    if (action === "profile") return latest.current.onProfile(bot.id);
    let change: SidebarChange | null;
    if (action === "section") {
      if (!choice) return setMoving({ bot, offer });
      const sections = shown?.sections ?? [];
      if (
        (choice.kind === "existing" && !sections.some((s) => s.name === choice.name)) ||
        (choice.kind === "remove" &&
          !sections.some((s) => s.name === choice.name && s.bots.includes(bot.id)))
      )
        return tell(W.changed);
      change = {
        op: "section",
        botId: bot.id,
        section: choice.kind === "remove" ? null : choice.name,
        ...(choice.kind === "existing" && { requireExisting: true }),
        ...(choice.kind === "remove" && { fromSection: choice.name }),
      };
    } else {
      change = isMove(action) ? move : changeFor(action, bot.id);
    }
    if (change === null) return;
    const refused = (failure: unknown) =>
      tell(`Couldn't ${W.failed(action, bot.name)}. ${refusalWords(failure, redact)}`);
    const kept = () => {
      if (action === "hide") say(W.hidden(bot.name));
    };
    if (!where.synced) {
      try {
        arrangements.change(at.gatewayId!, change);
      } catch (failure) {
        return refused(failure);
      }
      return kept();
    }
    // Shown at once; refused, the row goes back and the line says why.
    const entry: PendingChange = { at, change };
    setPending((all) => [...all, entry]);
    const saved = saveInTurn(client, () =>
      send({ type: "changeSidebar", change, base: arrangements.get(at.gatewayId), stamp: at }),
    );
    void saved.then(
      () => {
        // Shown until Home draws what the gateway took, or newer.
        const settled = client.store.get().sidebar;
        if (!mounted.current) return;
        setPending((all) =>
          settled
            ? all.map((each) => (each === entry ? { ...each, settled } : each))
            : all.filter((each) => each !== entry),
        );
        kept();
      },
      (failure: unknown) => {
        if (!mounted.current) return;
        setPending((all) => all.filter((each) => each !== entry));
        if (!sameStamp(at, gatewayStamp(client.store.get().connection))) return;
        // The answer was lost: what the gateway kept shows once it is read again.
        if (failure instanceof Error && failure.message === CONNECTION_CHANGED_AFTER_SEND)
          return tell(W.unconfirmed(bot.name, engineMachine(client.store.get().connection)));
        refused(failure);
      },
    );
  };

  // Read again when the sort sheet opens its editor and when Done gets its turn to save.
  const orderContext = (offer: Offer) => {
    const now = client.store.get();
    const at = gatewayStamp(now.connection);
    const writes = canWrite(now.connection);
    const where = arrangementPlace(
      now.sidebar,
      writes,
      at.gatewayId,
      now.connection.engine === true,
    );
    if (!sameStamp(offer.at, at) || !writes || !where.editable || where.synced !== offer.synced)
      throw new Error(W.changed);
    const local = arrangements.get(at.gatewayId);
    const shown = shownArrangement(where, now.sidebar, local, latest.current.pending, at);
    return { at, local, layout: homeArrangement(now, latest.current.kept, shown) };
  };
  const sort = () => {
    const offer = { at: stamp, synced: place.synced };
    showSystemSheet(
      owner.current,
      {
        title: "Sort",
        options: ["Edit order", W.cancel],
        cancelButtonIndex: 1,
        userInterfaceStyle: scheme,
        ...(!place.synced && { message: W.deviceOnly }),
      },
      (index) => {
        if (index !== 0 || !mounted.current) return;
        try {
          const { layout } = orderContext(offer);
          setEditing({
            offer,
            groups: [
              { bots: layout.pinned },
              { section: null, bots: layout.list },
              ...layout.sections.map((s) => ({ section: s.name, bots: s.bots })),
            ].filter((group) => group.bots.length > 0),
          });
        } catch (error) {
          tell(refusalWords(error, redact));
        }
      },
    );
  };
  const finishOrder = (groups: SidebarOrderGroup[]) => {
    if (!editing) return;
    const { offer } = editing;
    setEditing(null);
    if (!groups.length) return;
    const save = async () => {
      // Done while a same-gateway reconnect asks who it is saves once it answers (#2015).
      await new Promise<void>((resolve) => {
        const named = () => {
          const now = client.store.get().connection;
          if (now.gatewayId === null && stillOn(offer.at, now)) return;
          off();
          resolve();
        };
        const off = client.store.subscribe(named);
        named();
      });
      const { at, local, layout } = orderContext(offer);
      for (const { section, from } of groups) {
        const bots =
          section === undefined
            ? layout.pinned
            : section === null
              ? layout.list
              : layout.sections.find((s) => s.name === section)?.bots;
        if (!bots || !from.every((id) => bots.some((bot) => bot.id === id)))
          throw new Error(W.changed);
      }
      const shown = [...layout.list, ...layout.sections.flatMap((s) => s.bots)].map(
        (bot) => bot.id,
      );
      const change: SidebarChange = { op: "edit-order", groups, shown };
      if (offer.synced) await send({ type: "changeSidebar", change, base: local, stamp: at });
      else arrangements.change(at.gatewayId!, change);
    };
    void saveInTurn(client, save).catch((error: unknown) => {
      if (!sameStamp(offer.at, gatewayStamp(client.store.get().connection))) return;
      if (error instanceof Error && error.message === CONNECTION_CHANGED_AFTER_SEND)
        return tell(
          `Couldn't confirm the new order. Home shows what ${engineMachine(client.store.get().connection) ?? "the gateway"} kept once it reconnects.`,
        );
      tell(`Couldn't save the order. ${refusalWords(error, redact)}`);
    });
  };

  const copyMain = async (main: Task, at: GatewayStamp) => {
    const { copyTaskLink } = await import("../screens/SelectText.tsx");
    const now = client.store.get();
    if (!mounted.current || AppState.currentState !== "active" || sendWait(at, now) !== null)
      return tell(TASK_ACTION_WORDS.connectionChanged);
    const task = mainTaskForCopy(main.botId, now.tasksByBot[main.botId] ?? []);
    if (
      !now.bots.some((bot) => bot.id === main.botId) ||
      !task ||
      task.key !== main.key ||
      task.sessionId !== main.sessionId
    )
      return tell(TASK_ACTION_WORDS.taskChanged);
    await copyTaskLink(task, at.gatewayId, redact);
  };

  const share = (bot: Bot) =>
    shareBot(send, shareFile, bot.id, viewer.current).catch((error: unknown) =>
      tell(`Couldn't share ${bot.name}. ${refusalWords(error, redact)}`),
    );

  /** A bot's row or tile, held: its sheet; with VoiceOver, the same choices as actions. */
  const held = (bot: Bot, shown: BotPlace): HeldBot => {
    if (stamp.gatewayId === null) return {};
    const main =
      sendWait(stamp, state) === null
        ? mainTaskForCopy(bot.id, state.tasksByBot[bot.id] ?? [])
        : null;
    const actions = botActions({
      writes,
      editable: place.editable,
      pins: !engine,
      ...shown,
      copy: main !== null,
      duplicate:
        engine && !!onOpenBot && copyOffer(state.connection, { readOnly: false }) === "ready",
      share: engine && state.connection.status === "connected",
    });
    const offer: Offer = { at: stamp, synced: place.synced, pinned: shown.pinned };
    const choose = (action: BotAction | undefined) => {
      if (action === "copy") {
        if (main) void copyMain(main, offer.at);
      } else if (action === "duplicate") setDuplicating(bot);
      else if (action === "share") void share(bot);
      else if (action) act(bot, action, offer);
    };
    return {
      ...(state.connection.engine && {
        context: {
          menu: {
            offer: stamp.target,
            rows: actions.map((action) => ({
              id: `bot:${action}` as const,
              title: redact(botActionWords(action)),
              symbol: symbols[action],
              ...(!place.synced && arranges(action) && { subtitle: W.deviceOnly }),
            })),
          },
          choose: ({ id, offer }) => {
            if (offer === stamp.target) choose(actions.find((action) => id === `bot:${action}`));
          },
        },
      }),
      delayLongPress: HOLD_MS,
      onPressIn: () => {
        heldAt.current = scrolls.current;
      },
      onLongPress: () => {
        // Home moved under the finger: no sheet.
        if (heldAt.current !== scrolls.current) return;
        const sheet = botSheet(bot.name, actions, place);
        const ticket = (asked.current += 1);
        showSystemSheet(
          owner.current,
          {
            ...sheet,
            title: redact(sheet.title),
            ...(sheet.message === undefined ? {} : { message: redact(sheet.message) }),
            options: sheet.options.map(redact),
            userInterfaceStyle: scheme,
          },
          (index) => {
            if (index === sheet.cancelButtonIndex || ticket !== asked.current) return;
            choose(actions[index]);
          },
        );
      },
      accessibilityActions: actions.map((action) => ({
        name: action,
        label: redact(spokenBotWords(action, place)),
      })),
      onAccessibilityAction: ({ nativeEvent }) => {
        choose(actions.find((each) => each === nativeEvent.actionName));
      },
    };
  };

  /**
   * A listed row's swipe: Pin or Unpin and Hide; none where the
   * arrangement can't change. `done` closes the row.
   */
  const swipe = (bot: Bot, done: () => void, pinned = false): SwipeAction[] => {
    if (stamp.gatewayId === null) return [];
    const offer: Offer = { at: stamp, synced: place.synced };
    return swipeActions(
      botActions({ writes, editable: place.editable, pins: !engine, pinned, hidden: false }),
    ).map((action) => ({
      testID: `swipe-${action}-${redact(bot.id)}`,
      label: action === "hide" ? W.swipeHide : botActionWords(action),
      tone: action === "hide" ? "neutral" : "accent",
      onPress: () => {
        done();
        act(bot, action, offer);
      },
    }));
  };

  /** A hidden bot's Unhide, or null where the arrangement can't change. */
  const unhide = (bot: Bot): (() => void) | null => {
    if (!place.editable || stamp.gatewayId === null) return null;
    const offer: Offer = { at: stamp, synced: place.synced };
    return () => act(bot, "unhide", offer);
  };

  return {
    /** The arrangement Home shows, with the changes on their way. */
    arrangement,
    sort: writes && place.editable ? sort : null,
    orderEditor: editing && (
      <Modal
        supportedOrientations={SHEET_TURNS}
        visible
        presentationStyle="overFullScreen"
        onRequestClose={() => setEditing(null)}
      >
        <BotOrderEditor
          groups={editing.groups}
          local={!editing.offer.synced}
          onCancel={() => setEditing(null)}
          onDone={finishOrder}
        />
      </Modal>
    ),
    sectionSheet: moving && (
      <BotSectionSheet
        bot={moving.bot}
        sections={arrangement?.sections ?? []}
        local={!place.synced}
        onCancel={() => setMoving(null)}
        onChoose={(choice) => {
          setMoving(null);
          act(moving.bot, "section", moving.offer, choice);
        }}
      />
    ),
    duplicateSheet: duplicating && (
      <DuplicateSheet
        state={state}
        bot={duplicating}
        onClose={(open) => {
          setDuplicating(null);
          if (open !== null) latest.current.onOpenBot?.(open);
        }}
      />
    ),
    held,
    swipe,
    unhide,
    /** Home scrolled. */
    scrolled: () => {
      scrolls.current += 1;
    },
    notice: notice && (
      <TaskNotice notice={notice} onRestore={() => {}} onDismiss={() => setNotice(null)} />
    ),
  };
}
