import {
  AVATAR_ALL_COLOR_NAMES,
  AVATAR_FAMILIES,
  AVATAR_PARTS,
  sameStamp,
  cleanJob,
  encodeAvatarChoice,
  type ClawtrateState,
  firstChoice,
  pictureWithChoice,
  randomId,
  withModelsOf,
  type AccountsState,
  type AvatarChoice,
  type BotCreationState,
  type BotMade,
  type BridgeSession,
  type BotTeamPress,
  type BridgeCommand,
  type GatewayAccount,
  type GatewayStamp,
} from "@clawtrate/core";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import {
  createCommand,
  createOutcome,
  createRefusedWords,
  type CreateChoices,
  type SuggestedBot,
} from "../../../../packages/ui/src/bots/first-request.ts";
import {
  CREATE_AND_SET_UP,
  MADE_SETUP_ASK,
  setupAskFor,
} from "../../../../packages/ui/src/bots/setup-ask.ts";
import {
  accountsForNewBot,
  engineCreateLine,
  engineState,
  defaultRef,
  ENGINE_AGENT_NAMES,
  firstEffort,
  firstModel,
  GATEWAY_CHOICE,
  PLAN_SERVICES,
  providerName,
  sharedAccounts,
} from "../../../../packages/ui/src/bots/words.ts";
import { atStart, engineMachine } from "../../../../packages/ui/src/format.ts";
import type { Drafts } from "../drafts.ts";
import { refusalWords } from "./composer.ts";

export const STARTER = firstChoice("clawling", "blue");

/** Any creature, part and colour a person could choose in the picker. */
export function randomLook(random = Math.random): AvatarChoice {
  const one = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  const family = one(AVATAR_FAMILIES);
  const parts = Object.entries<readonly string[]>(AVATAR_PARTS[family]).map(
    ([part, values]) => [part, one(values)] as const,
  );
  return {
    family,
    ...Object.fromEntries(parts),
    color: one(AVATAR_ALL_COLOR_NAMES),
  } as AvatarChoice;
}

/** The look a new bot starts from: at random, and `STARTER` in the Simulator, whose checks expect it. */
export const firstLook = (simulator?: true) => (simulator ? STARTER : randomLook());

export const PICTURE_FAILED = "Couldn't draw that picture. Choose it again, or choose another.";
export const NO_ACCOUNTS_POINTER =
  "Connect an account in Clawtrate's Settings › Accounts on a computer connected to this gateway.";
/**
 * An agent's own free models, offered and not chosen yet: a new bot waits for that choice. Never
 * on a program too old to run a bot, which the Mac's first run asks to update first.
 */
export const offersFreeModels = (account: GatewayAccount) =>
  account.freeModels === "offered" && account.programNeeds !== "runs";

/**
 * On the engine, where no plan on `on`, its machine, can answer: sign in to the services of the
 * agents found there ("Claude or ChatGPT"), or set one up where none was found. An agent's free
 * models need no sign-in: with nothing else found, it isn't set up until they are chosen.
 */
export function noAccountsOn(on: string, accounts: AccountsState): string {
  const shared = sharedAccounts(accounts);
  const found = shared.filter((each) => each.status !== "not-found" && !offersFreeModels(each));
  const names = [
    ...new Set(
      found.map(
        (each) =>
          PLAN_SERVICES[each.provider] ??
          ENGINE_AGENT_NAMES[each.provider] ??
          providerName(each.provider),
      ),
    ),
  ];
  const free = shared.find(offersFreeModels);
  if (names.length === 0)
    return free
      ? engineCreateLine(free, false, on)!
      : `Set up an agent on ${on} first, in Clawtrate on your computer.`;
  const last = names.pop()!;
  const either = names.length === 0 ? last : `${names.join(", ")} or ${last}`;
  return `Sign in to ${either} on ${on} first, in Clawtrate on your computer.`;
}
export const READ_ACCOUNTS_AGAIN = "Read again";
export const READING_ACCOUNTS = "Reading…";

export type NewBotDraft = {
  step: "look" | "account";
  name: string;
  job: string;
  submittedJob: { text: string; gatewayId: string; name: string; botId: string | null } | null;
  /** Null until the first edit keeps the look New bot opened with. */
  picture: AvatarChoice | null;
  account: string | null;
  /** Unset: it asks before changes. */
  permissions?: "full" | "ask";
  /** The command id stays with the press, even if the models change while the phone is away. */
  tried: string | null;
  /** A refused card (null) becomes an ordinary draft ahead of the person's own. */
  suggested?: BotTeamPress | null;
  parked?: boolean;
};

export const freshNewBot = (): NewBotDraft => ({
  step: "look",
  name: "",
  job: "",
  submittedJob: null,
  picture: null,
  account: null,
  tried: null,
});

/** One Create on the engine: the id every try of it goes under, and the form it was pressed with. */
export type TriedCreate = { id: string; form: string };

/**
 * The Create a press sends on the engine, as the desktop's New bot sends it: under the id of the
 * one `tried` while the form is the same, so a try after a lost answer is answered with the bot the
 * first made, never a refusal of its name (#1430). Anything the bot is made with changed since, its
 * look too, makes it a new Create.
 */
export function engineCreate(
  tried: TriedCreate | null,
  choices: CreateChoices,
  look: AvatarChoice | null,
  stamp: GatewayStamp,
) {
  // Each press draws the picture again: the look it is drawn from stands for it.
  const form = JSON.stringify([stamp.gatewayId, { ...choices, avatar: look }]);
  const now = tried?.form === form ? tried : { id: randomId(), form };
  return { tried: now, command: createCommand(choices, stamp, now.id) };
}

/**
 * The ask a bot made with New bot opens with. On the engine (`engine`) its job is already its own
 * instructions, so the ask doesn't repeat it (`MADE_SETUP_ASK`), as the desktop's New bot sends.
 */
export function newBotSetup(
  botId: string,
  job: string,
  stamp: GatewayStamp,
  automatic: boolean,
  engine = false,
) {
  const made = setupAskFor(botId, job, stamp);
  const ask = made && engine ? { ...made, text: MADE_SETUP_ASK } : made;
  // Even an ask waiting for a press belongs to the gateway that made the bot.
  return ask && !automatic ? { ...ask, state: "unasked" as const } : ask;
}

export function useNewBotDraft(
  connection: ClawtrateState["connection"],
  {
    drafts,
    send,
    redact,
  }: { drafts: Drafts; send: BridgeSession["apply"]; redact: (text: string) => string },
) {
  const { gatewayId, target, connectedAt, status, pairingId } = connection;
  const { key } = drafts.place(connection, JSON.stringify(["new-bot", pairingId]));
  const forms = () => drafts.newBots(key) ?? [];
  const read = () => forms().find((each) => !each.parked);
  const draft = useSyncExternalStore(drafts.subscribe, read) ?? freshNewBot();
  const save = (next: NewBotDraft | null) => {
    const current = read();
    const rest = forms().filter((each) => each !== current);
    return drafts.setNewBots(key, next ? [next, ...rest] : rest, redact);
  };
  const reset = () => save(null);
  const [unsaved, setUnsaved] = useState<NewBotDraft>();
  // Don't ask for a receipt while the id is reserved here or its request is in flight.
  const [local, setLocal] = useState<string | null>(null);
  const commandId = draft.tried;
  const settle = useEffectEvent((id: string, answer: BotMade) => {
    const current = read();
    if (current?.tried !== id || local === id) return;
    if (answer.kind === "made" || answer.kind === "removed") void reset();
    if (answer.kind === "refused") void save({ ...current, tried: null, submittedJob: null });
  });
  useEffect(() => {
    if (!commandId || commandId === local || !gatewayId || status !== "connected") return;
    let live = true;
    // A receipt outlives the phone. No receipt yet still leaves the original id for Retry.
    void send({ type: "readBotMade", commandId, stamp: { gatewayId, target } })
      .then((answer) => {
        if (live) settle(commandId, answer);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key, commandId, local, status, gatewayId, target, connectedAt, send]);
  const queued = useRef<SuggestedBot["proposal"] | null>(null);
  return {
    draft,
    unsaved: draft === unsaved,
    patch: (patch: Partial<NewBotDraft>) => {
      const before = read() ?? freshNewBot();
      const next = { ...before, ...patch };
      if (
        before.tried &&
        patch.tried === undefined &&
        (before.name.trim() !== next.name.trim() ||
          cleanJob(before.job) !== cleanJob(next.job) ||
          (before.picture &&
            next.picture &&
            encodeAvatarChoice(before.picture) !== encodeAvatarChoice(next.picture)) ||
          before.permissions !== next.permissions ||
          before.account !== next.account)
      )
        next.tried = null;
      // If the Keychain fills up at Create, the last saved form already has its own id.
      if (connection.engine && !next.tried && next.job) {
        next.tried = randomId();
        setLocal(next.tried);
      }
      if (patch.tried && patch.submittedJob) setLocal(patch.tried);
      return save(next).then((saved) => {
        if (!saved) setUnsaved(next);
      });
    },
    ended: (id: string) => setLocal((current) => (current === id ? null : current)),
    reset,
    suggest: ({ name, job, proposal }: Pick<SuggestedBot, "name" | "job" | "proposal">) => {
      queued.current = proposal;
      void drafts.ready.then(() => {
        if (queued.current !== proposal) return;
        const same = ({ suggested }: NewBotDraft) =>
          suggested?.messageId === proposal.messageId &&
          suggested.proposalId === proposal.proposalId;
        const left = forms().find(same);
        const next = left
          ? { ...left, parked: false }
          : { ...freshNewBot(), name, job, suggested: proposal };
        const others = forms()
          .filter((each) => each !== left)
          .map((each) => (each.suggested && !each.parked ? { ...each, parked: true } : each));
        void drafts.setNewBots(key, [next, ...others], redact);
      });
    },
    leave: () => {
      queued.current = null;
      const current = read();
      if (current?.suggested) void save({ ...current, parked: true });
    },
  };
}

export function useRefreshAccounts(
  send: (command: { type: "refreshAccounts"; named: true }) => Promise<unknown>,
  connected: boolean,
  connectedAt: number | null,
) {
  const refreshing = useRef(false);
  const [readingAccounts, setReadingAccounts] = useState(false);
  const refresh = () => {
    if (refreshing.current) return;
    refreshing.current = true;
    setReadingAccounts(true);
    void send({ type: "refreshAccounts", named: true })
      .catch(() => {})
      .finally(() => {
        refreshing.current = false;
        setReadingAccounts(false);
      });
  };
  useEffect(() => {
    if (connected) void send({ type: "refreshAccounts", named: true }).catch(() => {});
  }, [connected, connectedAt, send]);
  return { readingAccounts, refresh };
}

export function botAccounts(
  { connection, accounts: read, engineAgents }: ClawtrateState,
  stamp: GatewayStamp,
  settingUp: boolean,
) {
  const connected = sameStamp(stamp, connection) && connection.status === "connected";
  const { connectedAt } = connection;
  const on = engineMachine(connection);
  const accounts = on === undefined ? read : accountsForNewBot(read, on);
  const currentRead =
    connected && sameStamp(stamp, accounts.readOn) && accounts.readOn?.connectedAt === connectedAt;
  const failed = connected && accounts.status === "error";
  const ready = currentRead && accounts.status === "ready";
  const shared = ready ? sharedAccounts(accounts) : [];
  // Another agent becoming ready mustn't take the place of a sign-in still on screen.
  const answering = settingUp
    ? []
    : shared.filter((a) => on !== undefined && engineState(a, on) === null);
  const setup =
    ready && on && !answering.length && engineAgents?.length
      ? {
          // Free models are one press away, so they come first, as on the Mac.
          rows: engineAgents.toSorted(
            (a, b) => Number(b.freeModels === "offered") - Number(a.freeModels === "offered"),
          ),
          computer: on,
        }
      : null;
  return { accounts, currentRead, failed, ready, shared, on, answering, setup };
}

export function accountPlan(
  accounts: AccountsState,
  choice: string | null,
): Pick<
  Extract<BridgeCommand, { type: "createBot" }>,
  "account" | "provider" | "model" | "effort"
> | null {
  if (choice === null) return null;
  const gateway = choice === GATEWAY_CHOICE;
  const ref = defaultRef(accounts);
  const provider = gateway
    ? ref?.provider
    : sharedAccounts(accounts).find((a) => a.id === choice)?.provider;
  // A shared account needs the models read too, as the desktop's New bot does.
  if (!provider || (!gateway && (accounts.status !== "ready" || accounts.modelsStatus !== "ready")))
    return null;
  // A subscription's own models where it has them, as the desktop's New bot reads them.
  const offered = gateway ? accounts : withModelsOf(accounts, choice);
  const model = gateway ? ref?.model : firstModel(offered, provider);
  return model
    ? {
        account: gateway ? null : choice,
        provider,
        model,
        effort: firstEffort(offered, provider, model),
      }
    : null;
}

export async function drawBotPicture(
  choice: AvatarChoice | null,
  capture: () => Promise<string>,
): Promise<string | null> {
  if (!choice) return null;
  const base64 = await capture();
  const picture = pictureWithChoice(`data:image/png;base64,${base64.trim()}`, choice);
  if (!picture) throw new Error(PICTURE_FAILED);
  return picture;
}

export const COULD_NOT_CREATE = "Could not create the bot. Please try again.";

/**
 * Said above Create when a press on the engine made no bot (`bot`, its name): the engine's reason,
 * in the desktop's words, unless its answer never came.
 */
export const createFailedWords = (bot: string, error: unknown, redact: (text: string) => string) =>
  createOutcome(error) === "unconfirmed"
    ? COULD_NOT_CREATE
    : createRefusedWords(redact(bot), refusalWords(error, redact));

export function newBotFoot(
  creation: BotCreationState | null,
  pending: boolean,
  /** Why this page's last press made no bot, as said above Create; null when none failed. */
  failed: string | null,
  ready: boolean,
  /** On the engine, its machine's name. */
  on?: string,
) {
  const busy = pending || creation?.status === "creating" || creation?.status === "checking";
  return {
    busy,
    label: busy ? "Creating…" : CREATE_AND_SET_UP,
    disabled: busy || !ready || creation?.status === "partial" || creation?.status === "created",
    note: busy
      ? creation?.slow
        ? "Still creating. What you entered is kept."
        : null
      : creation?.status === "failed" && creation.uncertain
        ? on === undefined
          ? `The gateway didn't confirm whether it made your bot. ${CREATE_AND_SET_UP} checks before trying again.`
          : `${atStart(on)} didn't confirm whether it made your bot. Clawtrate checks before trying again.`
        : (failed ?? (creation?.status === "failed" ? COULD_NOT_CREATE : null)),
  };
}
