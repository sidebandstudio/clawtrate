// Accounts the gateway's finder found on its computer (`found-accounts.ts` in core), offered where
// an account is connected: under the gateway's name, one row each, with the provider's logo and
// what it is. A row is a hint, never "signed in" or "ready": pressing it goes on the way that
// account connects. The finder is asked when the screen opens, without asking the person; the
// screen never waits for it, and a finder that fails says nothing.

import {
  foundOn,
  type AccountsState,
  type ConnectionState,
  type FoundAccount,
} from "@clawtrate/core";
import { useEffect } from "react";
import { useBridge } from "../bridge.tsx";
import { gatewayRowName } from "../format.ts";
import { ChevronIcon } from "../icons.tsx";
import { ProviderLogo, type LogoKey } from "./logos/ProviderLogo.tsx";
import { KNOWN_PROVIDERS, providerTiles, type ProviderTile } from "./provider-tiles.ts";
import { providerName } from "./words.ts";

/** Where a found account connects: its provider's tile, or the key path for its provider. */
export type FoundPath = { tile: ProviderTile } | { key: string };

const WHAT: Record<FoundAccount["where"], string> = {
  key: "API key",
  codex: "Codex",
  local: "Local model",
};

const LOCAL_LOGOS: Record<string, LogoKey> = { ollama: "ollama", lmstudio: "lmstudio" };

/** Ask the gateway's finder when the screen opens, and again on a new connection. */
export function useFindAccounts(connection: ConnectionState, when = true): void {
  const bridge = useBridge();
  const ask = when && connection.status === "connected" && connection.canManage;
  const on = connection.connectedAt;
  useEffect(() => {
    if (ask) void bridge.send({ type: "findAccounts" }).catch(() => {});
  }, [bridge, ask, on]);
}

/**
 * The found accounts this connection can offer, each with the way it connects: a key, its
 * provider's key form; Codex or a local model, its provider's ways to sign in. One with no such
 * way here is left out: a row the person can't act on is noise.
 */
export function foundChoices(
  accounts: AccountsState,
  connection: ConnectionState,
): Array<{ row: FoundAccount; path: FoundPath }> {
  const rows = foundOn(accounts.found, connection);
  if (rows.length === 0) return [];
  const tiles = providerTiles(accounts.methods, accounts.accounts, accounts.keyProviders);
  const out: Array<{ row: FoundAccount; path: FoundPath }> = [];
  for (const row of rows) {
    if (row.where === "key") {
      if (accounts.keyProviders.some((p) => p.provider === row.provider))
        out.push({ row, path: { key: row.provider } });
      continue;
    }
    const known = KNOWN_PROVIDERS.find((entry) => entry.providers.includes(row.provider));
    const tile = tiles.find((each) => each.key === (known?.key ?? `gateway:${row.provider}`));
    if (tile) out.push({ row, path: { tile } });
  }
  return out;
}

/** The computer the gateway's finder looked at, by the gateway's name, as a row says it. */
export function foundPlace(connection: ConnectionState): string {
  const name = gatewayRowName(connection);
  return name === "This computer" ? "this computer" : name;
}

/** The rows, under the name of the gateway whose computer was looked at. */
export function FoundRows({
  choices,
  connection,
  onChoose,
}: {
  choices: ReadonlyArray<{ row: FoundAccount; path: FoundPath }>;
  connection: ConnectionState;
  onChoose: (path: FoundPath) => void;
}) {
  if (choices.length === 0) return null;
  const where = `Found on ${foundPlace(connection)}`;
  return (
    <div className="b-found">
      <h4 className="b-group">{where}</h4>
      <ul className="b-choices" aria-label={where} data-testid="found">
        {choices.map(({ row, path }) => {
          const known = KNOWN_PROVIDERS.find((entry) => entry.providers.includes(row.provider));
          const name = row.where === "local" ? row.label : providerName(row.provider);
          const logo =
            row.where === "local" ? (LOCAL_LOGOS[row.provider] ?? null) : (known?.logo ?? null);
          return (
            <li key={row.kind}>
              <button
                type="button"
                className="b-choice"
                data-found={row.kind}
                onClick={() => onChoose(path)}
              >
                <ProviderLogo logo={logo} name={name} />
                <span className="b-choice-text">
                  <span className="b-choice-title">{name}</span>
                  <span className="b-choice-sub">{WHAT[row.where]}</span>
                </span>
                <ChevronIcon />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
