import { gatewayStamp } from "@clawtrate/core";
import { type ContextType, useContext, useLayoutEffect, useRef, useState } from "react";

import {
  settingAddress,
  placeLabel,
  type PlaceLink,
  SETTING_LABELS,
  type SettingLink,
} from "@clawtrate/engine/wire";
import { BriefShellContext } from "../brief/shell.ts";
import { useBridge, useClawtrateState, useBridgeIfAny } from "../bridge.tsx";
import { AppUpdateOffered, OpenSettings } from "../settings-close.ts";
import { ThreadLinksContext } from "../ThreadLink.tsx";
import { useWeekLimit } from "../usage/WeekLimit.tsx";
import { requestAgentsPage } from "../setup/agents-page.ts";
import { requestProvidersPage } from "./providers-page.ts";
import { elsewhere, placeDestination, openPlace } from "./place-link.ts";
import { requestBotSettings } from "./settings-request.ts";

/** Opening a link only navigates. The control itself keeps its usual checks and confirmations. */
export function SettingLinkButton({ link }: { link: SettingLink | PlaceLink }) {
  return "place" in link ? <PlaceButton link={link} /> : <BotButton link={link} />;
}

function PlaceButton({ link }: { link: PlaceLink }) {
  const links = useContext(ThreadLinksContext);
  const bridge = useBridgeIfAny();
  const settings = useContext(OpenSettings);
  if (!bridge || !settings || !links?.engine || links.gatewayId !== link.engine)
    return <>{elsewhere.instead}</>;
  return <Here link={link} settings={settings} />;
}

function Here({
  link,
  settings,
}: {
  link: PlaceLink;
  settings: NonNullable<ContextType<typeof OpenSettings>>;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const appUpdate = useContext(AppUpdateOffered);
  const destination = placeDestination(link, state, bridge, appUpdate);
  if ("instead" in destination) return <>{destination.instead}</>;
  const open = () =>
    openPlace(
      link,
      state,
      bridge,
      {
        settings,
        agent: requestAgentsPage,
        account: requestProvidersPage,
        system: () => void bridge.invoke({ type: "openFolderSettings" }).catch(() => {}),
      },
      appUpdate,
    );
  return (
    <button type="button" className="link-button" onClick={open}>
      {placeLabel(link)}
    </button>
  );
}

function BotButton({ link }: { link: SettingLink }) {
  const links = useContext(ThreadLinksContext);
  const bridge = useBridgeIfAny();
  const shell = useContext(BriefShellContext);
  const settings = useContext(OpenSettings);
  const { part, botId, engine } = link;
  const label = SETTING_LABELS[part];
  const bot = links?.bot(botId);
  if (!bridge || !links?.engine || links.gatewayId !== engine || !bot) return <>{label}</>;
  const current = () => {
    const state = bridge.getState();
    return (
      state.connection.gatewayId === engine &&
      state.connection.status === "connected" &&
      state.connection.canManage &&
      !state.connection.onlyReads &&
      state.bots.some((each) => each.id === botId && each.createdAt === bot.createdAt)
    );
  };
  if (!current()) return <>{label}</>;
  if (part === "routine") {
    const id = link.routineId;
    if (!id || !shell) return <>{label}</>;
    return (
      <OpenRoutine
        key={settingAddress(link)}
        label={label}
        bot={bot.name}
        read={async () => {
          if (!current()) return false;
          const { connection } = bridge.getState();
          const routine = await bridge.invoke({
            type: "readRoutine",
            id,
            stamp: gatewayStamp(connection),
          });
          if (
            !current() ||
            bridge.getState().connection.hello !== connection.hello ||
            routine?.id !== id ||
            routine.botId !== botId
          )
            return false;
          return true;
        }}
        open={() => shell.openRoutine({ id, botId })}
      />
    );
  }
  if (part === "week-limit")
    return bot.weekLimit === undefined ? (
      <>{label}</>
    ) : (
      <Weekly key={engine} botId={botId} current={current} />
    );
  if (part === "shared-skill" && !settings) return <>{label}</>;
  return (
    <button
      type="button"
      className="link-button"
      aria-label={`${label} for ${bot.name}`}
      onClick={() => {
        if (!current()) return;
        if (part === "shared-skill") settings?.("skills", false, settingAddress(link));
        else requestBotSettings(botId, part);
      }}
    >
      {label}
    </button>
  );
}

function OpenRoutine({
  label,
  bot,
  read,
  open,
}: {
  label: string;
  bot: string;
  read: () => Promise<boolean>;
  open: () => void;
}) {
  const [state, setState] = useState<"idle" | "reading" | "failed">("idle");
  const attempt = useRef(0);
  useLayoutEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );
  return (
    <>
      <button
        type="button"
        className="link-button"
        aria-label={label + " for " + bot}
        disabled={state === "reading"}
        onClick={async () => {
          const order = ++attempt.current;
          setState("reading");
          const found = await read().catch(() => false);
          if (order !== attempt.current) return;
          setState(found ? "idle" : "failed");
          if (found) open();
        }}
      >
        {label}
      </button>
      {state === "failed" && <span role="status"> Couldn’t open this routine.</span>}
    </>
  );
}

function Weekly({ botId, current }: { botId: string; current: () => boolean }) {
  const [said, announce] = useState("");
  const change = useWeekLimit(announce);
  return (
    <>
      <button
        type="button"
        className="link-button"
        onClick={() => {
          if (current()) change.open(botId);
        }}
      >
        {SETTING_LABELS["week-limit"]}
      </button>
      {change.dialog}
      {change.notice}
      {said && !change.notice && <span role="status">{said}</span>}
    </>
  );
}
