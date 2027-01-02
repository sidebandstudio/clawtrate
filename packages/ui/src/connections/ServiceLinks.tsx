// Slack and Discord in Settings › Connections (#4187): a row on the list for each Slack workspace,
// and one for Discord, while the engine keeps a link there, also one that ended or is still being
// removed, and Add an app for a service with none; a page for each, with its links, Change bot and
// Unlink, and, while one answers, what a linked bot can do there; and linking, one step at a time,
// as the engine says it stands. Nothing shows unless the engine offers the service.

import type {
  Bot,
  ChatServiceName,
  HelloStamp,
  ServiceLink,
  ServiceLinkChannel,
  ServiceLinkOffer,
  ServiceLinking,
  ServiceLinksState,
} from "@clawtrate/core";
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import type { SectionView } from "../bots/AccountsSection.tsx";
import { Confirm } from "../bots/Dialog.tsx";
import { requestBotSettings } from "../bots/settings-request.ts";
import { updateElsewhere } from "../engine-update.ts";
import { machineName } from "../format.ts";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { useLastVerified, useMachineChange } from "../machine-change.ts";
import {
  BlocksIcon,
  ChatIcon,
  DownloadIcon,
  EyeIcon,
  FileIcon,
  HashIcon,
  LockIcon,
  LinkIcon,
  MoreIcon,
  PersonIcon,
  ReplyIcon,
  WarnIcon,
} from "../icons.tsx";
import {
  BackTo,
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
  SettingsSwitchRow,
} from "../settings/parts.tsx";
import { EngineUpdate, focusTitleOnRemoval } from "../Updates.tsx";
import type { useDesktopUpdateSnapshot } from "../update-reading.ts";
import { ConnectionRow, connectionPage } from "./ConnectionsList.tsx";
import {
  AddToServer,
  ChooseChannel,
  LinkingDialog,
  Means,
  MoreSheet,
  MoveConfirm,
  OpenPlace,
  ownLinkAt,
  PickBot,
  TurnOnConfirm,
} from "./ServiceDialogs.tsx";
import { ServiceMark } from "./service-marks.tsx";
import {
  askUseMeans,
  endedNote,
  filesWords,
  goesLine,
  movedWords,
  needsWords,
  noBotsLine,
  onlySaysOver,
  placeName,
  placeTitleBeside,
  placeWordsBeside,
  SERVICE_NAMES,
  SERVICE_WORDS,
  troubleLine,
  whereWords,
  whyNot,
} from "./service-words.ts";
import { ACCESS_WORDS, changeFailed } from "./words.ts";
import "./services.css";

/**
 * What a link opened Settings for: a service's page, or none for a way back that came too late.
 * `back`: the way back a linking waited for, so how that ended is news here too.
 */
export type AskedService = { service: ChatServiceName | null; back?: boolean };

/** A service's page: a Slack workspace's, or the service's own: Discord's, or before anything is linked. */
type ServicePage = { service: ChatServiceName; workspaceId: string | null };
/** What is open over a page. */
type Over =
  | { pick: string }
  | { move: string; to: string }
  | { unlink: string }
  | { channel: string }
  | { place: string; to: ServiceLinkChannel }
  // Asked for the bot that answers there and the place it is, as they were.
  | { turnOn: "use" | "read"; link: string; botId: string; placeId: string }
  | "more"
  | null;

/**
 * A service offered, for Add an app: whether it has a row on the list, what it waits for or how
 * linking it ended, and its page.
 */
export type ServiceApp = {
  service: ChatServiceName;
  linked: boolean;
  note: string | null;
  open: () => void;
};
/** A Slack workspace, or Discord, on the list: where that is, the bots that answer there, its page. */
export type ServicePlace = {
  key: string;
  service: ChatServiceName;
  where: string;
  bots: readonly Bot[];
  /** Where one of those bots answers. */
  whereBot: (botId: string) => string;
  open: () => void;
};

/** A service's name for a row. Two workspaces are two rows, so it says which it is too. */
export const PlaceName = ({ service, where }: Pick<ServicePlace, "service" | "where">) => (
  <>
    <span aria-hidden="true">{SERVICE_NAMES[service]}</span>
    <span className="visually-hidden">{`${SERVICE_NAMES[service]}, ${where}`}</span>
  </>
);

/** A link's switch on its page, or the button in its place while Slack is asked. */
const switchAt = (which: "use" | "read", linkId: string) => {
  const at = `[data-testid="${which}-${CSS.escape(linkId)}"]`;
  return `button${at}, ${at} button`;
};

/**
 * Where the links are, in the order the engine lists them: by workspace in Slack. A server's name in
 * Discord isn't always known, so all of it is one.
 */
export function serviceGroups(state: ServiceLinksState | undefined) {
  const groups = new Map<
    string,
    { service: ChatServiceName; workspaceId: string | null; links: ServiceLink[] }
  >();
  for (const link of state?.links ?? []) {
    if (!state?.offered.includes(link.service)) continue;
    const { service } = link;
    const workspaceId = service === "slack" ? link.workspaceId : null;
    const key = rowKey({ service, workspaceId });
    const group = groups.get(key) ?? { service, workspaceId, links: [] };
    group.links.push(link);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** The bots that can be linked now, in the bots' order. */
export function linkableBots(state: ServiceLinksState, bots: readonly Bot[]) {
  return bots.filter((bot) => !state.cannotLink.some((each) => each.botId === bot.id));
}

/**
 * A step of linking that is still under way: which one it is, until the next. Null once ended, and
 * for a step this app doesn't know, as a newer engine may send. `id`: which linking it is of.
 */
export function stepKey(linking: ServiceLinking | null, id = ""): string | null {
  switch (linking?.step) {
    case "confirm":
      return `confirm:${linking.request}`;
    case "browser":
    case "command":
    case "linking":
      return `${linking.step}:${linking.service}:${id}`;
    default:
      return null;
  }
}

/** Whether the engine lets its person change this of a link: nothing it doesn't say is shown. */
const offers = (link: ServiceLink, what: ServiceLinkOffer) => link.offers?.includes(what) === true;

/** Another channel is chosen from the list that reading the linked one gives. */
const choosesChannel = (link: ServiceLink) => offers(link, "read") && offers(link, "place");

/** The person's own conversation at the service, from which a channel there is linked. */
const ownChat = (link: ServiceLink) => link.direct && link.by === null && link.trouble === null;

/**
 * What stops a link, as it stands now. Once the service answers in the person's own conversation
 * there, the sign-in is back, and any other place has only to be linked again.
 */
const stoppedBy = ({ trouble }: ServiceLink, links: readonly ServiceLink[]) =>
  (trouble === "app-removed" || trouble === "sign-in-ended") && links.some(ownChat)
    ? "ended"
    : trouble;

/** The linkings whose page in the browser opened since this app started: their way back is known. */
const openedHere = new Set<string>();

export function useServiceLinks({
  bots,
  first,
  announce,
  shown,
  asked: opened,
  onServiceShown,
  engine,
  openUpdates,
  openBot,
}: {
  bots: readonly Bot[];
  /** The bot the person came from, chosen as linking asks which. */
  first: string | null;
  announce: (text: string) => void;
  /** Connections is the page of Settings that shows. */
  shown: boolean;
  asked: AskedService | null;
  /** Told the service whose page is on screen, and null for none. */
  onServiceShown?: ((service: ChatServiceName | null) => void) | undefined;
  /** The engine when it is older than this app, as Updates has it (`EngineUpdate`). */
  engine?: ReturnType<typeof useDesktopUpdateSnapshot>["engine"];
  /** To Settings › Updates. */
  openUpdates?: (() => void) | undefined;
  /** Leaves Settings for a bot, where it can. */
  openBot: ((botId: string) => void) | null;
}): {
  /** On the list, a row for each of `places`. */
  rows: ReactNode;
  places: readonly ServicePlace[];
  /**
   * Under the list, what a press on a card was refused with, or that nothing could be linked where no
   * row says it. `listed`: the list shows `rows`.
   */
  refused: (listed: boolean) => ReactNode;
  /** Over the list, the step of linking that asks something, or how it ended. */
  card: ReactNode;
  apps: readonly ServiceApp[];
  page: SectionView | null;
} {
  const bridge = useBridge();
  const state = useClawtrateState();
  const links = state.serviceLinks;
  const { gatewayId, target, hello } = state.connection;
  const stamp: HelloStamp = { gatewayId, target, hello };
  const reviewed = links?.reviewed ?? 0;
  const meansId = useId();

  const [page, setPage] = useState<ServicePage | null>(
    opened?.service ? { service: opened.service, workspaceId: null } : null,
  );
  const [over, setOver] = useState<Over>(null);
  const [busy, setBusy] = useState(false);
  // The person's own conversation a channel is being linked from, kept to start that again.
  const [channelFrom, setChannelFrom] = useState<string | null>(null);
  // Until the engine has asked the service: it says no step before that.
  const [asking, setAsking] = useState(false);
  // The linking a way back came for too late, while the engine still waits for the browser.
  const [unfinished] = useState(() => {
    const { linking: at, linkingId: id } = links ?? {};
    const its = opened?.service === null && at?.step === "browser" && !openedHere.has(id ?? "");
    return its ? { id, service: at.service } : null;
  });
  const [answer, setAnswer] = useState<string | null>(
    unfinished
      ? SERVICE_WORDS.unfinished[unfinished.service]
      : opened?.service === null
        ? SERVICE_WORDS.lateReturn
        : null,
  );
  // Said on the row of a service once its last link there was unlinked, until linking starts again.
  const [unlinked, setUnlinked] = useState<ChatServiceName | null>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  // The bot chosen to answer, for the request it was chosen on (none yet, while Discord waits for
  // its command); it goes with that linking.
  const [choice, setChoice] = useState<{ botId: string; request: string | null } | null>(null);
  // The card the person closed on this device: a step, whatever the engine answered, or an ending.
  const [closed, setClosed] = useState<string | null>(null);
  // The engine on which this window saw a linking under way: only then is its ending news here.
  const [sawOn, setSawOn] = useState<string | null>(
    // One already linked is said by its row: its button in the browser can be pressed again.
    opened?.back && links?.linking?.step !== "linked" ? (gatewayId ?? "") : null,
  );

  // Another engine has its own links: their list, with nothing open or chosen on the one before.
  useMachineChange(useLastVerified(state.connection), () => {
    setPage(null);
    setOver(null);
    setChoice(null);
    setClosed(null);
    setAnswer(null);
    setUnlinked(null);
    setChannelFrom(null);
  });

  const offered = links?.offered ?? [];
  const linking = links?.linking && offered.includes(links.linking.service) ? links.linking : null;
  const groups = serviceGroups(links);
  const botName = (id: string) =>
    bots.find((bot) => bot.id === id)?.name ?? SERVICE_WORDS.removedBot;

  // A page whose service is no longer offered goes back to the list. While the engine is away it
  // waits, and shows again with the links.
  const shownService = page && offered.includes(page.service) ? page : null;
  const pageOver = links !== undefined && page !== null && shownService === null;
  useEffect(() => {
    if (pageOver) setPage(null);
  }, [pageOver]);
  // The page open now, for an answer that comes once the person is elsewhere.
  const pageNow = useRef<ServicePage | null>(null);
  useEffect(() => {
    pageNow.current = shown ? page : null;
    onServiceShown?.(pageNow.current?.service ?? null);
  });
  // None only once Settings is gone: between two draws of a page, a way back from the browser would
  // find none open and open it again.
  useEffect(
    () => () => {
      pageNow.current = null;
      onServiceShown?.(null);
    },
    [onServiceShown],
  );

  // A question stays only while its link is there.
  const turnOn = over !== null && typeof over === "object" && "turnOn" in over ? over : null;
  const overLink =
    over !== null && typeof over === "object" && !("turnOn" in over)
      ? "pick" in over
        ? over.pick
        : "move" in over
          ? over.move
          : "channel" in over
            ? over.channel
            : "place" in over
              ? over.place
              : over.unlink
      : null;
  // Before a switch goes on: only while there is that switch, off, for that bot in that place.
  const turning =
    turnOn && bots.some((bot) => bot.id === turnOn.botId)
      ? links?.links.find(
          (each) =>
            each.id === turnOn.link &&
            each.botId === turnOn.botId &&
            each.placeId === turnOn.placeId &&
            each.by === null &&
            each.trouble === null &&
            offers(each, turnOn.turnOn) &&
            each[turnOn.turnOn] === "off",
        )
      : undefined;
  const overHeld = turnOn
    ? turning !== undefined
    : overLink === null ||
      links?.links.some(
        (each) =>
          each.id === overLink &&
          (choosesChannel(each) ||
            !(typeof over === "object" && over !== null && ("channel" in over || "place" in over))),
      );
  useEffect(() => {
    if (!overHeld) setOver(null);
  }, [overHeld]);

  const step = stepKey(linking, links?.linkingId);
  const known = links !== undefined;
  // While the engine still waits for the browser, a way back that came too late is said all the same.
  const lateStands = opened?.service === null && linking?.step === "browser";
  useEffect(() => {
    if (step === null) {
      // A dropped connection says no step: the same question is back after it, with the bot chosen.
      if (known) setChoice(null);
      return;
    }
    setSawOn(gatewayId ?? "");
    setClosed(null);
    if (!lateStands) setAnswer(null);
  }, [step, gatewayId, known, lateStands]);
  const saw = sawOn === (gatewayId ?? "");
  const result =
    linking?.step === "linked"
      ? `linked:${linking.linkId}`
      : linking?.step === "ended"
        ? `ended:${linking.service}:${linking.why}`
        : null;
  const ending = saw ? result : null;
  // The card shown: a step the person hasn't closed here, or an ending they haven't seen yet.
  const showing = step ?? ending;
  const carded = linking !== null && showing !== null && showing !== closed ? linking : null;
  // In the browser nothing is over the page. An end has a card where there is something to do about
  // it.
  const overPage =
    shown &&
    carded !== null &&
    carded.step !== "browser" &&
    (carded.step !== "ended" || carded.why === "admin" || carded.why === "expired");

  // How it ended is said as it is shown; an end with a card takes the keyboard itself.
  const endedWords =
    ending !== null &&
    ending !== closed &&
    linking?.step === "ended" &&
    linking.why !== "admin" &&
    linking.why !== "expired"
      ? linking.why === "outdated" && !groups.some((group) => group.service === linking.service)
        ? SERVICE_WORDS.outdatedFirst(linking.service, machineName(state.connection))
        : endedNote(linking, linking.service)
      : null;
  const endSaid = useRef("");
  useEffect(() => {
    // Under a new linking, how the last one ended is not left to be read.
    const words = step === null ? endedWords : "";
    if (words === null || words === endSaid.current) return;
    announce(words);
    endSaid.current = words;
  });

  // Its time ran out: the card says it, whatever it was refused before.
  const ended = saw && linking?.step === "ended" ? linking : null;
  const late = ended?.why === "expired";
  useEffect(() => {
    if (late) setAnswer(null);
  }, [late]);
  // A refusal that only says it is over goes once its end is shown, whichever comes first. One that
  // says why stays.
  const doubled = ended !== null && answer !== null && onlySaysOver(answer);
  useEffect(() => {
    if (doubled) setAnswer(null);
  }, [doubled]);

  // The button that opened a card may have gone with it: the keyboard goes to the page's title.
  useEffect(() => {
    if (overPage) return () => landOnTitle();
  }, [overPage]);
  // The question gives it back to its switch, or to the Cancel that stands there meanwhile.
  const turnOnAt = turnOn && switchAt(turnOn.turnOn, turnOn.link);
  useEffect(() => {
    if (turnOnAt) return () => landOnTitle(turnOnAt);
  }, [turnOnAt]);

  if (!links || offered.length === 0)
    return { rows: null, places: [], refused: () => null, card: null, apps: [], page: null };

  const go = (next: ServicePage | null) => {
    const from = page && !next ? `[data-page="${CSS.escape(connectionPage(rowKey(page)))}"]` : null;
    flushSync(() => {
      setPage(next);
      setOver(null);
      setAnswer(null);
    });
    (
      (from ? document.querySelector<HTMLElement>(from) : null) ??
      document.querySelector<HTMLElement>("#b-section-title")
    )?.focus();
  };

  // One action at a time; a refusal shows on the page under its card.
  const run = async (work: () => Promise<unknown>, said: string | null) => {
    if (busy) return false;
    setBusy(true);
    setAnswer(null);
    try {
      await work();
      if (said) announce(said);
      return true;
    } catch (failure) {
      setAnswer(changeFailed(failure));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const begin = (from: string | null, work: () => Promise<unknown>, button: string) => {
    setOver(null);
    setUnlinked(null);
    setChoice(null);
    setChannelFrom(from);
    // A refusal can arrive in the same draw as the browser step. How the one before ended is over.
    setSawOn(gatewayId ?? "");
    if (result !== null) setClosed(result);
    void run(work, null).then((started) => {
      const id = bridge.getState().serviceLinks?.linkingId;
      if (started && id !== undefined) openedHere.add(id);
      // A step closed here that the engine kept is this new linking's now.
      if (started) setClosed((now) => (now === step ? null : now));
      landOnTitle(button);
    });
  };
  const start = (service: ChatServiceName) =>
    begin(
      null,
      () => bridge.invoke({ type: "startServiceLink", service, stamp }),
      // The button pressed is Cancel now, and Add again after: the keyboard stays on it.
      `[data-testid="add-${service}"] button`,
    );
  const linkChannel = (linkId: string) =>
    begin(
      linkId,
      async () => {
        setAsking(true);
        try {
          await bridge.invoke({ type: "linkServiceChannel", linkId, stamp });
        } finally {
          setAsking(false);
        }
      },
      "[data-link-channel]",
    );
  // Closed on this device at once, whatever the engine answers; a refusal then shows on the page.
  const cancel = () => {
    const { linkingId } = links;
    if (linkingId === undefined) return;
    setClosed(step);
    setAnswer(null);
    bridge
      .invoke({ type: "cancelServiceLink", linkingId, stamp })
      .catch((failure: unknown) => setAnswer(changeFailed(failure)))
      .finally(() => landOnTitle());
  };

  const linkable = linkableBots(links, bots);
  // First the bot chosen here, then the one already linked to that place, then the one the person
  // came from, else the Main Bot.
  const request = linking?.step === "confirm" ? linking.request : null;
  const picked = choice && (choice.request ?? request) === request ? choice.botId : undefined;
  const there = linking?.step === "confirm" ? ownLinkAt(links, linking)?.botId : undefined;
  const chosen =
    (linking?.step === "linking" ? bots.find((bot) => bot.id === linking.botId) : undefined) ??
    linkable.find((bot) => bot.id === picked) ??
    linkable.find((bot) => bot.id === there) ??
    linkable.find((bot) => bot.id === first) ??
    linkable.find((bot) => bot.isDefault) ??
    linkable[0];
  const dialog = carded && overPage && (
    <LinkingDialog
      // Each card takes the keyboard as it opens; making the link stays on the one that asked.
      key={carded.step === "linking" ? "confirm" : carded.step}
      linking={carded}
      state={links}
      bots={bots}
      chosen={chosen}
      busy={busy}
      answer={answer}
      onChoose={(botId) => setChoice({ botId, request })}
      onCancel={cancel}
      onConfirm={(botId, replaces, instead) => {
        if (carded.step !== "confirm") return;
        void run(
          () =>
            bridge.invoke({
              type: "confirmServiceLink",
              request: carded.request,
              placeId: carded.placeId,
              botId,
              replaces,
              ...(instead && { instead }),
              reviewed,
              stamp,
            }),
          null,
        );
      }}
      onAgain={() => {
        const from = links.links.find((each) => each.id === channelFrom && ownChat(each));
        if (from) linkChannel(from.id);
        else start(carded.service);
      }}
      onClose={() => {
        setClosed(ending);
        // From another workspace's page, on to the one that was just linked.
        const made =
          carded.step === "linked" && links.links.find((each) => each.id === carded.linkId);
        if (!made || made.service !== "slack" || page?.service !== "slack") return;
        if (page.workspaceId !== made.workspaceId)
          go({ service: "slack", workspaceId: made.workspaceId });
      }}
    />
  );

  // The way back to the one still waited for came too late: starting again takes its place.
  const stalled =
    unfinished !== null &&
    unfinished.id === links.linkingId &&
    linking?.step === "browser" &&
    step !== closed;
  const again = stalled && (
    <button
      type="button"
      className="button"
      data-size="sm"
      data-again=""
      disabled={busy || linkable.length === 0}
      onClick={() => {
        // From the list, on to the page that says what to press in the browser.
        const at = groups.find((group) => group.service === unfinished.service);
        if (!page) go({ service: unfinished.service, workspaceId: at?.workspaceId ?? null });
        start(unfinished.service);
      }}
    >
      {SERVICE_WORDS.startAgain}
    </button>
  );

  /** What a service waits for, or how linking it ended, for each place that shows the service. */
  const standing = (service: ChatServiceName): string | null => {
    if (linking?.service !== service) return null;
    if (step !== null && step !== closed) {
      if (linking.step === "browser")
        return stalled ? SERVICE_WORDS.unfinished[service] : SERVICE_WORDS.waitBrowser[service];
      if (linking.step === "command") return SERVICE_WORDS.waitCommand[service];
    }
    return ending && endedNote(linking, service);
  };

  const places = groups.map((group): ServicePlace => ({
    key: rowKey(group),
    service: group.service,
    where: whereWords(group.links),
    // Only the bots that still answer there.
    bots: bots.filter((bot) => answeredBy(group.links, bot.id).length > 0),
    whereBot: (botId) => whereWords(answeredBy(group.links, botId)),
    open: () => go({ service: group.service, workspaceId: group.workspaceId }),
  }));
  const rows = (
    <>
      {groups.map((group, at) => {
        const { bots: answering, key, open, where } = places[at]!;
        const needs = groupNeeds(links, group.links, bots);
        const stands = standing(group.service);
        return (
          <ConnectionRow
            key={key}
            id={key}
            mark={<ServiceMark service={group.service} size={20} />}
            name={<PlaceName service={group.service} where={where} />}
            // As on a Google account's row, the name has said where.
            line={
              <>
                <span aria-hidden="true">
                  {where}
                  {needs && " · "}
                </span>
                {needs && (
                  <span className="cx-needs" data-tone="warn">
                    {needsWords(needs)}
                  </span>
                )}
                {stands && stands !== answer && <span className="cx-second">{stands}</span>}
              </>
            }
            bots={answering}
            onOpen={open}
          />
        );
      })}
    </>
  );
  const apps = offered.map((service) => {
    const linked = groups.find((group) => group.service === service);
    return {
      service,
      linked: linked !== undefined,
      note: standing(service),
      open: () => go({ service, workspaceId: linked?.workspaceId ?? null }),
    };
  });

  // A card over the page says itself what it was refused with.
  const answerLine = answer && !doubled && !dialog && (
    <p className="cx-line cx-answer" role="alert">
      {answer}
    </p>
  );

  const refused = (listed: boolean) => {
    if (answerLine && again)
      return (
        <div className="cx-again">
          {answerLine}
          {again}
        </div>
      );
    const onRow = listed && groups.some((group) => group.service === ended?.service);
    if (answerLine || ended?.why !== "refused" || !endedWords || onRow) return answerLine;
    return <p className="cx-line cx-answer">{endedWords}</p>;
  };

  if (!shownService) return { rows, places, refused, card: dialog, apps, page: null };

  const { service } = shownService;
  // A page opened before anything was linked shows the first link made there.
  const group = groups.find(
    (each) =>
      each.service === service &&
      (shownService.workspaceId === null || each.workspaceId === shownService.workspaceId),
  );
  const waiting =
    linking?.service === service &&
    step !== closed &&
    (linking.step === "browser" || linking.step === "command");
  const firstUpdate = !group && ended?.service === service && ended.why === "outdated";
  const unreachable = group ? outOfReach(links, group.links) : firstUpdate;
  const outdated = firstUpdate || links.outdated;
  const stands = unreachable && outdated && ended?.why === "outdated" ? null : standing(service);
  const cancelButton = (
    <button type="button" className="button" data-size="sm" onClick={cancel}>
      {SERVICE_WORDS.cancel}
    </button>
  );
  const whileWaiting = again ? (
    <span className="cx-link-actions">
      {cancelButton}
      {again}
    </span>
  ) : (
    cancelButton
  );

  const crumb = <BackTo name={ACCESS_WORDS.section} onClick={() => go(null)} />;

  const addRow = (
    <SettingsRow
      icon={<ServiceMark service={service} size={18} />}
      tile
      title={SERVICE_WORDS.offer[service]}
      // What the service will ask for stays beside the button that opens it.
      line={
        <>
          {noBotsLine(links, bots, service, state) ?? SERVICE_WORDS.permission[service]}
          {(stands ?? (unlinked === service || null)) && (
            <span className="cx-second">{stands ?? SERVICE_WORDS.unlinked}</span>
          )}
        </>
      }
      testId={`add-${service}`}
    >
      {waiting ? (
        whileWaiting
      ) : (
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="sm"
          data-add={service}
          disabled={busy || linkable.length === 0}
          onClick={() => start(service)}
        >
          {SERVICE_WORDS.add(service)}
        </button>
      )}
    </SettingsRow>
  );

  const transit = (
    <span className="cx-lock-line">
      <LockIcon />
      {SERVICE_WORDS.transit}
    </span>
  );

  const reachRow = unreachable && (
    <>
      <SettingsRow
        icon={<WarnIcon />}
        title={firstUpdate ? SERVICE_WORDS.needs.outdated : SERVICE_WORDS.unreachable(service)}
        line={
          firstUpdate
            ? SERVICE_WORDS.outdatedFirst(service, machineName(state.connection))
            : outdated
              ? SERVICE_WORDS.outdatedLine(service, machineName(state.connection))
              : SERVICE_WORDS.unreachableLine(machineName(state.connection))
        }
        testId="service-unreachable"
      >
        {outdated ? (
          updateElsewhere(engine, state) && (
            <button
              ref={focusTitleOnRemoval}
              type="button"
              className="button"
              data-size="sm"
              onClick={openUpdates}
            >
              {SERVICE_WORDS.openUpdates}
            </button>
          )
        ) : (
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={busy}
            onClick={() =>
              void run(() => bridge.invoke({ type: "retryServiceLinks", stamp }), null)
            }
          >
            {SERVICE_WORDS.tryAgain}
          </button>
        )}
      </SettingsRow>
      {outdated && <EngineUpdate engine={engine} offered />}
    </>
  );

  if (!group)
    return {
      rows,
      places,
      refused: () => null,
      card: null,
      apps,
      page: {
        title: SERVICE_NAMES[service],
        mark: <ServiceMark service={service} size={20} tile />,
        back: crumb,
        body: (
          <SettingsPage>
            <SettingsGroup foot={transit}>
              <SettingsCard testId={`service-${service}`}>{addRow}</SettingsCard>
              {firstUpdate && <SettingsCard>{reachRow}</SettingsCard>}
              {answerLine}
            </SettingsGroup>
            {dialog}
          </SettingsPage>
        ),
        foot: null,
      },
    };

  const { workspace } = group.links[0]!;
  const live = group.links.filter((each) => each.trouble === null);
  const yours = live.filter((each) => each.by === null);
  // What someone can do there goes by their own links, and by anyone's only where they have none.
  const said = yours.length > 0 ? yours : live;
  // Said only where the service guarantees it, for every link that answers.
  const onlyDirect =
    said.length > 0 && said.every((each) => each.direct && each.audience === "private");
  const files = filesWords(service, yours);
  // The one bot of theirs that answers there: with several, each has its own.
  const [teaches, ...more] = new Set(yours.map((each) => each.botId));
  const openKnowledge =
    more.length === 0 && openBot !== null && teaches !== undefined
      ? () => {
          openBot(teaches);
          requestBotSettings(teaches, "knowledge");
        }
      : null;
  const chat = live.find(ownChat);
  const linkMore = chat && (
    <button
      type="button"
      className="button"
      data-size="sm"
      data-link-channel=""
      disabled={busy || waiting || linkable.length === 0}
      onClick={() => linkChannel(chat.id)}
    >
      {asking ? SERVICE_WORDS.linkChannelAsking(service) : SERVICE_WORDS.linkChannel}
    </button>
  );
  // Without it there is no way to link a channel either. One that is listed has its own way back.
  const direct = group.links.some((each) => each.direct && each.by === null);
  const linkDirect = !direct && yours.length > 0 && service === "slack" && (
    <button
      type="button"
      className="button"
      data-size="sm"
      data-link-direct=""
      disabled={busy || waiting || linkable.length === 0}
      onClick={() => start(service)}
    >
      {SERVICE_WORDS.linkDirect}
    </button>
  );
  const asked = (id: string) => group.links.find((each) => each.id === id);

  const set = (which: "use" | "read", linkId: string, on: boolean) =>
    which === "use"
      ? bridge.invoke({ type: "setServiceLinkUse", linkId, on, reviewed, stamp })
      : bridge.invoke({ type: "setServiceLinkRead", linkId, on, reviewed, stamp });
  // Either switch. Turning it on asks first; turning it off asks nothing.
  const flip = (which: "use" | "read", link: ServiceLink, on: boolean) => {
    const { id: linkId, botId, placeId } = link;
    const bot = botName(botId);
    if (busy) return;
    if (on) {
      // Only their own links have a switch, and each of those names its place.
      if (placeId !== undefined) setOver({ turnOn: which, link: linkId, botId, placeId });
      return;
    }
    void run(
      () => set(which, linkId, on),
      which === "use"
        ? SERVICE_WORDS.ownToolsOff(bot, service)
        : SERVICE_WORDS.readOff(bot, placeName(link)),
    ).then(() => landOnTitle(switchAt(which, linkId)));
  };

  // Read channel, on a public Slack channel alone: a switch, or waiting for Slack's permission.
  const readRow = (link: ServiceLink) => {
    if (link.read === null || !offers(link, "read")) return null;
    const place = placeName(link);
    const { read, readEnded } = link;
    // A reason this app doesn't know, as a newer engine may send, is left out.
    const ended =
      read === "off" && readEnded !== undefined && Object.hasOwn(SERVICE_WORDS.readEnded, readEnded)
        ? SERVICE_WORDS.readEnded[readEnded]
        : null;
    if (read === "asking")
      return (
        <SettingsRow
          icon={<EyeIcon />}
          title={SERVICE_WORDS.readName}
          line={SERVICE_WORDS.readAsking}
          testId={`read-${link.id}`}
        >
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={busy}
            onClick={() => flip("read", link, false)}
          >
            {SERVICE_WORDS.cancel}
          </button>
        </SettingsRow>
      );
    const means = `${meansId}-read-${link.id}`;
    const bot = botName(link.botId);
    return (
      <div className="cx-use">
        <SettingsSwitchRow
          info={<InfoTip id={means} about={SERVICE_WORDS.readName} describes={false} />}
          icon={<EyeIcon />}
          title={SERVICE_WORDS.readName}
          line={
            <>
              {SERVICE_WORDS.readLine(place)}
              {ended && <span className="cx-second">{ended}</span>}
            </>
          }
          on={read === "on"}
          busy={busy}
          testId={`read-${link.id}`}
          onToggle={() => flip("read", link, read !== "on")}
        />
        <InfoCard id={means} block>
          <Means
            lines={[...SERVICE_WORDS.readMeans(bot, place), SERVICE_WORDS.readMore(bot, place)]}
          />
        </InfoCard>
      </div>
    );
  };

  const linkRow = (link: ServiceLink) => {
    const bot = botName(link.botId);
    const face = bots.find((each) => each.id === link.botId);
    const trouble = stoppedBy(link, group.links);
    const line =
      trouble !== null
        ? troubleLine({ ...link, trouble }, bot)
        : goesLine(links, link, { ...face, name: bot }, state);
    const own = link.by === null && trouble !== "cleanup";
    const mine = own && trouble === null;
    const repair =
      own &&
      (trouble === "app-removed" ||
        trouble === "sign-in-ended" ||
        trouble === "permission-missing" ||
        // With the person's own conversation there, "Link a channel" stands over the list.
        (trouble === "ended" && !chat))
        ? trouble
        : null;
    // Over already: it is only listed still, so taking it off asks nothing.
    const past = trouble === "moved" || trouble === "ended" || trouble === "unrevoked";
    const away = past ? SERVICE_WORDS.takeOff : SERVICE_WORDS.unlink;
    const title = placeTitleBeside(link, group.links);
    const row = (
      <SettingsRow
        icon={face ? <Avatar bot={face} className="cx-link-face" /> : undefined}
        title={title}
        info={<OpenPlace at={link} name={title} />}
        line={
          <>
            {line}
            {repair && <span className="cx-second">{SERVICE_WORDS.permission[service]}</span>}
          </>
        }
        testId={`link-${link.id}`}
      >
        {own && (
          <span className="cx-link-actions">
            {mine && (
              <button
                type="button"
                className="button"
                data-size="sm"
                data-move={link.id}
                aria-label={`${SERVICE_WORDS.changeBot}, ${title}`}
                disabled={busy}
                onClick={() => setOver({ pick: link.id })}
              >
                {SERVICE_WORDS.changeBot}
              </button>
            )}
            {repair && (
              <button
                type="button"
                className="button"
                data-size="sm"
                data-repair={link.id}
                aria-label={`${SERVICE_WORDS.repair[repair](service)}, ${title}`}
                disabled={busy || waiting || linkable.length === 0}
                onClick={() => start(service)}
              >
                {SERVICE_WORDS.repair[repair](service)}
              </button>
            )}
            <button
              type="button"
              className="button"
              data-size="sm"
              data-unlink={link.id}
              aria-label={`${away}, ${title}`}
              disabled={busy}
              onClick={() => (past ? end(link, true) : setOver({ unlink: link.id }))}
            >
              {away}
            </button>
          </span>
        )}
      </SettingsRow>
    );
    if (mine && service === "slack" && !link.direct)
      return (
        <Fragment key={link.id}>
          {row}
          {readRow(link)}
          {choosesChannel(link) && (
            <SettingsOpenRow
              icon={<HashIcon />}
              title={SERVICE_WORDS.chooseName}
              line={SERVICE_WORDS.chooseLine}
              value={link.place}
              testId={`channel-${link.id}`}
              onOpen={() => setOver({ channel: link.id })}
            />
          )}
        </Fragment>
      );
    // What the bot may use there, under the bot that answers: only the person's own to turn on,
    // and only in their own conversation.
    if (!mine || !link.direct || link.use === null || !offers(link, "use"))
      return <Fragment key={link.id}>{row}</Fragment>;
    const codex = link.use === "codex";
    const on = link.use === "on";
    const means = `${meansId}-${link.id}`;
    return (
      <Fragment key={link.id}>
        {row}
        <div className="cx-use">
          <SettingsSwitchRow
            icon={<BlocksIcon />}
            title={SERVICE_WORDS.ownTools(bot)}
            info={
              codex ? undefined : (
                <InfoTip id={means} about={SERVICE_WORDS.ownTools(bot)} describes={false} />
              )
            }
            line={
              codex
                ? SERVICE_WORDS.useCodex
                : link.needsUpdate
                  ? SERVICE_WORDS.useUpdate
                  : SERVICE_WORDS.useLine
            }
            on={on}
            // One that is on can always be turned off.
            disabled={codex || (link.needsUpdate === true && !on)}
            busy={busy}
            testId={`use-${link.id}`}
            onToggle={() => flip("use", link, !on)}
          />
          {!codex && (
            <InfoCard id={means} block>
              <Means lines={SERVICE_WORDS.toolsMeans(bot, service)} />
            </InfoCard>
          )}
        </div>
      </Fragment>
    );
  };

  const picking =
    over !== null && typeof over === "object" && "pick" in over ? asked(over.pick) : undefined;
  const moving =
    over !== null && typeof over === "object" && "move" in over ? asked(over.move) : undefined;
  const unlinking =
    over !== null && typeof over === "object" && "unlink" in over ? asked(over.unlink) : undefined;

  const choosing =
    over !== null && typeof over === "object" && "channel" in over
      ? asked(over.channel)
      : undefined;
  const placing =
    over !== null && typeof over === "object" && "place" in over ? asked(over.place) : undefined;
  // The question asked closes with its answer; one opened since stays.
  const answered = () => setOver((now) => (now === over ? null : now));
  const turnItOn = (which: "use" | "read", { id: linkId, botId }: ServiceLink) =>
    void run(
      () => set(which, linkId, true),
      // Read channel's is said once Slack has answered, by the switch itself.
      which === "use" ? SERVICE_WORDS.ownToolsOn(botName(botId), service) : null,
    ).then(answered);
  const place = () => {
    if (!placing || over === null || typeof over !== "object" || !("place" in over)) return;
    const { id: linkId, botId } = placing;
    const { placeId, place: to } = over.to;
    void run(
      () => bridge.invoke({ type: "changeServiceLinkPlace", linkId, placeId, reviewed, stamp }),
      SERVICE_WORDS.placeMoved(botName(botId), to),
    ).then(answered);
  };

  const move = () => {
    if (!moving || over === null || typeof over !== "object" || !("move" in over)) return;
    const { id: linkId, botId: fromId } = moving;
    const to = over.to;
    void run(
      () => bridge.invoke({ type: "changeServiceLinkBot", linkId, botId: to, reviewed, stamp }),
      movedWords(moving, group.links, botName(fromId), botName(to)),
    ).then(answered);
  };
  /** Unlinks it, or takes one that is over already (`past`) off the list. */
  const end = (link: ServiceLink, past = false) => {
    const { id: linkId } = link;
    const last = group.links.length === 1;
    const elsewhere = groups.some((each) => each.service === service && each !== group);
    void run(
      () => bridge.invoke({ type: "unlinkService", linkId, reviewed, stamp }),
      past
        ? SERVICE_WORDS.takenOff
        : SERVICE_WORDS.unlinkDone(botName(link.botId), placeWordsBeside(link, group.links, true)),
    ).then((done) => {
      answered();
      // The button pressed went with its row.
      if (past) landOnTitle();
      // How a linking ended before this is no news any more.
      if (done && step === null) setSawOn(null);
      if (!done || !last) return;
      if (!elsewhere && !past) setUnlinked(service);
      // Only from the page it was asked on: to the offer to link again, or, with another
      // workspace linked, to the list.
      if (pageNow.current === page) go(elsewhere ? null : { service, workspaceId: null });
    });
  };

  return {
    rows,
    places,
    refused: () => null,
    card: null,
    apps,
    page: {
      title: SERVICE_NAMES[service],
      mark: <ServiceMark service={service} size={20} tile />,
      back: crumb,
      actions: (
        <button
          ref={moreButton}
          type="button"
          className="icon-button cx-more-button"
          aria-label={SERVICE_WORDS.more(service)}
          aria-haspopup="dialog"
          onClick={() => setOver("more")}
        >
          <MoreIcon />
        </button>
      ),
      body: (
        <SettingsPage>
          {(service === "slack" || unreachable || stands) && (
            <SettingsGroup>
              <SettingsCard testId="service-workspace">
                {service === "slack" && (
                  <SettingsRow
                    icon={<ServiceMark service={service} size={18} />}
                    tile
                    title={workspace ?? SERVICE_WORDS.unnamedWorkspace}
                    // With no name the title says what it is.
                    line={workspace === null ? undefined : SERVICE_WORDS.workspace}
                  />
                )}
                {reachRow}
                {stands && (
                  <SettingsRow
                    icon={<LinkIcon />}
                    title={SERVICE_WORDS.linkingName}
                    line={stands}
                    testId="service-linking"
                  >
                    {waiting ? whileWaiting : null}
                  </SettingsRow>
                )}
              </SettingsCard>
            </SettingsGroup>
          )}
          <SettingsGroup heading={SERVICE_WORDS.links} action={linkMore ?? linkDirect}>
            <SettingsCard testId="service-links">{group.links.map(linkRow)}</SettingsCard>
            {answerLine}
          </SettingsGroup>
          {live.length > 0 ? (
            <SettingsGroup heading={SERVICE_WORDS.canDo} foot={transit}>
              <SettingsCard testId="service-can-do">
                <SettingsRow
                  icon={<FileIcon />}
                  title={SERVICE_WORDS.answerName}
                  line={SERVICE_WORDS.answerLine}
                >
                  {openKnowledge && (
                    <button type="button" className="button" data-size="sm" onClick={openKnowledge}>
                      {SERVICE_WORDS.openKnowledge}
                    </button>
                  )}
                </SettingsRow>
                <SettingsRow
                  icon={<ReplyIcon />}
                  title={SERVICE_WORDS.askName}
                  line={
                    service === "slack" && !chat
                      ? SERVICE_WORDS.askLinked
                      : SERVICE_WORDS.askLine[service]
                  }
                />
                <SettingsRow icon={<DownloadIcon />} title={files.name} line={files.line} />
                {service === "slack" && (
                  <SettingsRow
                    icon={<PersonIcon />}
                    title={SERVICE_WORDS.faceName}
                    line={SERVICE_WORDS.faceLine}
                  />
                )}
                {said.some((each) => !each.direct) && (
                  <SettingsRow
                    icon={<EyeIcon />}
                    title={SERVICE_WORDS.channelName[service]}
                    line={SERVICE_WORDS.channelLine[service]}
                  />
                )}
                {service === "discord" &&
                  links.addToServer &&
                  yours.some((each) => !each.direct) && (
                    <SettingsRow
                      icon={<ChatIcon />}
                      title={SERVICE_WORDS.serverName}
                      line={SERVICE_WORDS.serverLine}
                    >
                      <AddToServer address={links.addToServer} size="sm" />
                    </SettingsRow>
                  )}
                {onlyDirect && (
                  <SettingsRow icon={<EyeIcon />} title={SERVICE_WORDS.whoSees}>
                    {SERVICE_WORDS.onlyYou}
                  </SettingsRow>
                )}
              </SettingsCard>
            </SettingsGroup>
          ) : (
            // Known before anything there is linked again.
            <p className="sp-group-foot">{transit}</p>
          )}
          {dialog}
          {over === "more" && (
            <MoreSheet
              service={service}
              busy={busy}
              disabled={linkable.length === 0 || waiting}
              onAdd={() => start(service)}
              onChannel={
                service === "discord" && chat
                  ? () => {
                      setOver(null);
                      linkChannel(chat.id);
                    }
                  : undefined
              }
              onClose={() => setOver(null)}
            />
          )}
          {picking && (
            <PickBot
              link={picking}
              where={placeWordsBeside(picking, group.links)}
              bots={bots}
              state={links}
              onPick={(to) =>
                to === picking.botId ? setOver(null) : setOver({ move: picking.id, to })
              }
              onClose={() => setOver(null)}
            />
          )}
          {moving && over !== null && typeof over === "object" && "move" in over && (
            <MoveConfirm
              link={moving}
              title={SERVICE_WORDS.moveTitle(
                placeWordsBeside(moving, group.links),
                botName(moving.botId),
                botName(over.to),
              )}
              line={SERVICE_WORDS.moveLine(botName(moving.botId))}
              busy={busy}
              fallbackFocus={moreButton}
              onMove={move}
              onCancel={() => setOver(null)}
            />
          )}
          {choosing && (
            <ChooseChannel
              link={choosing}
              bot={botName(choosing.botId)}
              fallbackFocus={moreButton}
              onPick={(to) => setOver({ place: choosing.id, to })}
              onLink={chat && linkable.length > 0 && !waiting ? () => linkChannel(chat.id) : null}
              onClose={() => setOver(null)}
            />
          )}
          {placing && over !== null && typeof over === "object" && "place" in over && (
            <MoveConfirm
              link={placing}
              title={SERVICE_WORDS.placeTitle(
                botName(placing.botId),
                placeName(placing),
                over.to.place,
              )}
              line={SERVICE_WORDS.placeLine(placeName(placing))}
              busy={busy}
              fallbackFocus={moreButton}
              onMove={place}
              onCancel={() => setOver(null)}
            />
          )}
          {turnOn && turning && (
            <TurnOnConfirm
              link={turning}
              title={
                turnOn.turnOn === "use"
                  ? SERVICE_WORDS.askUse(botName(turning.botId), service)
                  : SERVICE_WORDS.askRead(botName(turning.botId), placeName(turning))
              }
              lines={
                turnOn.turnOn === "use"
                  ? askUseMeans(botName(turning.botId), service)
                  : SERVICE_WORDS.readMeans(botName(turning.botId), placeName(turning))
              }
              busy={busy}
              onTurnOn={() => turnItOn(turnOn.turnOn, turning)}
              onCancel={() => setOver(null)}
            />
          )}
          {unlinking && (
            <Confirm
              title={SERVICE_WORDS.unlinkTitle(
                botName(unlinking.botId),
                placeWordsBeside(unlinking, group.links, true),
              )}
              text={
                <>
                  {SERVICE_WORDS.unlinkLine} <OpenPlace at={unlinking} />
                </>
              }
              action={SERVICE_WORDS.unlink}
              busy={busy}
              fallbackFocus={moreButton}
              onAction={() => end(unlinking)}
              onCancel={() => setOver(null)}
            />
          )}
        </SettingsPage>
      ),
      foot: null,
    },
  };
}

/** The keyboard on the page's title, or on what comes first, when what held it has gone. */
function landOnTitle(first?: string) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (document.activeElement === null || document.activeElement === document.body)
        (
          (first ? document.querySelector<HTMLElement>(first) : null) ??
          document.querySelector<HTMLElement>("#b-section-title")
        )?.focus();
    }),
  );
}

/** A row's key on the list, which focus comes back to: a workspace's, or a service's alone. */
function rowKey(page: { service: ChatServiceName; workspaceId: string | null }) {
  return page.workspaceId === null ? page.service : `${page.service}:${page.workspaceId}`;
}

/** The links in which a bot still answers. */
const answeredBy = (links: readonly ServiceLink[], botId: string) =>
  links.filter((each) => each.botId === botId && each.trouble === null);

/** Whether links that could answer can't be reached. Once all have ended, the engine leaves too. */
const outOfReach = ({ reachable }: ServiceLinksState, links: readonly ServiceLink[]) =>
  !reachable && links.some(({ trouble }) => trouble === null);

/**
 * What a workspace's links need, for its row on the list: the first of its own that doesn't answer,
 * else one whose bot can't until something is changed (`goesLine`).
 */
export function groupNeeds(
  state: ServiceLinksState,
  links: readonly ServiceLink[],
  bots: readonly Pick<Bot, "id" | "worksOn">[] = [],
) {
  if (outOfReach(state, links)) return state.outdated ? "outdated" : "unreachable";
  for (const link of links) {
    const trouble = stoppedBy(link, links);
    if (link.by === null && trouble !== null && trouble !== "cleanup") return trouble;
  }
  const cannot = ({ botId, by, trouble }: ServiceLink) => {
    if (by !== null || trouble !== null) return false;
    const why = whyNot(state, bots.find((each) => each.id === botId) ?? { id: botId });
    return why?.agent !== undefined || why?.computer !== undefined;
  };
  return links.some(cannot) ? "bot" : null;
}
