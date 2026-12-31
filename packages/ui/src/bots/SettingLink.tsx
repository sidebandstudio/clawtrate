import { useContext, useState } from "react";
import { settingAddress, SETTING_LABELS, type SettingLink } from "@clawtrate/engine/wire";
import { useBridgeIfAny } from "../bridge.tsx";
import { OpenSettings } from "../settings-close.ts";
import { ThreadLinksContext } from "../ThreadLink.tsx";
import { useWeekLimit } from "../usage/WeekLimit.tsx";
import { requestBotSettings } from "./settings-request.ts";

/** Opening a link only navigates. The control itself keeps its usual checks and confirmations. */
export function SettingLinkButton({ link }: { link: SettingLink }) {
  const links = useContext(ThreadLinksContext);
  const bridge = useBridgeIfAny();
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
