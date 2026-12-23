// Settings › Connections' list: one row for each Google account, its address, what it needs, and
// the faces of the bots that hold access on it. The whole row opens the account's page.

import type { Bot, GoogleAccount } from "@clawtrate/core";
import type { ReactNode } from "react";
import { SettingsCard, SettingsGroup, SettingsOpenRow, SettingsPage } from "../settings/parts.tsx";
import { Faces, GoogleMark } from "./parts.tsx";
import { accountNeeds, ACCESS_WORDS, hasAccess } from "./words.ts";

/** What a connection's row opens, for the way back to put the keyboard on it again. */
export const connectionPage = (id: string) => `connection:${id}`;

export function ConnectionsList({
  accounts,
  bots,
  onOpen,
  children,
}: {
  accounts: readonly GoogleAccount[];
  bots: readonly Bot[];
  onOpen: (id: string) => void;
  /** Other connections' rows, after the Google accounts'. */
  children?: ReactNode;
}) {
  return (
    <SettingsPage>
      <div data-testid="connections">
        <SettingsGroup heading={ACCESS_WORDS.connectedApps} foot={ACCESS_WORDS.listNote}>
          {/* One row for each connection, each provider's rows its own. */}
          <SettingsCard>
            {accounts.map((account) => (
              <GoogleRow key={account.id} account={account} bots={bots} onOpen={onOpen} />
            ))}
            {children}
          </SettingsCard>
        </SettingsGroup>
      </div>
    </SettingsPage>
  );
}

/** A Google account's row: the whole row is the button that opens its page. */
export function GoogleRow({
  account,
  bots,
  onOpen,
}: {
  account: GoogleAccount;
  bots: readonly Bot[];
  onOpen: (id: string) => void;
}) {
  const needs = accountNeeds(account);
  // Only from an engine that says whether each grant still works, and only those that do.
  const holding = account.grantsKnown ? bots.filter((bot) => hasAccess(account, bot.id)) : null;
  return (
    <ConnectionRow
      id={account.id}
      mark={<GoogleMark size={24} />}
      // Two accounts are two rows: the address is in the row's name, not only its line.
      name={
        <>
          <span aria-hidden="true">{ACCESS_WORDS.google}</span>
          <span className="visually-hidden">{`${ACCESS_WORDS.google}, ${account.address}`}</span>
        </>
      }
      line={
        <>
          {account.address}
          {needs && (
            <>
              {" · "}
              <span className="cx-needs" data-tone={needs.amber ? "warn" : undefined}>
                {needs.word}
              </span>
            </>
          )}
        </>
      }
      bots={holding}
      onOpen={onOpen}
    />
  );
}

/**
 * A connection's row on the list: its mark on a tile, its name and one line, the faces of the
 * bots with access (none at all when the engine can't say), and a chevron.
 */
export function ConnectionRow({
  id,
  mark,
  name,
  line,
  bots,
  onOpen,
}: {
  id: string;
  mark: ReactNode;
  name: ReactNode;
  line: ReactNode;
  bots: readonly Bot[] | null;
  onOpen: (id: string) => void;
}) {
  return (
    <SettingsOpenRow
      icon={mark}
      tile
      title={name}
      line={line}
      value={
        bots && (bots.length > 0 ? <Faces bots={bots} /> : <span>{ACCESS_WORDS.noAccess}</span>)
      }
      page={connectionPage(id)}
      onOpen={() => onOpen(id)}
    />
  );
}
