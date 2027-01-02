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
import { engineCard } from "../engine-update.ts";
import { machineName } from "../format.ts";
import type { SettingsSection } from "../settings-meta.ts";
import { MARKED_DEVICES } from "../setup/own-mark-words.ts";
import { INVITE_ROW } from "../settings/people-words.ts";
import { phoneOffered } from "../ThisMacPhone.tsx";
import { runsBots } from "../whose.ts";
import { servicePageRow } from "../connections/service-words.ts";
import { isAgentsOwn, subscriptionGroups } from "./runs-on-words.ts";

type Destination =
  | { section: SettingsSection; row?: string }
  | { account: string }
  | { agent: EngineAgentKind }
  | { system: true }
  | { instead: string };

const owner = { instead: OWNER_DOES };
const gone = { instead: "This is no longer available here." };
export const elsewhere = { instead: "This link is unavailable in this app." };

/** Resolve only against this app's current lists, never against a name in the reply. */
export function placeDestination(
  link: PlaceLink,
  state: ClawtrateState,
  bridge: Pick<ClawtrateBridge, "speech" | "info">,
  appUpdate = false,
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
      current.ended ||
      current.replaced ||
      current.id !== botHomeId ||
      (current.gatewayId !== undefined && current.gatewayId !== link.engine))
  )
    return gone;
  // Owner is a permission. Only a desktop running its own engine can stand for "local".
  const local =
    connection.bundledEngine &&
    connection.scopes.includes("owner") &&
    !connection.otherComputer?.current &&
    (!current || current.kind === "here");
  const app = connection.pairingId ?? (local ? "local" : undefined);
  if (
    "app" in link &&
    link.app !== undefined &&
    (bridge.info.kind !== "desktop" || link.app !== app || (link.app === "local" && !local))
  )
    return elsewhere;

  switch (link.place) {
    case "appearance":
      return link.app ? { section: link.place } : elsewhere;
    case "updates": {
      // An unscoped Updates link refers to the engine. Its page also lists this app.
      if (link.app) return appUpdate ? { section: "updates" } : elsewhere;
      if (!connection.canManage || !runsComputer(connection)) return owner;
      const card = engineCard(null, state);
      return card?.actions.some((action) => action.send !== "dismiss")
        ? { section: "updates" }
        : gone;
    }
    case "usage":
      return runsBots(state) ? { section: "usage" } : owner;
    case "speech-key":
      return bridge.speech?.choice &&
        isSpeechService(link.id) &&
        bridge.speech.services?.now()?.offered.includes(link.id)
        ? { section: "voice", row: "speech-service-" + link.id }
        : elsewhere;
    case "add-computer":
      return link.app ? { section: "gateway", row: "add-computer-button" } : elsewhere;
    case "current-computer":
      return { section: "gateway", row: "machine-page" };
    case "computer": {
      const home = botHomes?.find((each) => each.id === link.id);
      return home &&
        home.kind !== "here" &&
        !home.ended &&
        !home.replaced &&
        botHomes?.every((each) => each.kind)
        ? { section: "gateway", row: "saved-computer-" + home.id }
        : gone;
    }
    case "paired-devices":
      return connection.canManage && !connection.onlyReads
        ? { section: "gateway", row: MARKED_DEVICES }
        : owner;
    // Only whoever may invite someone is told of the people here.
    case "invite":
      return state.people !== undefined && !connection.onlyReads
        ? { section: "people", row: INVITE_ROW }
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
    case "connections":
      // Listed there for whoever can link a bot; the engine tells nobody else of the services.
      if (!state.serviceLinks?.offered.length) return owner;
      return link.service && state.serviceLinks.offered.includes(link.service)
        ? { section: "access", row: servicePageRow(link.service) }
        : { section: "access" };
    case "folder-access":
      // macOS's own page opens on this computer, so only for a bot that runs here.
      return local && bridge.info.kind === "desktop"
        ? { system: true }
        : { instead: `Do this on ${machineName(connection)}, in System Settings.` };
    case "deleted-bots":
      return connection.canManage ? { section: "general", row: "deleted-bots" } : owner;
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
    system(): void;
  },
  appUpdate = false,
) {
  const now = bridge.getState();
  if (
    shown.botHomeId !== now.botHomeId ||
    !sameStamp(shown.connection, now.connection) ||
    shown.connection.hello !== now.connection.hello ||
    shown.connection.pairingId !== now.connection.pairingId
  )
    return;
  const next = placeDestination(link, now, bridge, appUpdate);
  if ("instead" in next) return;
  if ("agent" in next) open.agent(next.agent);
  else if ("account" in next) open.account(next.account);
  else if ("system" in next) open.system();
  else open.settings(next.section, false, next.row);
}
