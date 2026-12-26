// Settings › Connections by bot: the choice between the accounts and the bots, and a row for each
// bot with what it can use. The whole row opens the bot's page.

import type { Bot, ChatServiceName, GoogleAccount, GoogleOffer } from "@clawtrate/core";
import type { ReactNode } from "react";
import { Avatar } from "../Avatar.tsx";
import { Segments } from "../appearance/Segments.tsx";
import { AppsIcon, BotIcon } from "../icons.tsx";
import { SettingsCard, SettingsGroup, SettingsOpenRow, SettingsPage } from "../settings/parts.tsx";
import { botLine, BY_WORDS, type BotLine } from "./bot-words.ts";
import { GoogleMark } from "./parts.tsx";
import { ServiceMark } from "./service-marks.tsx";
import { ACCESS_WORDS } from "./words.ts";
import "./by-bot.css";

/** What the list shows a row for: each connected account, or each bot. */
export type By = "app" | "bot";

const CHOICES = [
  { id: "app", name: BY_WORDS.byApp, mark: <AppsIcon /> },
  { id: "bot", name: BY_WORDS.byBot, mark: <BotIcon /> },
] as const;

export const ByChoice = ({ by, onChoose }: { by: By; onChoose: (by: By) => void }) => (
  <Segments<By> label={BY_WORDS.choice} choices={CHOICES} value={by} onChoose={onChoose} />
);

/** What a bot's row opens, for the way back to put the keyboard on it again. */
export const botPage = (id: string) => `connection-bot:${id}`;

export function ByBot({
  accounts,
  loading,
  bots,
  offer,
  answersIn,
  onOpen,
  children,
}: {
  /** None while no engine has said which there are. */
  accounts: readonly GoogleAccount[] | undefined;
  loading: boolean;
  bots: readonly Bot[];
  offer: GoogleOffer | undefined;
  /** The services a bot answers in. */
  answersIn: (botId: string) => readonly ChatServiceName[];
  onOpen: (botId: string) => void;
  /** Under the bots, with what the list says of access at its end. */
  children?: ReactNode;
}) {
  return (
    <SettingsPage>
      <div data-testid="connections-by-bot">
        {bots.length > 0 ? (
          <SettingsGroup
            heading={BY_WORDS.bots}
            foot={children ? undefined : ACCESS_WORDS.listNote}
          >
            <SettingsCard>
              {bots.map((bot) => {
                const services = answersIn(bot.id);
                return (
                  <SettingsOpenRow
                    key={bot.id}
                    icon={<Avatar bot={bot} className="cx-bot-face" />}
                    tile
                    title={
                      <span className="cx-bot-name" title={bot.name}>
                        {bot.name}
                      </span>
                    }
                    line={
                      loading
                        ? BY_WORDS.loading
                        : uses(botLine(accounts, bot.id, offer, services), services)
                    }
                    page={botPage(bot.id)}
                    onOpen={() => onOpen(bot.id)}
                  />
                );
              })}
            </SettingsCard>
          </SettingsGroup>
        ) : (
          <p className="cx-line">{ACCESS_WORDS.noBots}</p>
        )}
        {children}
      </div>
    </SettingsPage>
  );
}

/**
 * What the bot can use, in one line. The logos stand first: Google's for what is on a Google
 * account, then that of each service it answers in.
 */
function uses(line: BotLine | null, services: readonly ChatServiceName[]) {
  if (!line) return undefined;
  return (
    <span className="cx-uses">
      {line.google && <GoogleMark size={14} />}
      {services.map((service) => (
        <ServiceMark key={service} service={service} size={14} />
      ))}
      <span className="cx-needs" data-tone={line.amber ? "warn" : undefined}>
        {line.text}
      </span>
    </span>
  );
}
