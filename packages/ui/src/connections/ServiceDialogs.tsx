// The cards over a Slack or Discord page: each step of linking as the engine says it stands,
// choosing which bot answers, the question before a move or before a switch goes on, and "…". Each
// takes the keyboard when it opens and gives it back when it closes; Escape is Cancel.

import type {
  Bot,
  ChatServiceName,
  ServiceLink,
  ServiceLinkChannel,
  ServiceLinking,
  ServiceLinkPlace,
  ServiceLinksState,
} from "@clawtrate/core";
import {
  useEffect,
  useId,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { CheckIcon, CloseIcon } from "../icons.tsx";
import { ServiceMark } from "./service-marks.tsx";
import {
  noBotsLine,
  placeName,
  placeWords,
  SERVICE_NAMES,
  SERVICE_WORDS,
  workspaceTitle,
} from "./service-words.ts";

/**
 * A card over the page: the service's mark, a title, one grey line or a few (`lines`), what it
 * holds, what an action on it was refused with, and its buttons.
 */
function Card({
  service,
  title,
  line,
  lines,
  children,
  answer,
  actions,
  onClose,
  testId,
  fallbackFocus,
}: {
  service: ChatServiceName;
  title: string;
  line?: string | undefined;
  lines?: readonly string[];
  answer?: string | null;
  children?: ReactNode;
  actions: ReactNode;
  onClose: () => void;
  testId: string;
  fallbackFocus?: RefObject<HTMLElement | null> | undefined;
}) {
  const id = useId();
  return (
    <Dialog
      kind="confirm"
      labelledBy={`${id}-title`}
      describedBy={line || lines ? `${id}-line` : undefined}
      onClose={onClose}
      testId={testId}
      fallbackFocus={fallbackFocus}
    >
      <div className="b-confirm cx-link-card">
        <header className="cx-link-head">
          <ServiceMark service={service} size={22} />
          <h2 id={`${id}-title`} tabIndex={-1}>
            {title}
          </h2>
        </header>
        {line && <p id={`${id}-line`}>{line}</p>}
        {lines && <Means id={`${id}-line`} lines={lines} />}
        {children}
        {answer && <p role="alert">{answer}</p>}
        <div className="b-actions">{actions}</div>
      </div>
    </Dialog>
  );
}

/** What a switch means, a sentence to a line. */
export function Means({ id, lines }: { id?: string; lines: readonly string[] }) {
  return (
    <ul className="cx-means" id={id}>
      {lines.map((each) => (
        <li key={each}>{each}</li>
      ))}
    </ul>
  );
}

/** Facts in a card: a name and its value on each line. */
function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="cx-facts">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Why a bot can't be chosen, under its name; undefined when it can. */
function cannotWords(state: ServiceLinksState, botId: string): string | undefined {
  const why = state.cannotLink.find((each) => each.botId === botId)?.why;
  return why && SERVICE_WORDS.cannot[why];
}

/**
 * The bots to choose from, one chosen: the arrow keys move between those that can be chosen, Enter
 * or Space chooses, and one that can't be stays in the list with why under its name.
 */
function BotChoices({
  label,
  bots,
  state,
  chosen,
  note,
  onChoose,
}: {
  label: string;
  bots: readonly Bot[];
  state: ServiceLinksState;
  chosen: string | null;
  note?: (bot: Bot) => string | undefined;
  onChoose: (botId: string) => void;
}) {
  const choosable = bots.filter((bot) => !cannotWords(state, bot.id));
  // Where the arrow keys went; Tab comes to it, else to the one chosen, else to the first.
  const [reached, setReached] = useState<string | null>(null);
  const stop = (
    choosable.find((bot) => bot.id === reached) ??
    choosable.find((bot) => bot.id === chosen) ??
    choosable[0]
  )?.id;
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step || choosable.length === 0) return;
    event.preventDefault();
    const at = choosable.findIndex((bot) => bot.id === stop);
    const next = choosable[(at + step + choosable.length) % choosable.length]!;
    setReached(next.id);
    event.currentTarget.querySelector<HTMLElement>(`[data-pick="${CSS.escape(next.id)}"]`)?.focus();
  };
  return (
    <div className="cx-choices" role="radiogroup" aria-label={label} onKeyDown={keys}>
      {bots.map((bot) => {
        const cannot = cannotWords(state, bot.id);
        const on = bot.id === chosen;
        return (
          <button
            key={bot.id}
            type="button"
            role="radio"
            aria-checked={on}
            aria-disabled={cannot ? true : undefined}
            tabIndex={bot.id === stop ? 0 : -1}
            data-pick={bot.id}
            className="cx-choice"
            onClick={() => !cannot && onChoose(bot.id)}
          >
            <span className="cx-radio" aria-hidden="true" />
            <Avatar bot={bot} className="cx-avatar" />
            <span className="cx-choice-words">
              <span>{bot.name}</span>
              {(cannot ?? note?.(bot)) && <small>{cannot ?? note?.(bot)}</small>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** The chosen bot, with Change; or, once Change is pressed, every bot to choose from. */
function ChosenBot({
  service,
  bots,
  state,
  chosen,
  onChoose,
}: {
  service: ChatServiceName;
  bots: readonly Bot[];
  state: ServiceLinksState;
  chosen: Bot | undefined;
  onChoose: (botId: string) => void;
}) {
  const [open, setOpen] = useState(chosen === undefined);
  if (open || !chosen)
    return (
      <BotChoices
        label={SERVICE_WORDS.pickLabel(service)}
        bots={bots}
        state={state}
        chosen={chosen?.id ?? null}
        onChoose={(botId) => {
          onChoose(botId);
          setOpen(false);
        }}
      />
    );
  return (
    <div className="cx-chosen">
      <Avatar bot={chosen} className="cx-avatar" />
      <span className="cx-chosen-name">{chosen.name}</span>
      <button type="button" className="button" data-size="sm" onClick={() => setOpen(true)}>
        {SERVICE_WORDS.change}
      </button>
    </div>
  );
}

const timeOf = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/**
 * Linking, at the step the engine says it is at. In the browser there is nothing over the page:
 * the row says it waits. Discord asks for `/clawtrate link` in the chosen place; then the place is
 * confirmed, with the bot that will answer there.
 */
export function LinkingDialog({
  linking,
  state,
  bots,
  chosen,
  busy,
  answer,
  onChoose,
  onCancel,
  onConfirm,
  onClose,
}: {
  linking: ServiceLinking;
  state: ServiceLinksState;
  bots: readonly Bot[];
  chosen: Bot | undefined;
  busy: boolean;
  /** What the last press on this card was refused with. */
  answer: string | null;
  onChoose: (botId: string) => void;
  /** Closes the card here at once, whatever the engine answers. */
  onCancel: () => void;
  onConfirm: (botId: string, replaces: string | null) => void;
  /** The person is done with a card that says how linking ended. */
  onClose: () => void;
}) {
  const { service } = linking;
  if (linking.step === "browser") return null;

  if (linking.step === "ended")
    return linking.why === "admin" ? (
      <Card
        service={service}
        title={SERVICE_WORDS.adminTitle}
        line={SERVICE_WORDS.adminLine}
        onClose={onClose}
        testId="link-admin"
        actions={
          <button type="button" className="button" data-variant="primary" onClick={onClose}>
            {SERVICE_WORDS.done}
          </button>
        }
      />
    ) : null;

  if (linking.step === "linked") {
    const link = state.links.find((each) => each.id === linking.linkId);
    if (!link || service !== "slack") return null;
    const bot = botNamed(bots, link.botId);
    return (
      <Card
        service={service}
        title={SERVICE_WORDS.linkedTitle(bot)}
        line={
          link.direct
            ? SERVICE_WORDS.linkedSlack(bot)
            : SERVICE_WORDS.linkedChannel(bot, link.place ?? "that channel")
        }
        onClose={onClose}
        testId="link-done"
        actions={
          <button type="button" className="button" data-variant="primary" onClick={onClose}>
            {SERVICE_WORDS.done}
          </button>
        }
      />
    );
  }

  const name = chosen?.name ?? SERVICE_WORDS.aBot;
  const cancel = (
    <button type="button" className="button" data-variant="quiet" onClick={onCancel}>
      {SERVICE_WORDS.cancel}
    </button>
  );

  if (linking.step === "command")
    return (
      <Card
        service={service}
        title={SERVICE_WORDS.commandTitle}
        line={chosen ? SERVICE_WORDS.commandLine(name) : (noBotsLine(state, bots) ?? undefined)}
        answer={answer}
        onClose={onCancel}
        testId="link-command"
        actions={cancel}
      >
        <ChosenBot
          service={service}
          bots={bots}
          state={state}
          chosen={chosen}
          onChoose={onChoose}
        />
        {linking.person !== null && <Facts rows={[[SERVICE_WORDS.signedInAs, linking.person]]} />}
        <p className="cx-wait" role="status">
          {SERVICE_WORDS.waitingCommand}
        </p>
      </Card>
    );

  // Confirm, and while the engine makes the link.
  const confirm = linking.step === "confirm" ? linking : null;
  const making = linking.step === "linking";
  // A place has one bot for each person: linking it again takes over from the one there.
  const replaces = confirm ? ownLinkAt(state, confirm) : undefined;
  const from = replaces && botNamed(bots, replaces.botId);
  // One that ended stands there no more: only its bot is offered again. One that lacks a permission
  // still stands, so another bot takes over from it.
  const stands = replaces?.trouble === null || replaces?.trouble === "permission-missing";
  const moving = stands && replaces!.botId !== chosen?.id;
  const time = confirm?.chosenAt != null ? timeOf(confirm.chosenAt) : null;
  const title =
    moving && confirm
      ? SERVICE_WORDS.moveTitle(placeWords(confirm), from!, name)
      : confirm
        ? linkTitle(confirm, name, time)
        : service === "slack"
          ? SERVICE_WORDS.linkSlack(name, null)
          : SERVICE_WORDS.linkHere(name);
  const facts: [string, ReactNode][] = [];
  const slackDirect = service === "slack" && confirm?.direct === true;
  // Linking names the workspace in the title; moving does not.
  if (confirm && slackDirect && moving)
    facts.push([SERVICE_WORDS.workspace.slack, workspaceTitle(confirm)]);
  if (confirm && !slackDirect) {
    if (confirm.workspace !== null || !confirm.direct)
      facts.push([SERVICE_WORDS.workspace[service], workspaceTitle(confirm)]);
    facts.push([
      SERVICE_WORDS.place,
      service === "slack" && confirm.place === null ? (
        <a href={slackAddress(confirm)} target="_blank" rel="noreferrer noopener">
          {SERVICE_WORDS.openInSlack}
        </a>
      ) : (
        placeName(confirm)
      ),
    ]);
    if (time !== null)
      facts.push([service === "slack" ? SERVICE_WORDS.mentionedAt : SERVICE_WORDS.usedAt, time]);
  }
  if (confirm)
    facts.push([
      SERVICE_WORDS.whoSees,
      // Only what the service guarantees: any other answer waits to be posted.
      !confirm.direct || confirm.audience !== "private"
        ? SERVICE_WORDS.onlyPosted
        : service === "slack"
          ? SERVICE_WORDS.onlyYouSlack
          : SERVICE_WORDS.onlyYou,
    ]);
  const action = moving ? SERVICE_WORDS.move : SERVICE_WORDS.link;
  return (
    <Card
      service={service}
      title={title}
      line={
        moving
          ? SERVICE_WORDS.moveLine(from!)
          : confirm && !chosen
            ? (noBotsLine(state, bots) ?? undefined)
            : undefined
      }
      answer={answer}
      onClose={onCancel}
      testId="link-confirm"
      actions={
        <>
          {cancel}
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-link=""
            disabled={busy || making || !chosen || !confirm}
            onClick={() => chosen && onConfirm(chosen.id, stands ? replaces!.id : null)}
          >
            {making ? SERVICE_WORDS.linking : action}
          </button>
        </>
      }
    >
      {confirm && (
        <ChosenBot
          service={service}
          bots={bots}
          state={state}
          chosen={chosen}
          onChoose={onChoose}
        />
      )}
      {facts.length > 0 && <Facts rows={facts} />}
      {confirm?.laterIgnored && <p className="cx-can-use">{SERVICE_WORDS.laterIgnored}</p>}
      {chosen && <p className="cx-can-use">{SERVICE_WORDS.canUse(name, service)}</p>}
    </Card>
  );
}

/** A channel's address in Slack, by its ids alone, as Slack documents it. */
const slackAddress = ({ workspaceId, placeId }: ServiceLinkPlace) =>
  `https://slack.com/app_redirect?${new URLSearchParams({ team: workspaceId, channel: placeId })}`;

/** The person's own link in a place, whatever became of it, unless it is already unlinked. */
export const ownLinkAt = (state: ServiceLinksState, at: ServiceLinkPlace) =>
  state.links.find(
    (each) =>
      each.service === at.service &&
      each.workspaceId === at.workspaceId &&
      each.placeId === at.placeId &&
      each.by === null &&
      each.trouble !== "cleanup" &&
      each.trouble !== "unrevoked",
  );

const botNamed = (bots: readonly Bot[], id: string) =>
  bots.find((each) => each.id === id)?.name ?? SERVICE_WORDS.removedBot;

/** The question before a new link: the place by its name, or by when it was chosen. */
function linkTitle(at: ServiceLinkPlace, bot: string, time: string | null): string {
  if (at.service === "discord") return SERVICE_WORDS.linkHere(bot);
  if (at.direct) return SERVICE_WORDS.linkSlack(bot, at.workspace);
  if (at.place !== null) return SERVICE_WORDS.linkChannelTitle(bot, at.place);
  return time !== null ? SERVICE_WORDS.linkMentioned(bot, time) : SERVICE_WORDS.linkUnnamed(bot);
}

/** Change bot: which bot answers there now. Choosing another asks before it moves. */
export function PickBot({
  link,
  bots,
  state,
  onPick,
  onClose,
}: {
  link: ServiceLink;
  bots: readonly Bot[];
  state: ServiceLinksState;
  onPick: (botId: string) => void;
  onClose: () => void;
}) {
  const now = botNamed(bots, link.botId);
  return (
    <Card
      service={link.service}
      title={SERVICE_WORDS.pickTitle(placeWords(link))}
      line={SERVICE_WORDS.pickLine(now)}
      onClose={onClose}
      testId="link-pick"
      actions={
        <button type="button" className="button" data-variant="quiet" onClick={onClose}>
          {SERVICE_WORDS.cancel}
        </button>
      }
    >
      <BotChoices
        label={SERVICE_WORDS.pickLabel(link.service)}
        bots={bots}
        state={state}
        chosen={link.botId}
        note={(bot) => (bot.id === link.botId ? SERVICE_WORDS.answersNow : undefined)}
        onChoose={onPick}
      />
    </Card>
  );
}

/** The question before a link moves, to another bot or another channel: both named, and what stops. */
export function MoveConfirm({
  service,
  title,
  line,
  busy,
  fallbackFocus,
  onMove,
  onCancel,
}: {
  service: ChatServiceName;
  title: string;
  line: string;
  busy: boolean;
  fallbackFocus: RefObject<HTMLElement | null>;
  onMove: () => void;
  onCancel: () => void;
}) {
  return (
    <Card
      service={service}
      title={title}
      line={line}
      onClose={busy ? () => {} : onCancel}
      testId="link-move"
      fallbackFocus={fallbackFocus}
      actions={
        <>
          <button
            type="button"
            className="button"
            data-variant="quiet"
            disabled={busy}
            onClick={onCancel}
          >
            {SERVICE_WORDS.cancel}
          </button>
          <button
            type="button"
            className="button"
            data-variant="primary"
            disabled={busy}
            onClick={onMove}
          >
            {busy ? SERVICE_WORDS.moving : SERVICE_WORDS.move}
          </button>
        </>
      }
    />
  );
}

/** The question before a switch goes on, with everything that turning it on means. */
export function TurnOnConfirm({
  service,
  title,
  lines,
  busy,
  onTurnOn,
  onCancel,
}: {
  service: ChatServiceName;
  title: string;
  lines: readonly string[];
  busy: boolean;
  onTurnOn: () => void;
  onCancel: () => void;
}) {
  return (
    <Card
      service={service}
      title={title}
      lines={lines}
      onClose={busy ? () => {} : onCancel}
      testId="link-turn-on"
      actions={
        <>
          <button
            type="button"
            className="button"
            data-variant="quiet"
            disabled={busy}
            onClick={onCancel}
          >
            {SERVICE_WORDS.cancel}
          </button>
          <button
            type="button"
            className="button"
            data-variant="primary"
            disabled={busy}
            onClick={onTurnOn}
          >
            {SERVICE_WORDS.turnOn}
          </button>
        </>
      }
    />
  );
}

/** "…": link a bot in another workspace or place, with what the service will ask first. */
export function MoreSheet({
  service,
  busy,
  disabled,
  onAdd,
  onClose,
}: {
  service: ChatServiceName;
  busy: boolean;
  disabled: boolean;
  onAdd: () => void;
  onClose: () => void;
}) {
  const id = useId();
  return (
    <Dialog kind="confirm" labelledBy={`${id}-title`} onClose={onClose} testId="service-more">
      <div className="cx-sheet">
        <header className="cx-sheet-head">
          <h2 id={`${id}-title`} tabIndex={-1}>
            {SERVICE_NAMES[service]}
          </h2>
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label={SERVICE_WORDS.cancel}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="sp-card">
          <div className="sp-row">
            <span className="sp-icon" data-tile="" aria-hidden="true">
              <ServiceMark service={service} size={18} />
            </span>
            <span className="sp-words">
              <span className="sp-title">{SERVICE_WORDS.offer[service]}</span>
              <span className="sp-line">{SERVICE_WORDS.permission[service]}</span>
            </span>
            <span className="sp-value">
              <button
                type="button"
                className="button"
                data-size="sm"
                data-add={service}
                disabled={busy || disabled}
                onClick={onAdd}
              >
                {SERVICE_WORDS.add(service)}
              </button>
            </span>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * Choose channel: the public channels Clawtrate was added to, read as this opens and only while
 * Read channel is on. While it is off, how to link another channel.
 */
export function ChooseChannel({
  link,
  bot,
  onPick,
  onClose,
}: {
  link: ServiceLink;
  bot: string;
  onPick: (channel: ServiceLinkChannel) => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const { gatewayId, target, hello } = useClawtrateState().connection;
  const [channels, setChannels] = useState<ServiceLinkChannel[] | "failed" | null>(null);
  const [tries, setTries] = useState(0);
  const { id: linkId } = link;
  const reads = link.read === "on";
  useEffect(() => {
    if (!reads) return;
    let current = true;
    setChannels(null);
    bridge
      .invoke({ type: "readServiceChannels", linkId, stamp: { gatewayId, target, hello } })
      .then(
        (found) => current && setChannels(found),
        () => current && setChannels("failed"),
      );
    return () => {
      current = false;
    };
  }, [bridge, reads, tries, linkId, gatewayId, target, hello]);
  const others = Array.isArray(channels)
    ? channels.filter((each) => each.placeId !== link.placeId)
    : [];
  return (
    <Card
      service={link.service}
      title={SERVICE_WORDS.chooseTitle(bot)}
      line={reads ? undefined : SERVICE_WORDS.chooseMention}
      onClose={onClose}
      testId="link-channel"
      actions={
        <>
          <button type="button" className="button" data-variant="quiet" onClick={onClose}>
            {reads ? SERVICE_WORDS.cancel : SERVICE_WORDS.done}
          </button>
          {channels === "failed" && (
            <button type="button" className="button" onClick={() => setTries(tries + 1)}>
              {SERVICE_WORDS.tryAgain}
            </button>
          )}
        </>
      }
    >
      {reads && others.length === 0 && (
        <p className="cx-wait" role="status">
          {channels === null
            ? SERVICE_WORDS.chooseReading
            : channels === "failed"
              ? SERVICE_WORDS.chooseFailed
              : SERVICE_WORDS.chooseNone}
        </p>
      )}
      {others.length > 0 && (
        <div className="cx-choices">
          <button type="button" className="cx-choice" aria-current="true" onClick={onClose}>
            <span className="cx-choice-words">
              <span>{placeName(link)}</span>
              <small>{SERVICE_WORDS.chosenNow}</small>
            </span>
            <CheckIcon className="cx-check" />
          </button>
          {others.map((each) => (
            <button
              key={each.placeId}
              type="button"
              className="cx-choice"
              onClick={() => onPick(each)}
            >
              <span className="cx-choice-words">{each.place}</span>
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}
