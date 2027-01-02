// Settings › Connections: T3 Code's switch, and for the engine's owner alone the list of Google
// accounts, or of bots, each opening a page with what each bot may do there (read Gmail, save drafts
// and read the calendar, each Off or Allow and all off at first), and Activity, today's attempts
// across the accounts. An account whose identity isn't confirmed offers nothing. A switch acts as it
// is pressed.

import {
  botMainConversationKey,
  type Bot,
  type BotChanger,
  type ChatServiceName,
  type ClawtrateState,
  type GoogleAbility,
  type GoogleAccount,
  type GoogleOffer,
  type GoogleRemoval,
  type GoogleRemovalQuestion,
  type HelloStamp,
} from "@clawtrate/core";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { isMembers } from "../access.ts";
import { BACKGROUND_WORDS, backgroundShown } from "../background-engine.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { Avatar } from "../Avatar.tsx";
import { HistoryIcon, PlusIcon } from "../icons.tsx";
import type { SectionView } from "../bots/AccountsSection.tsx";
import { changersLine } from "../bots/changed-words.ts";
import { addLinkWords } from "../link-words.ts";
import { useLastVerified, useMachineChange } from "../machine-change.ts";
import { chatBotId } from "../selection.ts";
import { BackTo, SettingsPage } from "../settings/parts.tsx";
import { liveRead } from "../task-model.ts";
import {
  AccountPage,
  AccountsDialog,
  DraftsOffConfirm,
  MoreButton,
  MoreDialog,
  RemoveConfirm,
  useLanding,
  type SendChoice,
} from "./AccountPage.tsx";
import { ActivityPage, ActivityFilter } from "./ActivityPage.tsx";
import { botsToldApart, BY_WORDS, heldAccounts } from "./bot-words.ts";
import { BotPage, RemoveAllConfirm } from "./BotPage.tsx";
import { botPage, ByBot, ByChoice, type By } from "./ByBot.tsx";
import { connectionPage, ConnectionsList, NoConnections } from "./ConnectionsList.tsx";
import {
  AddAppDialog,
  DisconnectConfirm,
  NO_OFFER,
  SignInDialog,
  type SignInFor,
} from "./ConnectGoogle.tsx";
import type { Said } from "./connect-parts.tsx";
import { canDisconnect, canSignIn, CONNECT_WORDS, removalEnded } from "./connect-words.ts";
import { ServicesOnceMarked } from "./MarkAsYours.tsx";
import { GoogleMark } from "./parts.tsx";
import { SendAskOffered } from "./SendRow.tsx";
import { useServiceLinks, type AskedService, type ServiceApp } from "./ServiceLinks.tsx";
import { GetStarted, SetUpTaskDialog } from "./SetUpTask.tsx";
import { useT3CodeRow, type T3CodeSetting } from "./T3Code.tsx";
import { turnOn } from "./task-access.ts";
import {
  failedWords,
  jobsFor,
  TASK_WORDS,
  type Job,
  type Missing,
  type TaskFailed,
} from "./task-words.ts";
import {
  ABILITY_WORDS,
  ACCESS_WORDS,
  accountState,
  allowedFor,
  changeFailed,
  holds,
  sendOf,
} from "./words.ts";
import "./connections.css";
import "./connect.css";

/** The section's page: the list, one connection's (by its provider), a bot's, or Activity. */
type Page =
  | { page: "list" }
  | { page: "account"; provider: "google"; id: string }
  | { page: "bot"; id: string; sequence?: number | undefined }
  | { page: "activity" };
/** What is open over the list, an account's page or a bot's. */
type Over =
  | "accounts"
  | "more"
  | { remove: { accountId: string; botId: string; reviewed: number } }
  | { draftsOff: { accountId: string; botId: string; reviewed: number } }
  | { removeAll: { accountIds: readonly string[]; botId: string; reviewed: number } }
  | "add-app"
  | "task"
  | { signIn: SignInFor }
  | {
      /** The question as the engine asked it, about the account as it was drawn then. */
      disconnect: {
        account: GoogleAccount;
        question: Extract<GoogleRemovalQuestion, { kind: "ask" }>;
        reviewed: number;
        stamp: HelloStamp;
      };
    }
  | null;
/** An account Remove all didn't take from a bot, or got no answer about, and what is said of it. */
type NotRemoved = { botId: string; accountId: string; text: string };
/** The choice of a bot that is gone, until the person makes another: no bot has this id. */
const GONE = "";
/** Where an action was asked, and so where what it answered shows: an account, or a bot there. */
type Scope = { accountId: string; botId?: string };

/** No accounts: one list, the same every time, so nothing that reads it starts again. */
const NO_ACCOUNTS: readonly GoogleAccount[] = [];

/**
 * Connections is listed: the engine's owner has an account there, or this app can connect one, or
 * the engine offers a service to link. T3 Code's row lists it too, for any device that may operate
 * (`useT3Code`).
 */
export const connectionsListed = (
  engine: boolean,
  google: GoogleOffer | undefined,
  accounts: readonly GoogleAccount[] | undefined,
  services: readonly ChatServiceName[] | undefined,
): boolean =>
  engine &&
  (shownAccounts(accounts) !== null ||
    (google?.groups.length ?? 0) > 0 ||
    (services?.length ?? 0) > 0);

/**
 * What is open stays while no account is listed: adding an app, or a sign-in, which says how it
 * ended when the engine's connection goes while the browser is open. Setting up a task may have
 * such a sign-in open, and closes itself without one.
 */
const forNoAccount = (over: Over) =>
  over === "add-app" ||
  over === "task" ||
  (over !== null && typeof over === "object" && "signIn" in over);

/** The accounts Settings shows: only to the owner, and only once there is one. */
const shownAccounts = (accounts: readonly GoogleAccount[] | undefined) =>
  accounts && accounts.length > 0 ? accounts : null;

/**
 * Why Google's page has no account to show: no engine to ask, one that is still telling, one that
 * has none, or one that shows them only on the computer it runs on. That one is named unless it is
 * this one, whatever the person called it.
 */
export function noAccountWords({
  connection,
  connections,
  discovery,
  botHomes,
}: Pick<ClawtrateState, "connection" | "connections" | "discovery" | "botHomes">): string {
  const { computer, googleAccounts, scopes, status } = connection;
  if (status !== "connected") return BACKGROUND_WORDS.notConnected;
  if (connections) return BY_WORDS.noAccounts;
  // The accounts come with the bots and their tasks.
  if (googleAccounts && scopes.includes("owner") && !liveRead(discovery.tasksRead, connection))
    return ACCESS_WORDS.loadingAccounts;
  return computer === undefined ||
    /^this (?:Mac|PC|computer)$/.test(computer) ||
    backgroundShown(connection, botHomes)
    ? ACCESS_WORDS.notShown
    : ACCESS_WORDS.shownOn(computer);
}

/** The bot an account's page opens on: the first that holds access there, else the first. */
const firstBot = (account: GoogleAccount | undefined, bots: readonly Bot[]) =>
  (account && bots.find((bot) => holds(account, bot.id))) ?? bots[0];

export function useConnectionsSection({
  bots: listedBots,
  initialBot = null,
  back,
  announce,
  shown,
  asked,
  calendarFor = null,
  onCalendarDone,
  onServiceShown,
  engine,
  openUpdates,
  notYet,
  t3Code,
  openBot,
}: {
  bots: readonly Bot[];
  initialBot?: Bot | null;
  back: ReactNode;
  announce: (text: string) => void;
  shown: boolean;
  /** What a link opened Settings for (`initialService`). */
  asked: AskedService | null;
  /** The bot a routine's form opened Settings to give the calendar, and the way back to the form. */
  calendarFor?: string | null;
  onCalendarDone?: () => void;
  onServiceShown?: ((service: ChatServiceName | null) => void) | undefined;
  engine: Parameters<typeof useServiceLinks>[0]["engine"];
  openUpdates: () => void;
  /** This Mac's background bots can't use accounts yet: that line is all it has. */
  notYet: boolean;
  t3Code: T3CodeSetting;
  /** Opens a bot's chat, in place of Settings; null where there is none to open. */
  openBot: ((botId: string) => void) | null;
}): SectionView {
  const bots = useMemo(() => botsToldApart(listedBots), [listedBots]);
  const bridge = useBridge();
  const land = useLanding();
  const state = useClawtrateState();
  const accounts = state.connections?.accounts ?? NO_ACCOUNTS;
  const reviewed = state.connections?.reviewed ?? 0;
  const { gatewayId, target, hello } = state.connection;
  const stamp: HelloStamp = { gatewayId, target, hello };
  const sendOffered = useContext(SendAskOffered);

  const [page, setPage] = useState<Page>(
    initialBot
      ? { page: "bot", id: initialBot.id, sequence: initialBot.botSequence }
      : { page: "list" },
  );
  // The list by app or by bot, kept while Settings is open.
  const [by, setBy] = useState<By>(initialBot ? "bot" : "app");
  // The bot whose page was opened last from the list by bot: By bot's own for setting up a task or
  // linking.
  const [byBotOwn, setByBotOwn] = useState<string | null>(initialBot?.id ?? null);
  // Else the one whose chat is open behind Settings.
  const cameFrom = (by === "bot" ? byBotOwn : null) ?? chatBotId(state.botHomeId ?? "");
  const services = useServiceLinks({
    // Its own list shows each bot's label under its name.
    bots: listedBots,
    first: cameFrom,
    announce,
    shown,
    asked,
    onServiceShown,
    engine,
    openUpdates,
    openBot,
  });
  const t3 = useT3CodeRow(t3Code, announce);
  // The account a page was opened on stays its account while it is listed; while it isn't, the
  // page shows another, and comes back to it when it is listed again.
  const account =
    page.page === "account"
      ? (accounts.find((each) => each.id === page.id) ??
        accounts.find((each) => each.state === "connected" && each.confirmed) ??
        accounts[0])
      : undefined;
  // The bot chosen stays while the page is open, whatever changes. Once it's gone (`GONE`) no other
  // takes its place under a switch, nor a later one of its id: the person chooses. With no bot yet
  // (null), the first to come is the one.
  const [botId, setBotId] = useState<string | null>(null);
  const bot = botId === null ? bots[0] : bots.find((each) => each.id === botId);
  const pageBot =
    page.page === "bot"
      ? bots.find(
          (each) =>
            each.id === page.id &&
            (page.sequence === undefined || each.botSequence === page.sequence),
        )
      : undefined;
  // Opened to give a bot the calendar: on that, or on connecting an account first. Whatever ends it
  // leads back to where it was asked, and anything else the person goes on to is no longer about it.
  const [calendar, setCalendar] = useState<{ botId: string; accountId: string | null } | null>(
    calendarFor === null ? null : { botId: calendarFor, accountId: null },
  );
  const [over, setOver] = useState<Over>(() => {
    if (calendarFor === null) return null;
    if (jobsFor(accounts, state.connection.google).includes("calendar")) return "task";
    return accounts.length === 0 && state.connection.google?.groups.includes("calendar")
      ? { signIn: { kind: "connect", asked: ["calendar"] } }
      : null;
  });
  const [filter, setFilter] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // What the last sign-in or removal came to, on its account's page until the page is left or the
  // account's next change.
  const [came, setCame] = useState<(Said & { accountId: string }) | null>(null);
  // Only its owner on this computer is told what the engine offers for Google.
  const offer = state.connection.google;
  const connects = offer !== undefined && offer.groups.length > 0;
  const offersServices = services.apps.length > 0;
  /** Add app has something to add: a Google account, or a service to link. */
  const adds = connects || offersServices;
  // Activity can include attempts before the first account is connected.
  const canShowActivity = connects || accounts.length > 0;
  /** Where the bot answers in Slack or Discord. */
  const placesOf = (id: string) =>
    services.places
      .filter((place) => place.bots.some((each) => each.id === id))
      .map((place) => ({ ...place, where: place.whereBot(id) }));
  // A refusal, the answer of an account's last write when it went wrong (a write that worked is
  // said through Settings' announcer): kept by account, with the bot it was for, and drawn once,
  // on that account's page, while that bot is shown. It goes only when a new write for that
  // account is sent, or the account leaves the list; moving between pages never clears it, and a
  // dropped connection leaves it, so it is said once the account is back. One from setting up a
  // task has what was `asked`, and goes once all of that is on.
  const [answers, setAnswers] = useState<
    Readonly<
      Record<
        string,
        { botId?: string | undefined; text: string; asked?: readonly GoogleAbility[] | undefined }
      >
    >
  >({});
  // What Remove all left, for the bot's page. A dropped connection takes the accounts off the list
  // and leaves this, so it is said once they are back. It goes once the bot holds nothing on that
  // account, or with a new write for the two.
  const [notRemoved, setNotRemoved] = useState<readonly NotRemoved[]>([]);
  const moreButton = useRef<HTMLButtonElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const addApp = (event: React.MouseEvent<HTMLButtonElement>) => {
    addButton.current = event.currentTarget;
    setOver("add-app");
  };

  // Each account's times leaving the list: a write whose account left while it was under way
  // drops its answer, even once the account is back.
  const leaves = useRef(new Map<string, number>());
  const listed = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    // No list, as on a dropped connection, doesn't mean an account left.
    if (accounts === NO_ACCOUNTS) return;
    const now = new Set(accounts.map((each) => each.id));
    for (const was of listed.current)
      if (!now.has(was)) leaves.current.set(was, (leaves.current.get(was) ?? 0) + 1);
    listed.current = now;
    setAnswers((held) => {
      const kept = Object.entries(held).filter(([of, { botId: to, asked }]) => {
        if (!asked || to === undefined) return now.has(of);
        const on = accounts.find((each) => each.id === of);
        if (!on) return false;
        const allowed = allowedFor(on, to);
        return asked.some((ability) => !allowed.includes(ability));
      });
      return kept.length === Object.keys(held).length ? held : Object.fromEntries(kept);
    });
  }, [accounts]);
  useEffect(() => {
    if (accounts.length === 0) return;
    const kept = notRemoved.filter((each) =>
      heldAccounts(accounts, each.botId).some((of) => of.id === each.accountId),
    );
    if (kept.length < notRemoved.length) setNotRemoved(kept);
  }, [accounts, notRemoved]);

  // Who else can change a bot, said over its switches before anything is allowed: read each time the
  // section opens.
  const [changers, setChangers] = useState<readonly BotChanger[]>([]);
  useEffect(() => {
    if (!shown) return;
    let current = true;
    // Refused by an engine from before, which has nobody else.
    bridge.invoke({ type: "listBotChangers" }).then(
      (read) => current && setChangers(read),
      () => current && setChangers([]),
    );
    return () => {
      current = false;
    };
  }, [bridge, shown, gatewayId, target, hello]);

  // A question that goes by itself takes with it what opened it, at times: once it has tried to
  // give the keyboard back, on the next frame, a keyboard left nowhere goes where Remove's does.
  const closeGone = useCallback(
    (accountId: string | null) => {
      setOver(null);
      requestAnimationFrame(() => land(accountId));
    },
    [land, setOver],
  );
  // A dialog stays only while what it acts on is there: a Remove whose bot no longer holds
  // anything on its account goes, sending nothing.
  const removeAsked =
    over !== null && typeof over === "object" && "remove" in over ? over.remove : null;
  const removeHeld =
    removeAsked !== null &&
    accounts.some((each) => each.id === removeAsked.accountId && holds(each, removeAsked.botId));
  useEffect(() => {
    if (removeAsked && !removeHeld) closeGone(removeAsked.accountId);
  }, [removeAsked, removeHeld, closeGone]);

  // The same for drafts and sending: only while both are still on there.
  const draftsAsked =
    over !== null && typeof over === "object" && "draftsOff" in over ? over.draftsOff : null;
  const draftsAccount = accounts.find((each) => each.id === draftsAsked?.accountId);
  const draftsHeld =
    draftsAsked !== null &&
    draftsAccount !== undefined &&
    allowedFor(draftsAccount, draftsAsked.botId).includes("draft") &&
    sendOf(draftsAccount, draftsAsked.botId) === "ask";
  useEffect(() => {
    if (draftsAsked && !draftsHeld) closeGone(draftsAsked.accountId);
  }, [draftsAsked, draftsHeld, closeGone]);

  // The same for all of a bot's access: only the accounts the question names, and only while the
  // bot holds something on one of them.
  const allAsked =
    over !== null && typeof over === "object" && "removeAll" in over ? over.removeAll : null;
  const allHeld = allAsked
    ? heldAccounts(accounts, allAsked.botId).filter((each) => allAsked.accountIds.includes(each.id))
    : [];
  const allGone = allAsked !== null && allHeld.length === 0;
  useEffect(() => {
    if (allGone) closeGone(null);
  }, [allGone, closeGone]);

  // A disconnected account can take with it what opened the question, "…" too, which has the keyboard
  // back by then: the list has the account so only after the answer. Once it does, and the question
  // has tried to give the keyboard back, one left nowhere goes where Remove's does.
  const [ended, setEnded] = useState<GoogleAccount | null>(null);
  const endedListed =
    ended !== null && accounts.find((each) => each.id === ended.id)?.state === "disconnected";
  useEffect(() => {
    if (!endedListed) return;
    setEnded(null);
    requestAnimationFrame(() => requestAnimationFrame(() => land(ended.id)));
  }, [ended, endedListed, land]);

  // A bot that's gone takes its page with it: the list, with the keyboard on its title if the page
  // held it.
  const botGone = page.page === "bot" && !pageBot;
  useEffect(() => {
    if (!botGone) return;
    setPage({ page: "list" });
    setOver(null);
    const now = document.activeElement;
    if (shown && (now === null || now === document.body))
      document.querySelector<HTMLElement>("#b-section-title")?.focus();
  }, [botGone, shown]);

  // On an account's page the first bot to come is the one chosen where there was none, and a choice
  // whose bot is gone is let go. That is said once, as soon as the page shows it with nothing over
  // it: a card over the page keeps what is said behind it from being heard.
  const first = bots[0]?.id;
  const permits = shown && account !== undefined && !accountState(account, offer);
  const goneSaid = useRef(true);
  useEffect(() => {
    if (account === undefined) return;
    if (botId === null) {
      if (first !== undefined) setBotId(first);
    } else if (botId !== GONE) {
      if (bot) return;
      goneSaid.current = false;
      setBotId(GONE);
    } else if (permits && over === null && !goneSaid.current) {
      goneSaid.current = true;
      announce(first === undefined ? ACCESS_WORDS.noBots : ACCESS_WORDS.botGone);
    }
  }, [account, botId, bot, first, permits, over, announce]);
  // Another engine has its own accounts and bots: its list, with nothing chosen on the one before.
  useMachineChange(useLastVerified(state.connection), () => {
    setPage({ page: "list" });
    setOver(null);
    setBotId(null);
    setByBotOwn(null);
    setCalendar(null);
  });

  // With no account listed, as on a reconnect, what was open over its page goes and stays gone.
  useEffect(() => {
    if (accounts.length === 0) setOver((now) => (forNoAccount(now) ? now : null));
  }, [accounts]);

  /**
   * Another page, with the keyboard on its title; back to the list, on the row or button that
   * opened the page, as Settings' other pages do.
   */
  const go = (next: Page) => {
    const from =
      next.page !== "list"
        ? null
        : page.page === "account"
          ? `[data-page="${CSS.escape(connectionPage(page.id))}"]`
          : page.page === "bot"
            ? `[data-page="${CSS.escape(botPage(page.id))}"]`
            : page.page === "activity"
              ? '[data-page="activity"]'
              : null;
    flushSync(() => {
      setPage(next);
      setOver(null);
      setCame(null);
      if (next.page === "account")
        setBotId(
          firstBot(
            accounts.find((each) => each.id === next.id),
            bots,
          )?.id ?? null,
        );
      if (next.page === "activity") setFilter(null);
      if (next.page === "bot") setByBotOwn(next.id);
    });
    (
      (from ? document.querySelector<HTMLElement>(from) : null) ??
      document.querySelector<HTMLElement>("#b-section-title")
    )?.focus();
  };

  // One action at a time: while one is under way the section's others wait, holding the keyboard
  // but ignoring presses. What it answers goes on its own account's page.
  const run = async (work: () => Promise<unknown>, said: string, of: Scope) => {
    setBusy(true);
    setCame(null);
    // A new write for the account is sent: what it answered before goes.
    setAnswers(({ [of.accountId]: _sent, ...rest }) => rest);
    setNotRemoved((held) =>
      held.filter((each) => each.accountId !== of.accountId || each.botId !== of.botId),
    );
    const left = leaves.current.get(of.accountId) ?? 0;
    try {
      await work();
      announce(said);
    } catch (failure) {
      const text = changeFailed(failure);
      if ((leaves.current.get(of.accountId) ?? 0) === left)
        setAnswers((held) => ({ ...held, [of.accountId]: { botId: of.botId, text } }));
    } finally {
      setBusy(false);
    }
  };
  const answerOn = (of: GoogleAccount | undefined, on: Bot | undefined) => {
    const held = of ? answers[of.id] : undefined;
    if (!held || (held.botId !== undefined && held.botId !== on?.id)) return null;
    return held.asked ? failedWords({ asked: held.asked, text: held.text }, of, on) : held.text;
  };

  const toggle = (of: GoogleAccount, who: Bot, ability: GoogleAbility, on: boolean) => {
    if (busy) return;
    const { id: connectionId, address } = of;
    const { id: to, name } = who;
    // Off for drafts takes sending with it: ask first, on what the owner sees now.
    if (ability === "draft" && on && sendOf(of, to) === "ask") {
      setOver({ draftsOff: { accountId: connectionId, botId: to, reviewed } });
      return;
    }
    const pressed = document.activeElement;
    void run(
      () =>
        bridge.invoke({
          type: "setGoogleAccess",
          connectionId,
          botId: to,
          abilities: [ability],
          mode: on ? "off" : "allow",
          reviewed,
          stamp,
        }),
      `${ABILITY_WORDS[ability].name} ${on ? "off" : "allowed"} for ${name} on ${address}.`,
      { accountId: connectionId, botId: to },
    ).then(() =>
      // A switch that can't come back on is disabled as it goes off, and lets the keyboard go. One
      // that left the page leaves the keyboard where it fell.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (pressed?.isConnected) land(connectionId);
        }),
      ),
    );
  };
  const draftsOff = () => {
    if (busy || !draftsAsked || !draftsAccount) return;
    const { accountId, botId: to, reviewed: seen } = draftsAsked;
    const name = bots.find((each) => each.id === to)?.name ?? ACCESS_WORDS.removedBot;
    setOver(null);
    void run(
      () =>
        bridge.invoke({
          type: "setGoogleAccess",
          connectionId: accountId,
          botId: to,
          abilities: ["draft"],
          mode: "off",
          reviewed: seen,
          stamp,
        }),
      `${ABILITY_WORDS.draft.name} and ${ACCESS_WORDS.send} off for ${name} on ${draftsAccount.address}.`,
      { accountId, botId: to },
    );
  };
  const chooseSend = (of: GoogleAccount, who: Bot, mode: "off" | "ask", seen: number) => {
    if (busy) return;
    const { id: connectionId, address } = of;
    const { id: to, name } = who;
    void run(
      () =>
        bridge.invoke({
          type: "setGoogleSend",
          connectionId,
          botId: to,
          mode,
          reviewed: seen,
          stamp,
        }),
      `${ACCESS_WORDS.send} ${mode === "ask" ? "set to Ask" : "off"} for ${name} on ${address}.`,
      { accountId: connectionId, botId: to },
    );
  };
  const askRemove = (accountId: string, botId: string) =>
    setOver({ remove: { accountId, botId, reviewed } });
  const remove = () => {
    if (busy || !removeAsked) return;
    const { accountId, botId: to, reviewed: seen } = removeAsked;
    const address = accounts.find((each) => each.id === accountId)?.address ?? "";
    const name = bots.find((each) => each.id === to)?.name ?? ACCESS_WORDS.removedBot;
    setOver(null);
    // The question gives the keyboard back to what opened it on the next frame; once that and the
    // button that opened it have gone with the access, the keyboard goes to the bot's tab.
    requestAnimationFrame(() => requestAnimationFrame(() => land(accountId)));
    void run(
      () =>
        bridge.invoke({
          type: "removeGoogleAccess",
          connectionId: accountId,
          botId: to,
          reviewed: seen,
          stamp,
        }),
      BY_WORDS.removedFrom(name, [address]),
      { accountId, botId: to },
    );
  };

  // One account after the other, each held to what the owner saw as the question opened. A refusal
  // leaves the others to go; with no answer the rest aren't tried. What wasn't removed is said for
  // each account.
  const removeAll = async () => {
    if (busy || !allAsked) return;
    const { botId: to, reviewed: seen } = allAsked;
    const name = bots.find((each) => each.id === to)?.name ?? ACCESS_WORDS.removedBot;
    const asked = allHeld.map(({ id, address }) => ({ id, address }));
    setOver(null);
    requestAnimationFrame(() => requestAnimationFrame(() => land(null)));
    setBusy(true);
    setAnswers((held) =>
      Object.fromEntries(Object.entries(held).filter(([id]) => !asked.some((of) => of.id === id))),
    );
    setNotRemoved((held) => held.filter((each) => each.botId !== to));
    let failed = false;
    let lost = false;
    for (const { id, address } of asked) {
      let text: string = BY_WORDS.notRemoved(name, address);
      if (!lost)
        try {
          await bridge.invoke({
            type: "removeGoogleAccess",
            connectionId: id,
            botId: to,
            reviewed: seen,
            stamp,
          });
          continue;
        } catch (failure) {
          const said = changeFailed(failure);
          lost = said === ACCESS_WORDS.unknown;
          text = lost ? BY_WORDS.removeLost(address) : `${text} ${said}`;
        }
      failed = true;
      setNotRemoved((held) => [...held, { botId: to, accountId: id, text }]);
    }
    if (!failed) {
      // "All" only when the record now says so: another window can have given the bot something
      // meanwhile, or it still answers in Slack or Discord. Otherwise, and while no record is
      // here, what was removed is named.
      const { connections: now, serviceLinks } = bridge.getState();
      const answers = serviceLinks?.links.some((each) => each.botId === to && !each.trouble);
      announce(
        now && heldAccounts(now.accounts, to).length === 0 && !answers
          ? BY_WORDS.removedAll(name)
          : BY_WORDS.removedFrom(
              name,
              asked.map((each) => each.address),
            ),
      );
    }
    setBusy(false);
  };
  /** The choice of Off or Ask for the bot on the account, while this app offers it. */
  const sendFor = (of: GoogleAccount, who: Bot): SendChoice | null =>
    sendOffered
      ? {
          canAsk: offer?.groups.includes("mail") === true,
          reviewed,
          onChoose: (mode, seen) => chooseSend(of, who, mode, seen),
        }
      : null;

  /** An account's page on a bot, from the card that sets up a task. */
  const showOn = (of: GoogleAccount, who: Bot) => {
    setCalendar(null);
    go({ page: "account", provider: "google", id: of.id });
    setBotId(who.id);
    // After the card gave the keyboard back to what opened it.
    requestAnimationFrame(() => document.querySelector<HTMLElement>("#b-section-title")?.focus());
  };
  /** What a task's Allow left to say when its card can't: on the account's page, for that bot. */
  const keepFailed = ({ accountId, ...held }: TaskFailed) =>
    setAnswers((all) => ({ ...all, [accountId]: held }));
  /**
   * The card closed itself: the list, or the account's page when an Allow left something to say.
   * The row that opened the card may be gone too, so a keyboard left nowhere goes to the title,
   * also when the card closed because the engine went.
   */
  const taskGone = (failed: TaskFailed | null) => {
    setCalendar(null);
    if (failed) {
      keepFailed(failed);
      setPage({ page: "account", provider: "google", id: failed.accountId });
      setBotId(failed.botId);
    }
    setOver(null);
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (now === null || now === document.body)
        document.querySelector<HTMLElement>("#b-section-title")?.focus();
    });
  };
  const allowForTask = async (
    of: GoogleAccount,
    who: Bot,
    job: Job,
    reads: boolean,
    missing: readonly Missing[],
    seen: number,
    open: () => boolean,
  ): Promise<string | null> => {
    setBusy(true);
    setCame(null);
    setAnswers(({ [of.id]: _sent, ...rest }) => rest);
    setNotRemoved((held) =>
      held.filter((each) => each.accountId !== of.id || each.botId !== who.id),
    );
    const failed = await turnOn(bridge, {
      ...{ job, reads, accountId: of.id, bot: who },
      ...{ missing, seen, stamp },
    });
    setBusy(false);
    if (failed !== null) {
      const asked = missing.map(({ ability }) => ability);
      if (!open()) keepFailed({ accountId: of.id, botId: who.id, asked, text: failed });
      return failed;
    }
    const text = TASK_WORDS.updated(who.name);
    if (open() && calendar) onCalendarDone?.();
    else if (open()) {
      showOn(of, who);
      setCame({ accountId: of.id, text, tone: "ok" });
    }
    announce(text);
    return null;
  };

  /** A sign-in card: what the last one or a removal came to is past. */
  const openSignIn = (signIn: SignInFor) => {
    setCame(null);
    setOver({ signIn });
  };
  /** The account a sign-in ended at: its page, saying what came of it. */
  const signedIn = (id: string, text: string | null) => {
    if (calendar) {
      setCalendar({ ...calendar, accountId: id });
      setOver("task");
      if (text !== null) announce(text);
      return;
    }
    if (page.page === "bot" || (page.page === "account" && account?.id === id)) setOver(null);
    else {
      go({ page: "account", provider: "google", id });
      // After the card gave the keyboard back to what opened it.
      requestAnimationFrame(() => document.querySelector<HTMLElement>("#b-section-title")?.focus());
    }
    if (text === null) return;
    setCame({ accountId: id, text, tone: "ok" });
    announce(text);
  };
  /** A service's page, from Add an app or a bot's page: back from there is the list. */
  const openService = ({ open }: Pick<ServiceApp, "open">) => {
    setPage({ page: "list" });
    setOver(null);
    setCame(null);
    open();
    // After the card gave the keyboard back to what opened it.
    requestAnimationFrame(() => document.querySelector<HTMLElement>("#b-section-title")?.focus());
  };
  const removalCame = (of: GoogleAccount, kind: GoogleRemoval["kind"]) => {
    setOver(null);
    const words = removalEnded(kind);
    if (!words) return;
    if (words.tone === "ok") announce(words.text);
    // That an account is disconnected, its page says itself.
    if (kind !== "disconnected") setCame({ accountId: of.id, ...words });
    if (kind === "disconnected" || kind === "removed-here") setEnded(of);
  };
  // A pending question belongs to this visit to the account. Opening another menu also
  // leaves it behind, even if the person closes the menu before the question arrives.
  const asking = useRef<symbol | null>(null);
  const leaveQuestion = useCallback(() => {
    if (asking.current === null) return;
    asking.current = null;
    setBusy(false);
  }, []);
  const onAccount = shown && !services.page && !notYet && account !== undefined;
  useLayoutEffect(
    () => leaveQuestion,
    [leaveQuestion, bridge, gatewayId, target, hello, onAccount, page, account?.id],
  );
  useLayoutEffect(() => {
    if (over !== null) leaveQuestion();
  }, [leaveQuestion, over]);

  /** Asks the engine the question to show before Disconnect: nothing changes until it is answered. */
  const askDisconnect = async () => {
    if (busy || !account) return;
    const request = Symbol();
    asking.current = request;
    setOver(null);
    setCame(null);
    setEnded(null);
    setBusy(true);
    const question = await bridge
      .invoke({
        type: "googleRemovalAsk",
        stamp,
        connectionId: account.id,
        action: "disconnect",
        reviewed,
      })
      .catch((): GoogleRemovalQuestion => ({ kind: "failed" }));
    if (asking.current !== request) {
      if (question.kind === "ask")
        void bridge
          .invoke({ type: "googleRemovalAnswer", id: question.id, yes: false })
          .catch(() => {});
      return;
    }
    asking.current = null;
    setBusy(false);
    if (question.kind === "ask") setOver({ disconnect: { account, question, reviewed, stamp } });
    else removalCame(account, "failed");
  };
  const signInCard = over !== null && typeof over === "object" && "signIn" in over && (
    <SignInDialog
      key={JSON.stringify(over.signIn)}
      of={over.signIn}
      offer={offer ?? NO_OFFER}
      accounts={accounts}
      reviewed={reviewed}
      stamp={stamp}
      fallbackFocus={page.page === "list" ? addButton : moreButton}
      onDone={signedIn}
      onAgain={(accountId, asked) => {
        if (page.page !== "bot" && (page.page !== "account" || account?.id !== accountId))
          go({ page: "account", provider: "google", id: accountId });
        openSignIn({ kind: "reconnect", accountId, asked });
      }}
      onShow={() => {
        setCalendar(null);
        setBy("app");
        go({ page: "list" });
      }}
      onClose={() => (calendar && onCalendarDone ? onCalendarDone() : setOver(null))}
    />
  );

  if (notYet && !t3.row)
    return {
      title: ACCESS_WORDS.section,
      back,
      body: (
        <SettingsPage>
          <p className="cx-line" data-testid="access-not-yet">
            {BACKGROUND_WORDS.googleNotYet}
          </p>
        </SettingsPage>
      ),
      foot: null,
    };

  const crumb = <BackTo name={ACCESS_WORDS.section} onClick={() => go({ page: "list" })} />;

  if (services.page) return services.page;

  const removeConfirm = removeAsked && removeHeld && (
    <RemoveConfirm
      bot={bots.find((each) => each.id === removeAsked.botId)?.name ?? ACCESS_WORDS.removedBot}
      address={accounts.find((each) => each.id === removeAsked.accountId)?.address ?? ""}
      busy={busy}
      fallbackFocus={moreButton}
      onRemove={remove}
      onCancel={() => setOver(null)}
    />
  );

  const draftsConfirm = draftsAsked && draftsHeld && (
    <DraftsOffConfirm
      bot={bots.find((each) => each.id === draftsAsked.botId)?.name ?? ACCESS_WORDS.removedBot}
      address={draftsAccount.address}
      busy={busy}
      fallbackFocus={moreButton}
      onTurnOff={draftsOff}
      onCancel={() => setOver(null)}
    />
  );

  if (page.page === "activity" && canShowActivity) {
    // A bot removed since it was chosen is no choice any more: every bot's attempts show.
    const of = bots.some((each) => each.id === filter) ? filter : null;
    return {
      title: ACCESS_WORDS.activity,
      back: crumb,
      actions: <ActivityFilter bots={bots} value={of} onChange={setFilter} />,
      body: (
        <ActivityPage
          bots={bots}
          // Another connection's reads are its own: nothing of the last one's shows, nor its time.
          key={JSON.stringify(stamp)}
          accounts={state.connections?.accounts}
          filter={of}
          shown={shown}
          announce={announce}
        />
      ),
      foot: null,
    };
  }

  if (page.page === "account") {
    const canRemove = !!account && !!bot && account.grantsKnown && holds(account, bot.id);
    const signsIn = !!account && canSignIn(account, offer);
    const disconnects = !!account && canDisconnect(account, offer);
    // "…" only when it holds something: an account to choose or add, or something to do with this.
    const more =
      !!account && (accounts.length > 1 || canRemove || connects || signsIn || disconnects);
    // While a disconnect asked for here tells Google, the page stays as it was: only Google's answer
    // says what is left there.
    const before =
      over !== null && typeof over === "object" && "disconnect" in over
        ? over.disconnect.account
        : ended;
    const shownAccount = account?.revokePending && before?.id === account.id ? before : account;
    return {
      title: ACCESS_WORDS.google,
      mark: <GoogleMark size={26} tile />,
      back: crumb,
      actions: more && (
        <MoreButton
          buttonRef={moreButton}
          accountId={account?.id ?? null}
          onPress={() => setOver("more")}
        />
      ),
      body: (
        <>
          <AccountPage
            account={shownAccount}
            none={noAccountWords(state)}
            accounts={accounts}
            bots={bots}
            bot={bot}
            busy={busy}
            answer={answerOn(account, bot)}
            said={came?.accountId === account?.id ? came : null}
            send={account && bot ? sendFor(account, bot) : null}
            offer={offer}
            whoElse={bot ? changersLine(changers, bot.name) : null}
            onBot={setBotId}
            onToggle={(ability, on) => account && bot && toggle(account, bot, ability, on)}
            onSwitch={() => setOver("accounts")}
            onRemove={() => account && bot && askRemove(account.id, bot.id)}
            onSignIn={() => account && openSignIn({ kind: "reconnect", accountId: account.id })}
            onAdd={(group) => account && openSignIn({ kind: "add", accountId: account.id, group })}
            onDisconnect={() => void askDisconnect()}
          />
          {over === "accounts" && account && (
            <AccountsDialog
              accounts={accounts}
              shown={account.id}
              onChoose={(id) => go({ page: "account", provider: "google", id })}
              onClose={() => setOver(null)}
            />
          )}
          {over === "more" && account && (
            <MoreDialog
              account={account}
              accounts={accounts}
              bot={canRemove ? bot : undefined}
              keptIn={disconnects ? (state.connection.computer ?? null) : null}
              onAdd={connects ? () => openSignIn({ kind: "connect" }) : undefined}
              onSignIn={
                signsIn ? () => openSignIn({ kind: "reconnect", accountId: account.id }) : undefined
              }
              onDisconnect={disconnects ? () => void askDisconnect() : undefined}
              onChoose={(id) => go({ page: "account", provider: "google", id })}
              onRemove={() => bot && askRemove(account.id, bot.id)}
              onClose={() => setOver(null)}
            />
          )}
          {draftsConfirm}
          {removeConfirm}
          {signInCard}
          {over !== null && typeof over === "object" && "disconnect" in over && (
            <DisconnectConfirm
              {...over.disconnect}
              fallbackFocus={moreButton}
              onEnded={(kind) => removalCame(over.disconnect.account, kind)}
            />
          )}
        </>
      ),
      foot: null,
    };
  }

  // None while the engine hasn't said which there are. One that offers a service has said it, also
  // where it has nothing of Google.
  const listedAccounts = state.connections?.accounts ?? (offersServices ? NO_ACCOUNTS : undefined);
  if (pageBot)
    return {
      title: pageBot.name,
      mark: <Avatar bot={pageBot} className="cx-bot-face" />,
      back: crumb,
      body: (
        <>
          <BotPage
            bot={pageBot}
            accounts={listedAccounts}
            none={noAccountWords(state)}
            busy={busy}
            answerOn={(of) => answerOn(of, pageBot)}
            notRemoved={notRemoved.filter((each) => each.botId === pageBot.id)}
            sendFor={(of) => sendFor(of, pageBot)}
            offer={offer}
            whoElse={changersLine(changers, pageBot.name)}
            places={placesOf(pageBot.id)}
            onPlace={openService}
            onToggle={(of, ability, on) => toggle(of, pageBot, ability, on)}
            onRemove={(of) => askRemove(of.id, pageBot.id)}
            onConnect={
              page.page === "bot" && page.sequence !== undefined && connects
                ? () => openSignIn({ kind: "connect" })
                : undefined
            }
            onSignInAgain={(of) => {
              if (page.page === "bot" && page.sequence !== undefined) {
                openSignIn({ kind: "reconnect", accountId: of.id });
                return;
              }
              // Back from there leads to the account's row, which the list by app has.
              setBy("app");
              showOn(of, pageBot);
            }}
            onRemoveAll={(of) =>
              setOver({
                removeAll: {
                  accountIds: of.map((each) => each.id),
                  botId: pageBot.id,
                  reviewed,
                },
              })
            }
          />
          {signInCard}
          {draftsConfirm}
          {removeConfirm}
          {allAsked && !allGone && (
            <RemoveAllConfirm
              bot={pageBot.name}
              googleOnly={placesOf(pageBot.id).length > 0}
              accounts={allHeld}
              busy={busy}
              onRemove={() => void removeAll()}
              onCancel={() => setOver(null)}
            />
          )}
        </>
      ),
      foot: null,
    };

  const { status } = state.connection;
  const loadingAccounts =
    listedAccounts === undefined &&
    (status === "connecting" || status === "reconnecting" || status === "connected");
  // Only once the engine has said there are none, or shows none, and where one can be connected.
  const none = adds && listedAccounts?.length === 0 && services.places.length === 0 && !t3.row;
  // A Member is shown no account, and is told who connects one.
  const member = isMembers(state.connection);
  const onceMarked = state.connection.servicesOnceMarked;
  // Only T3 Code is here, which is one switch for every bot, or what this device could add once it
  // is marked: there is no access to show by bot, and nothing for Activity to read.
  const rowsAlone = accounts.length === 0 && !adds && (t3.row !== null || onceMarked !== undefined);
  // Other services can be linked, and no Google account can, as the engine tells its owner. Someone
  // it shows no accounts is told nothing of Google.
  const notHere =
    offersServices && state.connections?.accounts.length === 0 && offer?.groups.length === 0
      ? (state.connection.computer ?? "this computer")
      : undefined;
  // Its chat opens with the question begun, in a message box that holds nothing; nothing is sent.
  // Not for a Member: the bot's main chat isn't theirs to write in.
  const askedBot = bots.find((each) => each.id === cameFrom) ?? bots[0];
  const askBot =
    openBot !== null &&
    gatewayId !== null &&
    state.connection.canOperate &&
    !member &&
    askedBot !== undefined
      ? () => {
          const taskKey = botMainConversationKey(askedBot.id, state.tasksByBot[askedBot.id]);
          addLinkWords({ gatewayId, taskKey, text: TASK_WORDS.otherAsk, onlyEmpty: true });
          openBot(askedBot.id);
        }
      : null;
  const hasJobs = bots.length > 0 && jobsFor(accounts, offer).length > 0;
  const starts = (hasJobs || askBot !== null) && (
    <GetStarted
      onTask={hasJobs ? () => setOver("task") : null}
      onAsk={askBot}
      foot={rowsAlone ? undefined : ACCESS_WORDS.listNote}
    />
  );
  return {
    title: ACCESS_WORDS.section,
    back,
    actions: (
      <>
        {canShowActivity && (
          <button
            type="button"
            className="button cx-activity-button"
            data-variant={adds ? "quiet" : undefined}
            data-page="activity"
            onClick={() => go({ page: "activity" })}
          >
            <HistoryIcon />
            <span>{ACCESS_WORDS.activity}</span>
          </button>
        )}
        {adds && (
          <button
            type="button"
            className="button cx-add-button"
            data-variant="primary"
            aria-haspopup="dialog"
            onClick={addApp}
          >
            <PlusIcon />
            {CONNECT_WORDS.addApp}
          </button>
        )}
      </>
    ),
    body: (
      <>
        {none || (member && !t3.row) ? (
          <NoConnections
            told={state.connections !== undefined}
            notHere={notHere}
            services={services.apps.map(({ service }) => service)}
            onAdd={member ? null : addApp}
          />
        ) : (
          <div className="cx-by">
            {!rowsAlone && <ByChoice by={by} onChoose={setBy} />}
            {by === "bot" && !rowsAlone ? (
              <ByBot
                accounts={state.connections?.accounts}
                loading={loadingAccounts}
                bots={bots}
                offer={offer}
                answersIn={(id) => [...new Set(placesOf(id).map(({ service }) => service))]}
                onOpen={(id) => go({ page: "bot", id })}
              >
                {starts}
              </ByBot>
            ) : (
              <ConnectionsList
                accounts={accounts}
                bots={bots}
                offer={offer}
                onOpen={(id) => go({ page: "account", provider: "google", id })}
                rows={
                  <>
                    {services.rows}
                    {onceMarked && <ServicesOnceMarked services={onceMarked} />}
                    {t3.row}
                  </>
                }
                foot={
                  notHere !== undefined
                    ? ACCESS_WORDS.notHereYet(notHere)
                    : notYet
                      ? BACKGROUND_WORDS.googleNotYet
                      : member
                        ? ACCESS_WORDS.askOwner()
                        : starts || rowsAlone
                          ? undefined
                          : ACCESS_WORDS.listNote
                }
              >
                {starts}
              </ConnectionsList>
            )}
          </div>
        )}
        {over === "task" && (
          <SetUpTaskDialog
            accounts={accounts}
            bots={bots}
            first={cameFrom}
            start={calendar && { job: "calendar", ...calendar }}
            offer={offer}
            reviewed={reviewed}
            stamp={stamp}
            busy={busy}
            onAllow={allowForTask}
            onView={showOn}
            onGone={taskGone}
            onClose={() => (calendar && onCalendarDone ? onCalendarDone() : setOver(null))}
          />
        )}
        {over === "add-app" && adds && (
          <AddAppDialog
            offer={connects ? offer : undefined}
            connected={accounts.length > 0}
            services={services.apps}
            t3MissingOn={t3Code.missingOn}
            onService={openService}
            onGoogle={() => openSignIn({ kind: "connect" })}
            onClose={() => setOver(null)}
          />
        )}
        {signInCard}
        {services.refused(by === "app" || rowsAlone)}
        {t3.refused}
        {over === null && services.card}
      </>
    ),
    foot: null,
  };
}
