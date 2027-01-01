// The cards over a Slack or Discord page: each step of linking as the engine says it stands,
// choosing which bot answers, the question before a move or before a switch goes on, and "…". Each
// takes the keyboard when it opens and gives it back when it closes; Escape is Cancel.

import {
  chatDirectAddress,
  chatPlaceAddress,
  type Bot,
  type ChatServiceName,
  type ServiceLink,
  type ServiceLinkChannel,
  type ServiceLinking,
  type ServiceLinkPlace,
  type ServiceLinksState,
} from "@clawtrate/core";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { ENGINE_AGENT_NAMES } from "../bots/words.ts";
import { CheckIcon, CloseIcon } from "../icons.tsx";
import { ServiceMark } from "./service-marks.tsx";
import { clockTime } from "../format.ts";
import {
  noBotsLine,
  placeTitle,
  placeWordsBeside,
  SERVICE_NAMES,
  SERVICE_WORDS,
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

/** To Discord's own page, where the app is added to a server. */
export function AddToServer({ address, size }: { address: string; size?: "sm" }) {
  return (
    <a className="button" data-size={size} href={address} target="_blank" rel="noreferrer noopener">
      {SERVICE_WORDS.addServer}
    </a>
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
function Facts({ rows }: { rows: [name: string, value: ReactNode, id?: string][] }) {
  return (
    <dl className="cx-facts">
      {rows.map(([name, value, id]) => (
        <div key={name} id={id}>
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
  // Any other reason, one of a newer engine's too, is only that it can't be now.
  return why && SERVICE_WORDS.cannot(ENGINE_AGENT_NAMES[why]);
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
        const line = cannot ?? note?.(bot) ?? bot.theme;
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
              {line && <small>{line}</small>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * The chosen bot, with Change where there is another; or, once Change is pressed, every bot to
 * choose from.
 */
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
  const box = useRef<HTMLDivElement>(null);
  // The button or bot pressed goes with its press: the keyboard goes on to the next one.
  const show = (choices: boolean, ...next: string[]) => {
    flushSync(() => setOpen(choices));
    const card = box.current?.closest("dialog");
    next
      .map((each) => card?.querySelector<HTMLElement>(each))
      .find((each) => each)
      ?.focus();
  };
  return (
    <div ref={box}>
      {open || !chosen ? (
        <BotChoices
          label={SERVICE_WORDS.pickLabel(service)}
          bots={bots}
          state={state}
          chosen={chosen?.id ?? null}
          onChoose={(botId) => {
            onChoose(botId);
            show(false, "[data-link]:enabled", "[data-change]");
          }}
        />
      ) : (
        <div className="cx-chosen">
          <Avatar bot={chosen} className="cx-avatar" />
          <span className="cx-chosen-name">{chosen.name}</span>
          {bots.length > 1 && (
            <button
              type="button"
              className="button"
              data-size="sm"
              data-change=""
              onClick={() => show(true, '[role="radio"][tabindex="0"]')}
            >
              {SERVICE_WORDS.change}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Linking, at the step the engine says it is at. In the browser there is nothing over the page:
 * the row says it waits. Discord asks for `/clawtrate link` in the chosen place, Slack for a
 * mention in the channel; then the place is confirmed, with the bot that will answer there.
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
  onAgain,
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
  /** Closes the card here at once, whatever the engine answers. Never once Link is pressed. */
  onCancel: () => void;
  onConfirm: (botId: string, replaces: string | null, instead: boolean) => void;
  /** Starts what ran out of time once more. */
  onAgain: () => void;
  /** The person is done with a card that says how linking ended. */
  onClose: () => void;
}) {
  const id = useId();
  const { service } = linking;
  if (linking.step === "browser") return null;

  if (linking.step === "ended" && linking.why === "expired")
    return (
      <Card
        service={service}
        title={SERVICE_WORDS.expiredTitle}
        line={SERVICE_WORDS.expiredLine}
        onClose={onClose}
        testId="link-expired"
        actions={
          <>
            <button type="button" className="button" data-variant="quiet" onClick={onClose}>
              {SERVICE_WORDS.done}
            </button>
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-b-focus=""
              disabled={busy || !chosen}
              onClick={onAgain}
            >
              {SERVICE_WORDS.startAgain}
            </button>
          </>
        }
      />
    );

  if (linking.step === "ended")
    return linking.why === "admin" ? (
      <Card
        service={service}
        title={SERVICE_WORDS.adminTitle}
        line={SERVICE_WORDS.adminLine}
        onClose={onClose}
        testId="link-admin"
        actions={
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-b-focus=""
            onClick={onClose}
          >
            {SERVICE_WORDS.done}
          </button>
        }
      />
    ) : null;

  if (linking.step === "linked") {
    const link = state.links.find((each) => each.id === linking.linkId);
    if (!link) return null;
    const bot = botNamed(bots, link.botId);
    // None where the ids it is made of aren't all here.
    const address = link.direct
      ? chatDirectAddress({ ...link, appId: linking.appId })
      : chatPlaceAddress(link);
    const server = service === "discord" && !link.direct ? state.addToServer : undefined;
    return (
      <Card
        service={service}
        title={SERVICE_WORDS.linkedTitle(bot)}
        line={
          link.direct
            ? SERVICE_WORDS.linkedDirect(bot, service)
            : SERVICE_WORDS.linkedChannel[service](bot, link.place)
        }
        onClose={onClose}
        testId="link-done"
        actions={
          <>
            <button
              type="button"
              className="button"
              data-variant={address ? "quiet" : "primary"}
              data-b-focus={address ? undefined : ""}
              onClick={onClose}
            >
              {SERVICE_WORDS.done}
            </button>
            {server && <AddToServer address={server} />}
            {address && (
              <a
                className="button"
                data-variant="primary"
                data-b-focus=""
                href={address}
                target="_blank"
                rel="noreferrer noopener"
              >
                {SERVICE_WORDS.openService(service)}
              </a>
            )}
          </>
        }
      >
        {server && <p className="cx-can-use">{SERVICE_WORDS.serverToo}</p>}
      </Card>
    );
  }

  const name = chosen?.name ?? SERVICE_WORDS.aBot;
  const committing = linking.step === "linking" || (linking.step === "confirm" && busy);
  const cancel = (
    <button
      type="button"
      className="button"
      data-variant="quiet"
      disabled={committing}
      onClick={onCancel}
    >
      {SERVICE_WORDS.cancel}
    </button>
  );

  if (linking.step === "command")
    return (
      <Card
        service={service}
        title={SERVICE_WORDS.commandTitle[service]}
        line={
          !chosen
            ? (noBotsLine(state, bots) ?? undefined)
            : service === "slack"
              ? SERVICE_WORDS.mentionLine
              : SERVICE_WORDS.commandLine(name)
        }
        answer={answer}
        onClose={onCancel}
        testId="link-command"
        actions={cancel}
      >
        {/* Slack's channel comes first, and its bot with it. */}
        {service === "discord" && (
          <ChosenBot
            service={service}
            bots={bots}
            state={state}
            chosen={chosen}
            onChoose={onChoose}
          />
        )}
        {service === "slack" && chosen && <p className="cx-can-use">{SERVICE_WORDS.mentionAdd}</p>}
        {linking.person !== null && <Facts rows={[[SERVICE_WORDS.signedInAs, linking.person]]} />}
        <p className="cx-wait" role="status">
          {SERVICE_WORDS.waitCommand[service]}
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
  const time = confirm?.chosenAt != null ? clockTime(confirm.chosenAt) : null;
  const title =
    moving && confirm
      ? SERVICE_WORDS.moveTitle(
          placeWordsBeside(
            { ...replaces!, place: confirm.place ?? replaces!.place },
            state.links.filter((each) => each.service === service),
          ),
          from!,
          name,
        )
      : confirm
        ? linkTitle(confirm, name, time)
        : SERVICE_WORDS.letAnswerIn(name, SERVICE_NAMES[service]);
  // The title says the place. What it can't say of a channel: its workspace, and which one it is
  // where the service gave no name for it or, as Discord, for its server.
  const facts: [string, ReactNode, string?][] = [];
  if (confirm && !confirm.direct) {
    if (confirm.workspace !== null) facts.push([SERVICE_WORDS.workspace, confirm.workspace]);
    if (opensPlace(confirm)) facts.push([SERVICE_WORDS.place, <OpenPlace at={confirm} />]);
  }
  if (confirm)
    facts.push([
      SERVICE_WORDS.whoSees,
      // Only what the service guarantees: any other answer waits to be posted.
      !confirm.direct || confirm.audience !== "private"
        ? SERVICE_WORDS.onlyPosted
        : service === "slack"
          ? SERVICE_WORDS.onlyYouSlack(confirm.workspace)
          : SERVICE_WORDS.onlyYou,
    ]);
  // The keyboard starts on the button, so it says whose account that is.
  const switches = service === "discord";
  if (confirm?.person) facts.push([SERVICE_WORDS.signedIn, confirm.person, `${id}-account`]);
  const action = confirm?.elsewhere
    ? SERVICE_WORDS.linkHere
    : moving
      ? SERVICE_WORDS.move
      : SERVICE_WORDS.link;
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
      answer={[confirm?.elsewhere && SERVICE_WORDS.elsewhere, answer].filter(Boolean).join(" ")}
      onClose={committing ? () => {} : onCancel}
      testId="link-confirm"
      actions={
        <>
          {cancel}
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-link=""
            data-b-focus=""
            aria-describedby={confirm?.person && `${id}-account${switches ? ` ${id}-switch` : ""}`}
            disabled={busy || making || !chosen || !confirm}
            onClick={() =>
              chosen &&
              onConfirm(chosen.id, stands ? replaces!.id : null, confirm?.elsewhere === true)
            }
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
      {confirm?.person && switches && (
        <p id={`${id}-switch`} className="cx-can-use">
          {SERVICE_WORDS.wrongAccount}
        </p>
      )}
      {confirm?.laterIgnored && <p className="cx-can-use">{SERVICE_WORDS.laterIgnored}</p>}
      {chosen && (
        <p className="cx-can-use">{SERVICE_WORDS.canUse(name, confirm?.direct ?? true)}</p>
      )}
    </Card>
  );
}

/** A channel only its service can show the person: one with no name, or in a server with none. */
const opensPlace = (at: ServiceLink | ServiceLinkPlace) =>
  (at.place === null || at.service === "discord") &&
  !("trouble" in at && at.trouble === "place-gone") &&
  chatPlaceAddress(at) !== null;

/** That channel at its service, by its ids alone; nothing for any other place. */
export function OpenPlace({
  at,
  name = at.place,
}: {
  at: ServiceLink | ServiceLinkPlace;
  name?: string | null;
}) {
  const address = opensPlace(at) && chatPlaceAddress(at);
  if (!address) return null;
  return (
    <a
      className="cx-open"
      href={address}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={[SERVICE_WORDS.openIn(at.service), name].filter(Boolean).join(", ")}
    >
      {SERVICE_WORDS.openIn(at.service)}
    </a>
  );
}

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
  const { direct, place, service } = at;
  if (direct) return SERVICE_WORDS.letAnswerYou(bot, service);
  const unnamed =
    time === null ? SERVICE_WORDS.thisChannel : SERVICE_WORDS.whereMentioned[service](time);
  return SERVICE_WORDS.letAnswerIn(bot, place ?? unnamed);
}

/** Change bot: which bot answers there now. Choosing another asks before it moves. */
export function PickBot({
  link,
  where,
  bots,
  state,
  onPick,
  onClose,
}: {
  link: ServiceLink;
  /** Its place, in the words of a sentence. */
  where: string;
  bots: readonly Bot[];
  state: ServiceLinksState;
  onPick: (botId: string) => void;
  onClose: () => void;
}) {
  const now = botNamed(bots, link.botId);
  return (
    <Card
      service={link.service}
      title={SERVICE_WORDS.pickTitle(where)}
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
      <OpenPlace at={link} />
    </Card>
  );
}

/** The question before a link moves, to another bot or another channel: both named, and what stops. */
export function MoveConfirm({
  link,
  title,
  line,
  busy,
  fallbackFocus,
  onMove,
  onCancel,
}: {
  link: ServiceLink;
  title: string;
  line: string;
  busy: boolean;
  fallbackFocus: RefObject<HTMLElement | null>;
  onMove: () => void;
  onCancel: () => void;
}) {
  return (
    <Card
      service={link.service}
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
    >
      <OpenPlace at={link} />
    </Card>
  );
}

/** The question before a switch goes on, with everything that turning it on means. */
export function TurnOnConfirm({
  link,
  title,
  lines,
  busy,
  onTurnOn,
  onCancel,
}: {
  link: ServiceLink;
  title: string;
  lines: readonly string[];
  busy: boolean;
  onTurnOn: () => void;
  onCancel: () => void;
}) {
  return (
    <Card
      service={link.service}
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
    >
      <OpenPlace at={link} />
    </Card>
  );
}

/** "…": link a bot in another workspace or place, with what the service will ask first. */
export function MoreSheet({
  service,
  busy,
  disabled,
  onAdd,
  onChannel,
  onClose,
}: {
  service: ChatServiceName;
  busy: boolean;
  disabled: boolean;
  onAdd: () => void;
  /** Links a channel with no page to sign in on, where that is all that is left to add. */
  onChannel?: (() => void) | undefined;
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
              <span className="sp-title">{SERVICE_WORDS.another[service]}</span>
              {!onChannel && <span className="sp-line">{SERVICE_WORDS.permission[service]}</span>}
            </span>
            <span className="sp-value">
              <button
                type="button"
                className="button"
                data-size="sm"
                data-add={service}
                disabled={busy || disabled}
                onClick={onChannel ?? onAdd}
              >
                {onChannel ? SERVICE_WORDS.linkChannel : SERVICE_WORDS.add(service)}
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
 * Read channel is on. While it is off, the way to link another channel, where there is one.
 */
export function ChooseChannel({
  link,
  bot,
  fallbackFocus,
  onPick,
  onLink,
  onClose,
}: {
  link: ServiceLink;
  bot: string;
  fallbackFocus: RefObject<HTMLElement | null>;
  onPick: (channel: ServiceLinkChannel) => void;
  onLink: (() => void) | null;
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
      fallbackFocus={fallbackFocus}
      actions={
        <>
          <button type="button" className="button" data-variant="quiet" onClick={onClose}>
            {reads ? SERVICE_WORDS.cancel : SERVICE_WORDS.done}
          </button>
          {!reads && onLink && (
            <button type="button" className="button" data-variant="primary" onClick={onLink}>
              {SERVICE_WORDS.linkChannel}
            </button>
          )}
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
              <span>{placeTitle(link)}</span>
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
