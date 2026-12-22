// Slack and Discord in Settings › Connections (#4187): a row on the list for each workspace or
// server where a bot is linked, and one for each service offered with none; a page for each, with
// its links, Change bot and Unlink, and what a linked bot can do there; and linking, one step at a
// time, as the engine says it stands. Nothing shows unless the engine offers the service.

import type {
  Bot,
  ChatServiceName,
  HelloStamp,
  ServiceLink,
  ServiceLinkChannel,
  ServiceLinksState,
} from "@clawtrate/core";
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import type { SectionView } from "../bots/AccountsSection.tsx";
import { Confirm } from "../bots/Dialog.tsx";
import {
  BackIcon,
  DownloadIcon,
  EyeIcon,
  FileIcon,
  HashIcon,
  LockIcon,
  MoreIcon,
  PersonIcon,
  ReplyIcon,
  WarnIcon,
} from "../icons.tsx";
import {
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
  SettingsSwitchRow,
} from "../settings/parts.tsx";
import { ConnectionRow, connectionPage } from "./ConnectionsList.tsx";
import {
  ChooseChannel,
  LinkingDialog,
  MoreSheet,
  MoveConfirm,
  ownLinkAt,
  PickBot,
} from "./ServiceDialogs.tsx";
import { ServiceMark } from "./service-marks.tsx";
import {
  endedNote,
  movedWords,
  placeName,
  placeTitle,
  placeWords,
  SERVICE_NAMES,
  SERVICE_WORDS,
} from "./service-words.ts";
import { ACCESS_WORDS, changeFailed } from "./words.ts";
import "./services.css";

/** A service's page: one workspace or server, or the service alone while nothing is linked there. */
type ServicePage = { service: ChatServiceName; workspaceId: string | null };
/** What is open over a page. */
type Over =
  | { pick: string }
  | { move: string; to: string }
  | { unlink: string }
  | { channel: string }
  | { place: string; to: ServiceLinkChannel }
  | "more"
  | null;

/** Where the links are, by service and workspace, in the order the engine lists them. */
export function serviceGroups(state: ServiceLinksState | undefined) {
  const groups = new Map<
    string,
    { service: ChatServiceName; workspaceId: string; links: ServiceLink[] }
  >();
  for (const link of state?.links ?? []) {
    if (!state?.offered.includes(link.service)) continue;
    const key = `${link.service}:${link.workspaceId}`;
    const group = groups.get(key) ?? {
      service: link.service,
      workspaceId: link.workspaceId,
      links: [],
    };
    group.links.push(link);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** The bots that can be linked now, in the bots' order. */
export function linkableBots(state: ServiceLinksState, bots: readonly Bot[]) {
  return bots.filter((bot) => !state.cannotLink.some((each) => each.botId === bot.id));
}

export function useServiceLinks({
  bots,
  announce,
}: {
  bots: readonly Bot[];
  announce: (text: string) => void;
}): { rows: ReactNode; page: SectionView | null } {
  const bridge = useBridge();
  const state = useClawtrateState();
  const links = state.serviceLinks;
  const { gatewayId, target, hello } = state.connection;
  const stamp: HelloStamp = { gatewayId, target, hello };
  const reviewed = links?.reviewed ?? 0;
  const meansId = useId();

  const [page, setPage] = useState<ServicePage | null>(null);
  const [over, setOver] = useState<Over>(null);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  // Said on the row of a service once its last link there was unlinked, until linking starts again.
  const [unlinked, setUnlinked] = useState<ChatServiceName | null>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  // The bot chosen to answer while linking, until linking starts again.
  const [chosenId, setChosenId] = useState<string | null>(null);
  // The card that said how linking ended, or that it was made, once the person is done with it.
  const [closed, setClosed] = useState<string | null>(null);

  const offered = links?.offered ?? [];
  const groups = serviceGroups(links);
  const botName = (id: string) =>
    bots.find((bot) => bot.id === id)?.name ?? SERVICE_WORDS.removedBot;

  // A page whose service is no longer offered goes back to the list.
  const shownService = page && offered.includes(page.service) ? page : null;
  useEffect(() => {
    if (page && !shownService) setPage(null);
  }, [page, shownService]);

  // A question stays only while its link is there.
  const overLink =
    over !== null && typeof over === "object"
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
  const overHeld = overLink === null || links?.links.some((each) => each.id === overLink);
  useEffect(() => {
    if (!overHeld) setOver(null);
  }, [overHeld]);

  // Where linking ended, once: the card that says so is closed by the person; on Discord a link
  // made is only said.
  const ended = links?.linking;
  const linkingKey =
    ended?.step === "linked"
      ? `linked:${ended.linkId}`
      : ended?.step === "ended"
        ? `ended:${ended.service}:${ended.why}`
        : null;
  const madeOnDiscord =
    ended?.step === "linked" && ended.service === "discord"
      ? links?.links.find((each) => each.id === ended.linkId)
      : undefined;
  useEffect(() => {
    if (!madeOnDiscord || linkingKey === closed) return;
    setClosed(linkingKey);
    announce(SERVICE_WORDS.linkedIn(botName(madeOnDiscord.botId), placeName(madeOnDiscord)));
  });

  if (!links || offered.length === 0) return { rows: null, page: null };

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

  const start = (service: ChatServiceName) => {
    setOver(null);
    setUnlinked(null);
    setClosed(null);
    setChosenId(null);
    void run(() => bridge.invoke({ type: "startServiceLink", service, stamp }), null);
  };
  const cancel = () => void run(() => bridge.invoke({ type: "cancelServiceLink", stamp }), null);

  const linking = links.linking;
  const finish = () => setClosed(linkingKey);
  // Only a card that says how linking ended can be closed for good; a step stays until it is over.
  const linkingShown =
    linking !== null &&
    offered.includes(linking.service) &&
    (linkingKey === null || linkingKey !== closed);
  const linkable = linkableBots(links, bots);
  // First the bot chosen here, then the one already linked to that place.
  const there = linking?.step === "confirm" ? ownLinkAt(links, linking)?.botId : undefined;
  const chosen =
    linkable.find((bot) => bot.id === chosenId) ??
    linkable.find((bot) => bot.id === there) ??
    (linking?.step === "linking" ? bots.find((bot) => bot.id === linking.botId) : undefined) ??
    linkable[0];
  const dialog = linkingShown && (
    <LinkingDialog
      linking={linking}
      state={links}
      bots={bots}
      chosen={chosen}
      busy={busy}
      onChoose={setChosenId}
      onCancel={cancel}
      onConfirm={(botId, replaces) => {
        if (linking.step !== "confirm") return;
        void run(
          () =>
            bridge.invoke({
              type: "confirmServiceLink",
              request: linking.request,
              placeId: linking.placeId,
              botId,
              replaces,
              reviewed,
              stamp,
            }),
          null,
        );
      }}
      onClose={finish}
    />
  );

  const rows = (
    <>
      {groups.map((group) => {
        const key = rowKey(group);
        const answering = bots.filter((bot) => group.links.some((each) => each.botId === bot.id));
        const workspace =
          group.links[0]!.workspace ?? SERVICE_WORDS.unnamedWorkspace[group.service];
        const needs = groupNeeds(links, group.links);
        return (
          <ConnectionRow
            key={key}
            id={key}
            mark={<ServiceMark service={group.service} size={20} />}
            // Two workspaces are two rows, so each row's name says which it is.
            name={
              <>
                {SERVICE_NAMES[group.service]}
                <span className="visually-hidden">, {workspace}</span>
              </>
            }
            line={
              <>
                {workspace}
                {needs && (
                  <>
                    {" · "}
                    <span className="cx-needs" data-tone="warn">
                      {SERVICE_WORDS.needs[needs]}
                    </span>
                  </>
                )}
              </>
            }
            bots={answering}
            onOpen={() => go({ service: group.service, workspaceId: group.workspaceId })}
          />
        );
      })}
      {offered
        .filter((service) => !groups.some((group) => group.service === service))
        .map((service) => (
          <ConnectionRow
            key={service}
            id={service}
            mark={<ServiceMark service={service} size={20} />}
            name={SERVICE_NAMES[service]}
            line={SERVICE_WORDS.offer[service]}
            bots={null}
            onOpen={() => go({ service, workspaceId: null })}
          />
        ))}
      {!shownService && dialog}
    </>
  );

  if (!shownService) return { rows, page: null };

  const { service } = shownService;
  // A page opened before anything was linked shows the first link made there.
  const group = groups.find(
    (each) =>
      each.service === service &&
      (shownService.workspaceId === null || each.workspaceId === shownService.workspaceId),
  );
  const waiting =
    linking?.service === service && (linking.step === "browser" || linking.step === "command")
      ? linking
      : null;

  const crumb = (
    <button
      type="button"
      className="icon-button b-back"
      data-variant="quiet"
      aria-label={`Back to ${ACCESS_WORDS.section}`}
      onClick={() => go(null)}
    >
      <BackIcon />
      {ACCESS_WORDS.section}
    </button>
  );

  const addRow = (
    <SettingsRow
      icon={<ServiceMark service={service} size={18} />}
      tile
      title={SERVICE_WORDS.offer[service]}
      line={
        waiting
          ? waiting.step === "command"
            ? SERVICE_WORDS.waitCommand
            : SERVICE_WORDS.waitBrowser(service)
          : linkable.length === 0
            ? bots.length > 0 && links.cannotLink.every((each) => each.why === "codex")
              ? SERVICE_WORDS.noBots
              : SERVICE_WORDS.noBotsNow
            : (endedNote(linking, service) ??
              (unlinked === service ? SERVICE_WORDS.unlinked : SERVICE_WORDS.permission[service]))
      }
      testId={`add-${service}`}
    >
      {waiting ? (
        <button type="button" className="button" data-size="sm" disabled={busy} onClick={cancel}>
          {SERVICE_WORDS.cancel}
        </button>
      ) : (
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="sm"
          data-add={service}
          disabled={busy || linkable.length === 0 || linking?.step === "confirm"}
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

  const answerLine = answer && (
    <p className="cx-line cx-answer" role="alert">
      {answer}
    </p>
  );

  if (!group)
    return {
      rows,
      page: {
        title: SERVICE_NAMES[service],
        mark: <ServiceMark service={service} size={20} tile />,
        back: crumb,
        backTo: ACCESS_WORDS.section,
        body: (
          <SettingsPage>
            <SettingsGroup foot={transit}>
              <SettingsCard testId={`service-${service}`}>{addRow}</SettingsCard>
              {answerLine}
            </SettingsGroup>
            {dialog}
          </SettingsPage>
        ),
        foot: null,
      },
    };

  const first = group.links[0]!;
  const workspace = first.workspace ?? SERVICE_WORDS.unnamedWorkspace[service];
  const live = group.links.filter((each) => each.trouble === null);
  const onlyDirect = live.length > 0 && live.every((each) => each.direct);
  const asked = (id: string) => group.links.find((each) => each.id === id);

  // Read channel, on a public Slack channel alone: a switch, or waiting for Slack's permission.
  const readRow = (link: ServiceLink, bot: string) => {
    if (link.read === null) return null;
    const place = placeName(link);
    const set = (on: boolean) =>
      void run(
        () => bridge.invoke({ type: "setServiceLinkRead", linkId: link.id, on, reviewed, stamp }),
        // Turning it on is said once Slack has answered, by the switch itself.
        on ? null : SERVICE_WORDS.readOff(bot, place),
      );
    if (link.read === "asking")
      return (
        <SettingsRow
          icon={<EyeIcon />}
          title={SERVICE_WORDS.readName}
          line={SERVICE_WORDS.waitBrowser(service)}
          testId={`read-${link.id}`}
        >
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={busy}
            onClick={() => set(false)}
          >
            {SERVICE_WORDS.cancel}
          </button>
        </SettingsRow>
      );
    const means = `${meansId}-read-${link.id}`;
    return (
      <div className="cx-use" data-icon="">
        <SettingsSwitchRow
          icon={<EyeIcon />}
          title={SERVICE_WORDS.readName}
          line={SERVICE_WORDS.readLine(place)}
          on={link.read === "on"}
          busy={busy}
          describedBy={means}
          testId={`read-${link.id}`}
          onToggle={() => set(link.read !== "on")}
        />
        <ul className="cx-means" id={means}>
          {SERVICE_WORDS.readMeans(place).map((each) => (
            <li key={each}>{each}</li>
          ))}
        </ul>
      </div>
    );
  };

  const linkRow = (link: ServiceLink) => {
    const bot = botName(link.botId);
    const face = bots.find((each) => each.id === link.botId);
    const { trouble } = link;
    const line =
      trouble === "cleanup"
        ? SERVICE_WORDS.cleanup(service)
        : trouble !== null
          ? SERVICE_WORDS.trouble[trouble](service, bot)
          : link.by === null
            ? SERVICE_WORDS.goesTo(bot)
            : SERVICE_WORDS.othersGoesTo(bot, link.by);
    const mine = link.by === null && trouble === null;
    const row = (
      <SettingsRow
        icon={face ? <Avatar bot={face} className="cx-link-face" /> : undefined}
        title={placeTitle(link)}
        line={line}
        testId={`link-${link.id}`}
      >
        {mine && (
          <span className="cx-link-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              data-move={link.id}
              aria-label={`${SERVICE_WORDS.changeBot}, ${placeTitle(link)}`}
              disabled={busy}
              onClick={() => setOver({ pick: link.id })}
            >
              {SERVICE_WORDS.changeBot}
            </button>
            <button
              type="button"
              className="button"
              data-size="sm"
              data-unlink={link.id}
              aria-label={`${SERVICE_WORDS.unlink}, ${placeTitle(link)}`}
              disabled={busy}
              onClick={() => setOver({ unlink: link.id })}
            >
              {SERVICE_WORDS.unlink}
            </button>
          </span>
        )}
        {link.by === null && trouble !== null && trouble !== "cleanup" && (
          <button
            type="button"
            className="button"
            data-size="sm"
            data-repair={link.id}
            aria-label={`${SERVICE_WORDS.repair[trouble](service)}, ${placeTitle(link)}`}
            disabled={busy || (trouble !== "place-gone" && (waiting !== null || !linkable.length))}
            onClick={() => (trouble === "place-gone" ? end(link) : start(service))}
          >
            {SERVICE_WORDS.repair[trouble](service)}
          </button>
        )}
      </SettingsRow>
    );
    if (mine && service === "slack" && !link.direct)
      return (
        <Fragment key={link.id}>
          {row}
          {readRow(link, bot)}
          <SettingsOpenRow
            icon={<HashIcon />}
            title={SERVICE_WORDS.chooseName}
            line={SERVICE_WORDS.chooseLine}
            value={placeName(link)}
            testId={`channel-${link.id}`}
            onOpen={() => setOver({ channel: link.id })}
          />
        </Fragment>
      );
    // What the bot may use there, under the bot that answers: only the person's own to turn on,
    // and only in their own conversation.
    if (!mine || !link.direct || link.use === null) return <Fragment key={link.id}>{row}</Fragment>;
    const codex = link.use === "codex";
    const on = link.use === "on";
    const means = `${meansId}-${link.id}`;
    return (
      <Fragment key={link.id}>
        {row}
        <div className="cx-use">
          <SettingsSwitchRow
            title={SERVICE_WORDS.ownTools(bot)}
            line={codex ? SERVICE_WORDS.useCodex : undefined}
            on={on}
            disabled={codex}
            busy={busy}
            describedBy={codex ? undefined : means}
            testId={`use-${link.id}`}
            onToggle={() =>
              void run(
                () =>
                  bridge.invoke({
                    type: "setServiceLinkUse",
                    linkId: link.id,
                    on: !on,
                    reviewed,
                    stamp,
                  }),
                on
                  ? SERVICE_WORDS.ownToolsOff(bot, service)
                  : SERVICE_WORDS.ownToolsOn(bot, service),
              )
            }
          />
          {!codex && (
            <ul className="cx-means" id={means}>
              {SERVICE_WORDS.useMeans[service].map((each) => (
                <li key={each}>{each}</li>
              ))}
            </ul>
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
  const place = () => {
    if (!placing || over === null || typeof over !== "object" || !("place" in over)) return;
    const { id: linkId, botId } = placing;
    const { placeId, place: to } = over.to;
    void run(
      () => bridge.invoke({ type: "changeServiceLinkPlace", linkId, placeId, reviewed, stamp }),
      SERVICE_WORDS.placeMoved(botName(botId), to),
    ).then(() => setOver(null));
  };

  const move = () => {
    if (!moving || over === null || typeof over !== "object" || !("move" in over)) return;
    const { id: linkId, botId: fromId } = moving;
    const to = over.to;
    void run(
      () => bridge.invoke({ type: "changeServiceLinkBot", linkId, botId: to, reviewed, stamp }),
      movedWords(moving, botName(fromId), botName(to)),
    ).then(() => setOver(null));
  };
  const end = ({ id: linkId, trouble }: ServiceLink) => {
    const last = group.links.length === 1;
    void run(
      () => bridge.invoke({ type: "unlinkService", linkId, reviewed, stamp }),
      trouble === "place-gone" ? SERVICE_WORDS.removedPlace : SERVICE_WORDS.unlinkDone(service),
    ).then((done) => {
      setOver(null);
      if (done && last) {
        setUnlinked(service);
        go({ service, workspaceId: null });
      }
    });
  };

  return {
    rows,
    page: {
      title: SERVICE_NAMES[service],
      mark: <ServiceMark service={service} size={20} tile />,
      back: crumb,
      backTo: ACCESS_WORDS.section,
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
          <SettingsGroup>
            <SettingsCard testId="service-workspace">
              <SettingsRow
                icon={<ServiceMark service={service} size={18} />}
                tile
                title={workspace}
                line={SERVICE_WORDS.workspace[service]}
              />
              {!links.reachable && (
                <SettingsRow
                  icon={<WarnIcon />}
                  title={SERVICE_WORDS.unreachable(service)}
                  line={SERVICE_WORDS.unreachableLine}
                  testId="service-unreachable"
                >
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
                </SettingsRow>
              )}
            </SettingsCard>
          </SettingsGroup>
          <SettingsGroup
            heading={SERVICE_WORDS.links}
            foot={service === "slack" ? SERVICE_WORDS.linkChannel : undefined}
          >
            <SettingsCard testId="service-links">{group.links.map(linkRow)}</SettingsCard>
            {answerLine}
          </SettingsGroup>
          <SettingsGroup heading={SERVICE_WORDS.canDo} foot={transit}>
            <SettingsCard testId="service-can-do">
              <SettingsRow
                icon={<FileIcon />}
                title={SERVICE_WORDS.answerName}
                line={SERVICE_WORDS.answerLine(service)}
              />
              <SettingsRow
                icon={<ReplyIcon />}
                title={SERVICE_WORDS.askName}
                line={SERVICE_WORDS.askLine[service]}
              />
              <SettingsRow
                icon={<DownloadIcon />}
                title={SERVICE_WORDS.filesName}
                line={SERVICE_WORDS.filesLine(service)}
              />
              <SettingsRow
                icon={<PersonIcon />}
                title={SERVICE_WORDS.faceName}
                line={SERVICE_WORDS.faceLine[service]}
              />
              {live.some((each) => !each.direct) && (
                <SettingsRow
                  icon={<EyeIcon />}
                  title={SERVICE_WORDS.channelName[service]}
                  line={SERVICE_WORDS.channelLine[service]}
                />
              )}
              {onlyDirect && (
                <SettingsRow icon={<EyeIcon />} title={SERVICE_WORDS.whoSees}>
                  {SERVICE_WORDS.onlyYou}
                </SettingsRow>
              )}
            </SettingsCard>
          </SettingsGroup>
          {dialog}
          {over === "more" && (
            <MoreSheet
              service={service}
              busy={busy}
              disabled={linkable.length === 0 || linking?.step === "confirm" || waiting !== null}
              onAdd={() => start(service)}
              onClose={() => setOver(null)}
            />
          )}
          {picking && (
            <PickBot
              link={picking}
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
              service={service}
              title={SERVICE_WORDS.moveTitle(
                placeWords(moving),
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
              onPick={(to) => setOver({ place: choosing.id, to })}
              onClose={() => setOver(null)}
            />
          )}
          {placing && over !== null && typeof over === "object" && "place" in over && (
            <MoveConfirm
              service={service}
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
          {unlinking && (
            <Confirm
              title={SERVICE_WORDS.unlinkTitle(
                botName(unlinking.botId),
                placeWords(unlinking, true),
              )}
              text={SERVICE_WORDS.unlinkLine}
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

/** A row's key on the list, which focus comes back to: a workspace's, or a service's alone. */
function rowKey(page: { service: ChatServiceName; workspaceId: string | null }) {
  return page.workspaceId === null ? page.service : `${page.service}:${page.workspaceId}`;
}

/** What a workspace's links need, for its row on the list: the first of its own that doesn't answer. */
export function groupNeeds(state: ServiceLinksState, links: readonly ServiceLink[]) {
  if (!state.reachable) return "unreachable";
  for (const { by, trouble } of links)
    if (by === null && trouble !== null && trouble !== "cleanup") return trouble;
  return null;
}
