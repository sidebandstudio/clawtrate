// Settings › Connections' list: one row for each Google account, its address, what it needs, and
// the faces of the bots that hold access on it. The whole row opens the account's page.

import type { Bot, ChatServiceName, GoogleAccount, GoogleOffer } from "@clawtrate/core";
import type { ReactNode } from "react";
import { NodesIcon } from "../icons.tsx";
import { SettingsCard, SettingsGroup, SettingsOpenRow, SettingsPage } from "../settings/parts.tsx";
import { CONNECT_WORDS, emptyLine, grantedGroups, unavailableHere } from "./connect-words.ts";
import { Faces, GoogleMark } from "./parts.tsx";
import { accountNeeds, ACCESS_WORDS, googleOff, isPaused } from "./words.ts";

/** What a connection's row opens, for the way back to put the keyboard on it again. */
export const connectionPage = (id: string) => `connection:${id}`;

export function ConnectionsList({
  accounts,
  bots,
  offer,
  onOpen,
  rows,
  foot,
  children,
}: {
  accounts: readonly GoogleAccount[];
  bots: readonly Bot[];
  offer: GoogleOffer | undefined;
  onOpen: (id: string) => void;
  /** Other connections' rows, after the Google accounts'. */
  rows?: ReactNode;
  /** The list's one grey line. */
  foot?: string | undefined;
  /** Under the accounts, with what the list says of access at its end. */
  children?: ReactNode;
}) {
  return (
    <SettingsPage>
      <div data-testid="connections">
        <SettingsGroup heading={ACCESS_WORDS.connectedApps} foot={foot}>
          {/* One row for each connection, each provider's rows its own. */}
          <SettingsCard>
            {accounts.map((account) => (
              <GoogleRow
                key={account.id}
                account={account}
                bots={bots}
                offer={offer}
                onOpen={onOpen}
              />
            ))}
            {rows}
          </SettingsCard>
        </SettingsGroup>
        {children}
      </div>
    </SettingsPage>
  );
}

/** No account yet, or none shown, where one can be connected, or where a Member asks the owner to. */
export function NoConnections({
  told,
  notHere,
  services,
  onAdd,
}: {
  /** The engine said there are none; else that it shows this device none. */
  told: boolean;
  /** No account can be connected here: the computer its bots run on, for the line that says so. */
  notHere?: string | undefined;
  /** What can be linked here. */
  services: readonly ChatServiceName[];
  /** Null for a Member, who connects none. */
  onAdd: React.MouseEventHandler<HTMLButtonElement> | null;
}) {
  return (
    <SettingsPage>
      <div className="cx-empty" data-testid="connections">
        <NodesIcon />
        <h4>{told ? CONNECT_WORDS.empty : CONNECT_WORDS.noneShown}</h4>
        <p>{onAdd ? emptyLine(services) : ACCESS_WORDS.askOwner()}</p>
        {notHere !== undefined && <p>{ACCESS_WORDS.notHereYet(notHere)}</p>}
        {onAdd && (
          <button type="button" className="button" aria-haspopup="dialog" onClick={onAdd}>
            {CONNECT_WORDS.addAnApp}
          </button>
        )}
      </div>
    </SettingsPage>
  );
}

/** A Google account's row: the whole row is the button that opens its page. */
export function GoogleRow({
  account,
  bots,
  offer,
  onOpen,
}: {
  account: GoogleAccount;
  bots: readonly Bot[];
  offer: GoogleOffer | undefined;
  onOpen: (id: string) => void;
}) {
  // Only from an engine that says whether each grant still works, and only those that do.
  const holding =
    account.grantsKnown && !googleOff(account, offer)
      ? bots.filter((bot) =>
          grantedGroups(account, bot.id).some((group) => !unavailableHere(offer, group)),
        )
      : null;
  const own = accountNeeds(account, offer);
  const paused = own ? [] : (holding ?? []).filter((bot) => isPaused(account, bot.id));
  const needs =
    paused.length > 0
      ? { word: ACCESS_WORDS.pausedFor(paused.map(({ name }) => name)), amber: true }
      : own;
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
      // The row's name has said the address and who is paused: its line adds only what the account
      // needs.
      line={
        <>
          <span aria-hidden="true">
            {account.address}
            {needs && " · "}
          </span>
          {needs && (
            <>
              <span
                className="cx-needs"
                data-tone={needs.amber ? "warn" : undefined}
                aria-hidden={paused.length > 0 || undefined}
              >
                {needs.word}
              </span>
            </>
          )}
        </>
      }
      bots={holding}
      paused={paused}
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
  paused,
  onOpen,
}: {
  id: string;
  mark: ReactNode;
  name: ReactNode;
  line: ReactNode;
  bots: readonly Bot[] | null;
  /** Those of them whose access is paused. */
  paused?: readonly Bot[] | undefined;
  onOpen: (id: string) => void;
}) {
  return (
    <SettingsOpenRow
      icon={mark}
      tile
      title={name}
      line={line}
      value={
        bots &&
        (bots.length > 0 ? (
          <Faces bots={bots} {...(paused && { paused })} />
        ) : (
          <span>{ACCESS_WORDS.noAccess}</span>
        ))
      }
      page={connectionPage(id)}
      onOpen={() => onOpen(id)}
    />
  );
}
