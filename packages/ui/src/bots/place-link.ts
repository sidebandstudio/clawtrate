import {
  isSpeechService,
  sameStamp,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineAgentKind,
} from "@clawtrate/core";
import { placeAddress, type PlaceLink } from "@clawtrate/engine/wire";
import { letsPhonesIn, OWNER_DOES, runsComputer } from "../access.ts";
import { notYetOf } from "../background-engine.ts";
import type { SettingsSection } from "../settings-meta.ts";
import { MARKED_DEVICES } from "../setup/own-mark-words.ts";
import { phoneOffered } from "../ThisMacPhone.tsx";
import { runsBots } from "../whose.ts";
import { isAgentsOwn, subscriptionGroups } from "./runs-on-words.ts";

type Destination =
  | { section: SettingsSection; row?: string }
  | { account: string }
  | { agent: EngineAgentKind }
  | { instead: string };

const owner = { instead: OWNER_DOES };
const gone = { instead: "This is no longer available here." };
export const elsewhere = { instead: "Open Clawtrate on the computer where you asked." };

/** Resolve only against this app's current lists, never against a name in the reply. */
export function placeDestination(
  link: PlaceLink,
  state: ClawtrateState,
  bridge: Pick<ClawtrateBridge, "speech" | "info">,
): Destination {
  const { connection, botHomes, botHomeId, engineAgents, accounts } = state;
  if (
    !placeAddress(link) ||
    !connection.engine ||
    connection.status !== "connected" ||
    connection.gatewayId !== link.engine
  )
    return gone;
  const current = botHomes?.find((home) => home.current);
  if (
    botHomes?.length &&
    (!current?.connected ||
      current.id !== botHomeId ||
      (current.gatewayId !== undefined && current.gatewayId !== link.engine))
  )
    return gone;
  const app = connection.pairingId ?? (connection.scopes.includes("owner") ? "local" : undefined);
  if ("app" in link && link.app !== undefined && link.app !== app) return elsewhere;

  switch (link.place) {
    case "appearance":
    case "updates":
      return { section: link.place };
    case "usage":
      return runsBots(state) ? { section: "usage" } : owner;
    case "speech-key":
      return bridge.speech?.choice &&
        isSpeechService(link.id) &&
        bridge.speech.services?.now()?.offered.includes(link.id)
        ? { section: "voice", row: "speech-service-" + link.id }
        : elsewhere;
    case "add-computer":
      return { section: "gateway", row: "add-computer-button" };
    case "current-computer":
      return { section: "gateway", row: "machine-page" };
    case "computer": {
      const home = botHomes?.find((each) => each.id === link.id);
      return home && !home.ended && !home.replaced && botHomes?.every((each) => each.kind)
        ? { section: "gateway", row: "saved-computer-" + home.id }
        : gone;
    }
    case "paired-devices":
      return connection.canManage && !connection.onlyReads
        ? { section: "gateway", row: MARKED_DEVICES }
        : owner;
    case "connect": {
      if (!letsPhonesIn(connection) || !connection.canManage) return owner;
      const { phones, letIn } = notYetOf(connection, botHomes);
      const other = connection.otherComputer?.current;
      const ssh =
        current?.kind === "ssh" ||
        connection.machine?.list?.some((each) => each.current) ||
        connection.machine?.kept?.current;
      return letIn !== null ||
        ssh ||
        other ||
        (phones && connection.phoneCodes) ||
        phoneOffered(bridge.info, connection)
        ? { section: "gateway", row: "connect-device" }
        : gone;
    }
    case "subscriptions":
      return { section: "accounts" };
  }

  if (!connection.canManage || !runsComputer(connection)) return owner;
  if (link.place === "agent") {
    const row = engineAgents?.find((each) => each.agent === link.id);
    return row ? { agent: row.agent } : gone;
  }
  if (accounts.status !== "ready" || (accounts.readOn && !sameStamp(accounts.readOn, connection)))
    return gone;
  if (link.place === "add-subscription") {
    const addable = engineAgents?.some(
      (each) =>
        (each.agent === "claude" || each.agent === "codex") &&
        each.canSignIn &&
        each.state !== "not-found",
    );
    return addable && subscriptionGroups(accounts.accounts).length
      ? { section: "accounts", row: "add-subscription-button" }
      : gone;
  }
  if (!("id" in link)) return gone;
  const account = accounts.accounts.find(
    (each) => each.subscription === link.id && each.id === `${each.provider}:${link.id}`,
  );
  if (!account || (link.place === "confirm-folder" && !account.homeChanged)) return gone;
  if (account.homeChanged && !connection.scopes.includes("owner")) return owner;
  const program = engineAgents?.find((each) => each.agent === account.provider);
  if (!program) return gone;
  return isAgentsOwn(account) && !account.homeChanged
    ? { agent: program.agent }
    : { account: account.id };
}

/** These are page openers only. In particular, the shortcut that makes a phone code isn't one. */
export function openPlace(
  link: PlaceLink,
  shown: ClawtrateState,
  bridge: Pick<ClawtrateBridge, "getState" | "speech" | "info">,
  open: {
    settings(section: SettingsSection, openClaw: false, row?: string): void;
    agent(agent: EngineAgentKind): void;
    account(id: string): void;
  },
) {
  const now = bridge.getState();
  if (
    shown.botHomeId !== now.botHomeId ||
    !sameStamp(shown.connection, now.connection) ||
    shown.connection.hello !== now.connection.hello ||
    shown.connection.pairingId !== now.connection.pairingId
  )
    return;
  const next = placeDestination(link, now, bridge);
  if ("instead" in next) return;
  if ("agent" in next) open.agent(next.agent);
  else if ("account" in next) open.account(next.account);
  else open.settings(next.section, false, next.row);
}
