import type { AppAccess, AppSummary, Bot, GatewayStamp } from "@clawtrate/core";
import { useEffect, useMemo, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateSelector } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { Select } from "../bots/parts.tsx";
import { botsToldApart } from "../connections/bot-words.ts";
import { CloseIcon } from "../icons.tsx";
import { SettingsCard, SettingsRow } from "../settings/parts.tsx";
import { APP_WORDS } from "./words.ts";

type Level = AppAccess["level"] | "none";
const LEVELS: { value: Level; label: string }[] = [
  { value: "none", label: APP_WORDS.none },
  { value: "read", label: APP_WORDS.read },
  { value: "change", label: APP_WORDS.change },
];

/** Which bots may read an app's records or change them. Each choice is kept as it is made. */
export function AppAccessSheet({
  app,
  bots: listedBots,
  stamp,
  onClose,
}: {
  app: AppSummary;
  bots: readonly Bot[];
  stamp: GatewayStamp;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const connected = useClawtrateSelector((state) => state.connection.status === "connected");
  const [levels, setLevels] = useState<Record<string, Level> | null>(null);
  const [saving, setSaving] = useState<string[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const { gatewayId, target } = stamp;
  // Only the list of people says whether anyone but the owner is here.
  const people = useClawtrateSelector((state) => state.people);
  const [team, setTeam] = useState(false);
  useEffect(() => {
    setTeam(false);
    if (!connected || people === undefined) return;
    let shown = true;
    bridge.invoke({ type: "listPeople" }).then(
      (read) => shown && setTeam(read.kind === "listed" && read.people.length > 1),
      () => {},
    );
    return () => void (shown = false);
  }, [bridge, connected, people, gatewayId, target]);
  useEffect(() => {
    if (!connected) {
      setLevels(null);
      return;
    }
    let shown = true;
    bridge
      .invoke({ type: "readApp", appId: app.id, stamp: { gatewayId, target } })
      .then(({ access }) => {
        if (!shown) return;
        setLevels(Object.fromEntries(access.map(({ botId, level }) => [botId, level])));
        setFailed(null);
      })
      .catch((failure: unknown) => {
        if (!shown) return;
        setLevels(null);
        setFailed(failure instanceof Error ? failure.message : String(failure));
      });
    return () => void (shown = false);
  }, [bridge, app.id, app.updatedAt, connected, gatewayId, target, tries]);
  const choose = async (botId: string, level: Level) => {
    setFailed(null);
    setSaving((ids) => [...ids, botId]);
    try {
      await bridge.invoke({ type: "setAppAccess", appId: app.id, botId, level, stamp });
      // A read started before this save can still have the previous choice.
      setLevels((now) => now && { ...now, [botId]: level });
      setTries((n) => n + 1);
    } catch (failure) {
      setFailed(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving((ids) => ids.filter((id) => id !== botId));
    }
  };
  const bots = useMemo(() => botsToldApart(listedBots), [listedBots]);
  const own = bots.find((bot) => bot.id === app.botId);
  return (
    <Dialog
      kind="create"
      labelledBy="a-access-title"
      describedBy="a-access-line"
      onClose={onClose}
      testId="app-access"
    >
      <div className="b-sheet a-access">
        <header className="b-head">
          <h2 id="a-access-title" tabIndex={-1}>
            {APP_WORDS.access}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            data-variant="quiet"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body" aria-busy={connected && levels === null && failed === null}>
          <p id="a-access-line" className="a-access-line">
            {!connected
              ? "Not connected"
              : team
                ? `${APP_WORDS.accessTeam} ${APP_WORDS.accessLine}`
                : APP_WORDS.accessLine}
          </p>
          {connected && failed && (
            <p className="form-error" role="alert">
              {failed}
            </p>
          )}
          {connected && levels === null && failed && (
            <button type="button" className="button" onClick={() => setTries((n) => n + 1)}>
              Try again
            </button>
          )}
          {connected && levels && (
            <SettingsCard>
              {own && (
                <SettingsRow icon={<Avatar bot={own} />} title={own.name}>
                  {APP_WORDS.own}
                </SettingsRow>
              )}
              {bots
                .filter((bot) => bot.id !== app.botId)
                .map((bot) => (
                  <SettingsRow key={bot.id} icon={<Avatar bot={bot} />} title={bot.name}>
                    <Select
                      label={bot.name}
                      labelShown={false}
                      value={levels[bot.id] ?? "none"}
                      disabled={saving.includes(bot.id)}
                      choices={LEVELS}
                      onChoose={(level) => void choose(bot.id, level as Level)}
                    />
                  </SettingsRow>
                ))}
            </SettingsCard>
          )}
        </div>
      </div>
    </Dialog>
  );
}
