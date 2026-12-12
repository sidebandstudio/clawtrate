// New bot (bots.md sections 3 and 4): the picture and the name, then the
// Account step, then Create. Connecting an account opens inside the same
// dialog. What was entered is kept until the app quits, through a sign-in
// and a request for access; Create clears it.

import type {
  AccountsState,
  Bot,
  ClaudeCodeShown,
  ClaudePlanName,
  ConnectionState,
  CreatedBot,
  GatewayAccount,
  HostInfo,
} from "@clawtrate/core";
import {
  CLAUDE_CODE_ELSEWHERE,
  cleanJob,
  firstChoice,
  MAX_BOT_JOB_CHARS,
  nameTaken,
  NEEDS_A_JOB,
  STARTER_BOTS,
  type StarterBot,
  type StarterBotId,
} from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useBridge } from "../bridge.tsx";
import { BackIcon, CheckIcon, CloseIcon, LockIcon, PlusIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { AccountChoices, GATEWAY_CHOICE } from "./AccountChoices.tsx";
import { AvatarPicker, PicturePreview, pictureFor, type PictureDraft } from "./AvatarPicker.tsx";
import { ClaudePlanOffer, PlanMadeCard } from "./ClaudePlanOffer.tsx";
import { errorText } from "./claude-plan-parts.tsx";
import { CLAUDE_PLAN_WORDS } from "./claude-plan-words.ts";
import { requestBotSettings } from "./settings-request.ts";
import { Connect } from "./Connect.tsx";
import { Dialog } from "./Dialog.tsx";
import { useFindAccounts } from "./FoundAccounts.tsx";
import { AdminBar, GrantedBar, Note, useAnnouncer, useGranted, Wait } from "./parts.tsx";
import { systemName } from "../help-prompt.ts";
import { ModelPair, rowFor, useModelList } from "./ModelPair.tsx";
import {
  FINISH_AND_CREATE,
  removalAgainLine,
  removalPendingLead,
  removalPendingLine,
} from "./delete-words.ts";
import { recall, remember } from "./memory.ts";
import { requestAgentsPage } from "../setup/agents-page.ts";
import {
  createFirstAndStarters,
  createLabel,
  finishStarter,
  makeStarter,
  NOT_CONFIRMED,
  PICTURE_NOT_DRAWN,
  settleCutShort,
  StarterGroup,
  startersOffered,
  tryStarterAgain,
  withHeldPartial,
  type StarterRow,
  type StarterUse,
  withStarter,
} from "./starters.tsx";
import {
  CREATE_AND_SET_UP,
  JOB_EXAMPLE,
  jobGiven,
  JOB_PROMPT,
  MADE_SETUP_ASK,
  setupAskFor as setupFor,
  type SetupAsk,
} from "./setup-ask.ts";
import {
  accountName,
  defaultAccount,
  defaultRef,
  effortFor,
  engineCreateLine,
  engineState,
  engineWaitLine,
  firstNewBotAccount,
  gatewayLine,
  sharedAccounts,
  FIRST_BOT_RECONNECT_WAIT_MS,
  FIRST_BOT_REREAD_MS,
  FIRST_BOT_REREAD_SLOW_MS,
  firstEffort,
  firstBotModel,
  firstModel,
  modelsOf,
  providerName,
  recoveredSignInAccount,
} from "./words.ts";

type Draft = {
  name: string;
  /** What the person says the bot is for (New bot alone): required, kept as their text. */
  job: string;
  /** Null until the person changes the picture: the new bot then gets the Clawling its id gives. */
  picture: PictureDraft | null;
  /** An account id, `GATEWAY_CHOICE`, or null: nothing chosen. */
  account: string | null;
  model: string | null;
  effort: string | null;
};

/** What New bot shows before the picture is changed: an example, not what is sent. */
const STARTER: PictureDraft = { choice: firstChoice("clawling", "blue"), upload: null };
const PICTURE_FAILED = "Couldn't draw that picture. Choose it again, or choose another.";

const freshDraft = (): Draft => ({
  name: "",
  job: "",
  picture: null,
  account: null,
  model: null,
  effort: null,
});

/** Kept until the app quits: closing the dialog does not lose what was entered. */
type Kept = { draft: Draft; step: "look" | "account" | "connect" };
const KEPT = "new-bot";
const FIRST_KEPT = "first-bot";
/** The ids first setup sent with the sign-ins it started, the last one last: only those are its own. */
const FIRST_SIGN_IN = "first-bot-sign-in";
/** The sign-ins first setup keeps track of, of each kind: a few, the latest. */
const MAX_UNSURE = 8;
/**
 * A sign-in whose account is the person's to name: one that ended unsure or not confirmed, or one
 * another screen started. Its provider and the accounts there before it.
 */
type UnsureSignIn = { id: string; provider: string; known: readonly string[] };

type FirstDraft = {
  target: number;
  url: string | null;
  gatewayId: string | null;
  name: string;
  account: string | null;
  unsure?: readonly UnsureSignIn[];
  /** The starter bots ticked: made once the first bot is whole, by a Finish too. */
  starters?: readonly StarterBotId[];
};

function firstDraftFor(connection: ConnectionState): FirstDraft | null {
  const kept = recall<FirstDraft>(FIRST_KEPT);
  return kept?.target === connection.target &&
    kept.url === connection.gatewayUrl &&
    kept.gatewayId === connection.gatewayId
    ? kept
    : null;
}

export function NewBot({
  accounts,
  bots,
  connection,
  info,
  first = false,
  onClose,
  onDeleteBot = null,
  onCreated,
  canSetUp = false,
}: {
  accounts: AccountsState;
  bots: readonly Bot[];
  connection: ConnectionState;
  info: HostInfo;
  first?: boolean;
  onClose: () => void;
  /** Opens Delete bot… (with its own confirmation) for a bot this dialog made; absent where none. */
  onDeleteBot?: ((bot: { id: string; name: string; isDefault: boolean }) => void) | null;
  /** `setup`: the first message for a bot made here, to send in its main conversation, or say isn't sent. */
  onCreated: (botId: string, taskKey?: string, setup?: SetupAsk) => void;
  /** On the engine, whether this person may set its agents up: Set up where no account is. */
  canSetUp?: boolean;
}) {
  const bridge = useBridge();
  const [draft, setDraftState] = useState<Draft>(() =>
    first
      ? { ...freshDraft(), name: firstDraftFor(connection)?.name ?? "Juniper" }
      : { ...freshDraft(), ...recall<Kept>(KEPT)?.draft },
  );
  // A kept draft without a job (from an earlier build) starts where the job is asked.
  const [stepState, setStepState] = useState<"look" | "account" | "connect">(() =>
    first || jobGiven(recall<Kept>(KEPT)?.draft.job ?? "")
      ? (recall<Kept>(KEPT)?.step ?? "look")
      : "look",
  );
  // The engine has no Connect page: a draft kept there is on Account.
  const step = connection.engine && stepState === "connect" ? "account" : stepState;
  const [jobMissing, setJobMissing] = useState(false);
  // On the engine, its refusal of Create, said under the name until the name is edited.
  const [nameRefused, setNameRefused] = useState<string | null>(null);
  // On the engine, any other refusal of Create: said above Create, until the next press.
  const [createRefused, setCreateRefused] = useState<string | null>(null);
  const jobRef = useRef<HTMLTextAreaElement>(null);
  const [announcer, announce] = useAnnouncer();
  const [pictureFailed, setPictureFailed] = useState(false);
  const [pictureBusy, setPictureBusy] = useState(false);
  const [firstConnect, setFirstConnect] = useState<boolean | null>(null);
  const [connectReadAt, setConnectReadAt] = useState(connection.connectedAt);
  // An account setup moved on to by itself, not one the person picked: it is named in full.
  const [foundForThem, setFoundForThem] = useState(false);
  const [signedIn, setSignedIn] = useState<string | null>(
    () => (first ? firstDraftFor(connection)?.account : null) ?? null,
  );
  // The sign-ins that ended unsure or not confirmed: an account one may have saved is the
  // person's to name, never chosen for them, through Back, a reopened sheet or a choice gone.
  const [unsure, setUnsure] = useState<readonly UnsureSignIn[]>(
    () => (first ? firstDraftFor(connection)?.unsure : null) ?? [],
  );
  const [firstRequestFailed, setFirstRequestFailed] = useState(false);
  // This opening of the dialog: whether it still stands, the gateway it was opened on, the draft
  // as it is now, and whether a Create is being prepared or sent.
  const open = useRef(true);
  // The gateway it was opened on: its address, and the first identity seen for it on the
  // connection the dialog opened on. Results are acted on only while the connected gateway's
  // identity positively matches that one, so a reconnect to the same gateway, such as the one
  // that grants admin access, keeps the dialog's work, and an unknown identity never counts.
  const [gateway] = useState(() => connection.gatewayUrl);
  const [firstConnection] = useState(() => connection.connectedAt);
  const [openedOn, setOpenedOn] = useState(connection.gatewayId);
  // The host's target as it opened: a Connect, Disconnect or switch since refuses what it sends.
  const [target] = useState(connection.target);
  if (
    openedOn === null &&
    connection.gatewayId !== null &&
    connection.gatewayUrl === gateway &&
    connection.connectedAt === firstConnection
  )
    setOpenedOn(connection.gatewayId);
  const now$ = useRef(connection);
  const latest = useRef(draft);
  const pending = useRef(false);
  const [preparing, setPreparing] = useState(false);
  const [finishing, setFinishing] = useState(false);
  // First setup's starter bots (#1879): those ticked, and once the first bot is made whole, that
  // bot and each starter's progress. Their pictures are drawn as Create is pressed, while the
  // rows that draw them are shown, and kept for a Try again.
  const [ticked, setTicked] = useState<readonly StarterBotId[]>(
    () => (first ? firstDraftFor(connection)?.starters : null) ?? [],
  );
  const [madeFirst, setMadeFirst] = useState<{ botId: string; name: string } | null>(null);
  const [starterRows, setStarterRows] = useState<Partial<Record<StarterBotId, StarterRow>>>({});
  const [startersBusy, setStartersBusy] = useState(false);
  const startersRef = useRef<HTMLDivElement>(null);
  const starterPictures = useRef<Partial<Record<StarterBotId, string | null>>>({});
  const starterUse = useRef<StarterUse | null>(null);
  const rows$ = useRef<Partial<Record<StarterBotId, StarterRow>>>({});
  // Layout effects, so the guard changes as the dialog is committed, before a Create can resume.
  useLayoutEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    now$.current = connection;
    latest.current = draft;
  });
  const matchesGateway = (now: ConnectionState) =>
    now.status === "connected" &&
    now.gatewayUrl === gateway &&
    now.target === target &&
    now.gatewayId !== null &&
    now.gatewayId === openedOn;
  const canSubmitHere = matchesGateway(connection);
  const stands = () => open.current && matchesGateway(now$.current) && latest.current === draft;
  const shown = draft.picture ?? STARTER;
  const previewRef = useRef<HTMLSpanElement>(null);
  const granted = useGranted(connection);
  const admin = connection.canAdmin;
  // On the engine: no gateway to choose or connect through, and the computer its bots run on.
  const engine = connection.engine ? { computer: connection.computer ?? "this computer" } : null;
  // On the engine, why a bot can't be made here yet, on the waiting line: never an empty body.
  const engineWait = (why: Parameters<typeof engineWaitLine>[0]) => (
    <Wait>{engineWaitLine(why, connection.computer, systemName(globalThis.navigator))}</Wait>
  );
  const cantMake = connection.status === "connected" && !admin ? "no-manage" : "reconnecting";
  const [now] = useState(() => Date.now());
  const keepFirstDraft = (
    name: string,
    account: string | null,
    kept = unsureNow,
    starters = ticked,
  ) => {
    remember(FIRST_KEPT, {
      target,
      url: gateway,
      gatewayId: openedOn,
      name,
      account,
      ...(kept.length > 0 ? { unsure: kept } : {}),
      ...(starters.length > 0 ? { starters } : {}),
    });
  };
  // The person's Claude plan, chosen as the bot's account (#1657): nothing is made until Create.
  /** The person's Claude plan chosen as the account (#1657), with its name when recognised. */
  /** With what its card showed (F-681), which Create carries to the host. */
  const [onPlan, setOnPlan] = useState<{
    plan: ClaudePlanName | null;
    shown: ClaudeCodeShown;
  } | null>(null);
  // The bot Create made on the plan: the host's card for it takes the sheet's place.
  /** With the mode the plan was chosen in at Create (F-681), which its words are held to. */
  const [madeOnPlan, setMadeOnPlan] = useState<{
    botId: string;
    notMoved: string | null;
    chosen: ClaudeCodeShown["mode"];
  } | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const chooseFirstAccount = (account: string) => {
    setOnPlan(null);
    setSignedIn(account);
    keepFirstDraft(draft.name, account);
  };
  const setDraft = (change: (draft: Draft) => Draft) =>
    setDraftState((was) => {
      const next = change(was);
      if (first) keepFirstDraft(next.name, signedIn);
      else remember(KEPT, { draft: next, step: recall<Kept>(KEPT)?.step ?? step });
      return next;
    });
  // The new step's first field or heading takes focus once that step is drawn, in the frame after,
  // but only if nothing else has taken it since the step changed: a person who tabs or clicks in at
  // once keeps their place. The button that changed the step going away moves no focus, so it
  // doesn't count, and neither does a focus that is gone by then or one on a step's heading.
  const [stepFocus, setStepFocus] = useState<{
    watch: { taken: boolean };
    stop: () => void;
  } | null>(null);
  const focusStep = () => {
    const watch = { taken: false };
    const onFocus = () => {
      watch.taken = true;
    };
    document.addEventListener("focusin", onFocus);
    setStepFocus({ watch, stop: () => document.removeEventListener("focusin", onFocus) });
  };
  useEffect(() => {
    if (stepFocus === null) return;
    const frame = requestAnimationFrame(() => {
      stepFocus.stop();
      const dialog = document.querySelector<HTMLElement>('[data-testid="new-bot"]');
      const held = document.activeElement;
      if (
        stepFocus.watch.taken &&
        held instanceof HTMLElement &&
        held !== document.body &&
        dialog?.contains(held) &&
        !held.matches("h2[tabindex], h3[tabindex]")
      )
        return;
      (
        dialog?.querySelector<HTMLElement>("[data-b-focus]") ??
        dialog?.querySelector<HTMLElement>("h2")
      )?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      stepFocus.stop();
    };
  }, [stepFocus]);
  const setStep = (next: "look" | "account" | "connect") => {
    remember(KEPT, { draft, step: next });
    setStepState(next);
    focusStep();
  };

  // Past the look only with a job: the bot is never made without one by this path.
  const toAccount = () => {
    // Not on with a name the engine refused, until it is edited.
    if (pictureBusy || nameRefused !== null) return;
    if (!jobGiven(draft.job)) {
      setJobMissing(true);
      jobRef.current?.focus();
      return;
    }
    setStep("account");
  };

  // The accounts are read when the dialog opens.
  const refresh = () => void bridge.send({ type: "refreshAccounts" }).catch(() => {});
  const firstConnectionRead = first ? connection.connectedAt : null;
  const firstGatewayRead = first ? connection.gatewayId : null;
  useEffect(() => {
    void bridge.send({ type: "refreshAccounts" }).catch(() => {});
  }, [bridge, firstConnectionRead, firstGatewayRead]);
  // First setup opens on its account step: the gateway's finder is asked as it opens.
  useFindAccounts(connection, first);

  const ready =
    accounts.status === "ready" &&
    accounts.modelsStatus === "ready" &&
    accounts.readOn?.gatewayId === openedOn &&
    accounts.readOn?.target === target &&
    accounts.readOn?.connectedAt === connection.connectedAt;
  const candidates =
    first && ready
      ? accounts.accounts.filter((account) => firstBotModel(accounts, account.id))
      : [];
  // The sign-in this sheet started, by the id it sent with it (kept through closing the sheet).
  // Only its ending may choose the account here, never one begun on another screen.
  const [ownSignIns, setOwnSignIns] = useState<readonly string[]>(
    () => recall<readonly string[]>(FIRST_SIGN_IN) ?? [],
  );
  const ownSignIn = ownSignIns.at(-1) ?? null;
  const beginOwnSignIn = (request: string) => {
    const next = [...ownSignIns, request].slice(-MAX_UNSURE);
    remember(FIRST_SIGN_IN, next);
    setOwnSignIns(next);
  };
  // A sign-in that ended unsure or not confirmed: the account it may have saved is the person's
  // to name, so setup opens again on that ending instead of going on with the account.
  const signInUnsure =
    !!accounts.signIn &&
    ((accounts.signIn.stage === "failed" && accounts.signIn.unsure) ||
      accounts.signIn.stage === "unconfirmed" ||
      accounts.signIn.stage === "unverified");
  // Another screen's sign-in (not one this sheet sent): what it adds is the person's to name too.
  const foreignSignIn =
    !!accounts.signIn &&
    (accounts.signIn.request === undefined || !ownSignIns.includes(accounts.signIn.request));
  // Built once for this render: a choice cleared below is saved with it, in the same write.
  const unsureNow =
    first &&
    (signInUnsure || foreignSignIn) &&
    !unsure.some((each) => each.id === accounts.signIn!.id)
      ? [
          ...unsure,
          {
            id: accounts.signIn!.id,
            provider: accounts.signIn!.provider,
            known: accounts.signIn!.known,
          },
        ].slice(-MAX_UNSURE)
      : unsure;
  if (unsureNow !== unsure) {
    setUnsure(unsureNow);
    keepFirstDraft(draft.name, signedIn, unsureNow);
  }
  // Asked of what this render knows: the sign-in recorded just above counts at once, even when
  // its first snapshot already shows it ended with its account.
  const leftUnsure = (account: GatewayAccount) =>
    unsureNow.some(
      (each) => each.provider === account.provider && !each.known.includes(account.id),
    );
  // With several usable accounts and none chosen or confirmed, the person chooses: Create never
  // sends its real request through an account picked for them unseen. One goes straight on,
  // unless an unsure sign-in may have saved it.
  const onlyChoice =
    first && ready && (signedIn !== null || candidates.length <= 1)
      ? firstBotModel(accounts, signedIn)
      : null;
  const firstChoice =
    onlyChoice && signedIn === null && leftUnsure(onlyChoice.account) ? null : onlyChoice;
  const nameIt = signedIn === null && (candidates.length > 1 || candidates.some(leftUnsure));
  // A Create whose answer was lost stays with the account it was made with until it settles: its
  // retry sends that account's plan, so the sheet shows that account and nothing swaps it.
  const attempt =
    first && accounts.creation?.status === "failed" && accounts.creation.uncertain
      ? (accounts.creation.accountChecked ?? null)
      : null;
  if (attempt !== null && signedIn !== attempt) {
    setSignedIn(attempt);
    keepFirstDraft(draft.name, attempt);
  }
  const keptAccount = accounts.accounts.find(
    (account) =>
      account.keptBy !== null &&
      (signedIn === null || account.id === signedIn) &&
      bots.some((bot) => bot.id === account.keptBy),
  );
  // The accounts with a model when the provider tiles opened: one found since moves setup on.
  const [knownAtConnect, setKnownAtConnect] = useState<readonly string[]>([]);
  // The connection whose first reads after a reconnect found nothing usable: read again on it.
  const [rereadOn, setRereadOn] = useState<number | null>(null);
  // A settled sign-in setup moved on from, let go once.
  const [usedSignIns, setUsedSignIns] = useState(0);
  useEffect(() => {
    if (usedSignIns > 0) void bridge.send({ type: "dismissSignIn" }).catch(() => {});
  }, [bridge, usedSignIns]);
  // A sign-in of this sheet's still under way, or one whose own ending decides what comes next,
  // is the sign-in's to finish. One that ended, failed, expired or was cancelled holds nothing;
  // one that failed unsure is the person's to name, never an account chosen for them.
  const signInSettled =
    !accounts.signIn ||
    accounts.signIn.stage === "ended" ||
    (accounts.signIn.stage === "failed" && !accounts.signIn.unsure) ||
    accounts.signIn.stage === "expired" ||
    accounts.signIn.stage === "cancelled";
  // The sheet's own sign-in, not yet settled: its ending may still choose the account.
  const ownPending = !!accounts.signIn && !foreignSignIn && !signInSettled;
  // The account the sheet's own sign-in confirmed when it ended, among those that can run a model.
  const ended =
    accounts.signIn &&
    accounts.signIn.stage === "ended" &&
    accounts.signIn.request !== undefined &&
    accounts.signIn.request === ownSignIn
      ? accounts.signIn
      : null;
  const recovered = ended ? recoveredSignInAccount(ended, ended.method) : null;
  const confirmed = candidates.some((account) => account.id === recovered) ? recovered : null;
  // One rule for every complete read on this connection, the first and each later one, on the
  // tiles and past them: a saved choice that can no longer run a model gives way to the accounts
  // that still can, offered as for a choice never made (one, unless a sign-in left it to the
  // person to name; else the chooser), and setup leaves the tiles for them. Empty and failed
  // reads keep it, and so do a Create under way and one whose answer was lost. A sign-in of the
  // sheet's that hasn't settled keeps it too, in every state: setup shows that sign-in, whose
  // ending decides. One that ended with a confirmed account gives way to that account.
  const creating =
    preparing ||
    accounts.creation?.status === "creating" ||
    accounts.creation?.status === "checking";
  // On the engine the person's choice stands while it can't answer: the other agent never takes
  // its place by itself.
  const gone =
    first &&
    !engine &&
    ready &&
    canSubmitHere &&
    admin &&
    attempt === null &&
    !creating &&
    (firstConnect !== true || signInSettled) &&
    signedIn !== null &&
    firstChoice === null &&
    candidates.length > 0;
  if (gone && ownPending) {
    if (firstConnect !== true) {
      setConnectReadAt(connection.connectedAt);
      setKnownAtConnect(candidates.map((account) => account.id));
      setFirstConnect(true);
    }
  } else if (gone && confirmed) {
    chooseFirstAccount(confirmed);
    setFoundForThem(true);
    setUsedSignIns((count) => count + 1);
    if (firstConnect !== false) setFirstConnect(false);
  } else if (gone) {
    setSignedIn(null);
    keepFirstDraft(draft.name, null, unsureNow);
    // Found for them: named in full where it is offered.
    setFoundForThem(true);
    if (firstConnect !== false) {
      setConnectReadAt(connection.connectedAt);
      setKnownAtConnect(candidates.map((account) => account.id));
      setFirstConnect(false);
    }
  } else if (first && firstConnect === null && ready && canSubmitHere && admin) {
    setConnectReadAt(connection.connectedAt);
    setKnownAtConnect(candidates.map((account) => account.id));
    setFirstConnect(
      !engine &&
        attempt === null &&
        // The sheet's own sign-in's ending is shown again on the tiles; another screen's isn't,
        // and the account it may have saved is offered to be named instead.
        ((signInUnsure && !foreignSignIn && signedIn === null) ||
          (firstChoice === null && candidates.length <= 1 && !keptAccount && !nameIt)),
    );
  }
  const returning = firstConnect === true && connectReadAt !== connection.connectedAt;
  const accountReadFailed = accounts.status === "error" || accounts.modelsStatus === "error";
  // How the last finished read ended: a read under way after a failed one keeps the waiting line
  // (and its Try again) instead of showing the tiles while it loads.
  const [lastReadFailed, setLastReadFailed] = useState(false);
  if (accountReadFailed !== lastReadFailed && (accountReadFailed || ready))
    setLastReadFailed(accountReadFailed);
  // A failed read is read again by itself: on the tiles after a reconnect (shown as the wait), and
  // past them, where the account chosen is waiting for a read that works.
  if (
    first &&
    (returning || firstConnect === false) &&
    canSubmitHere &&
    admin &&
    accountReadFailed
  ) {
    if (rereadOn !== connection.connectedAt) setRereadOn(connection.connectedAt);
  }
  // Every complete read on the current connection is looked at, not only the first after a
  // reconnect. The account this sheet's own sign-in confirmed wins, over an earlier choice too.
  // Else an account chosen earlier is taken up again once it has a model it lacked when the tiles
  // opened, or on a returned connection; with none chosen, an account with a model that wasn't
  // there when the tiles opened moves setup on. What is new decides whether setup leaves the
  // tiles; all the accounts that can run a model decide whether the person chooses: one is used,
  // several are offered with none chosen.
  if (
    first &&
    firstConnect === true &&
    !gone &&
    attempt === null &&
    ready &&
    canSubmitHere &&
    admin &&
    signInSettled
  ) {
    if (returning) setConnectReadAt(connection.connectedAt);
    const fresh = candidates.filter((account) => !knownAtConnect.includes(account.id));
    const moveOn = confirmed
      ? true
      : signedIn
        ? firstChoice !== null && (returning || !knownAtConnect.includes(signedIn))
        : fresh.length > 0;
    if (moveOn) {
      // A read alone never chooses for a bot already made: its Finish takes only an account the
      // person names, so the one found stays in the Account list.
      if (confirmed) chooseFirstAccount(confirmed);
      else if (
        signedIn === null &&
        candidates.length === 1 &&
        !leftUnsure(candidates[0]!) &&
        accounts.creation?.status !== "partial"
      )
        chooseFirstAccount(candidates[0]!.id);
      if (confirmed || signedIn === null) setFoundForThem(true);
      // The settled sign-in is used up here, so Connect another account starts afresh instead of
      // restoring it and choosing the same account again.
      if (accounts.signIn) setUsedSignIns((count) => count + 1);
      setFirstConnect(false);
    } else if (returning && rereadOn !== connection.connectedAt) {
      setRereadOn(connection.connectedAt);
    }
  }
  // An uncertain Create whose account the gateway doesn't list now waits for it, reading again on
  // the same rhythm (it keeps that account: the retry sends its plan).
  const attemptWaits = first && attempt !== null && firstChoice === null && canSubmitHere && admin;
  if (attemptWaits && rereadOn !== connection.connectedAt) setRereadOn(connection.connectedAt);
  const rereading =
    first &&
    (firstConnect === true || (firstConnect === false && lastReadFailed) || attemptWaits) &&
    rereadOn !== null &&
    rereadOn === connection.connectedAt &&
    canSubmitHere;
  useEffect(() => {
    if (!rereading) return;
    // Often while the reconnect wait lasts, then now and then for as long as the tiles stay up.
    let timer = setInterval(refresh, FIRST_BOT_REREAD_MS);
    const slow = setTimeout(() => {
      clearInterval(timer);
      timer = setInterval(refresh, FIRST_BOT_REREAD_SLOW_MS);
    }, FIRST_BOT_RECONNECT_WAIT_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(slow);
    };
    // One schedule per returned connection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rereading, rereadOn]);
  const showFirstConnect =
    first &&
    !engine &&
    firstConnect === true &&
    connection.gatewayUrl === gateway &&
    connection.target === target &&
    (connection.gatewayId === null || connection.gatewayId === openedOn) &&
    (admin || connection.status !== "connected");
  const waitingForGateway =
    first &&
    connection.target === target &&
    (showFirstConnect
      ? !canSubmitHere ||
        (returning && !ready && !accountReadFailed) ||
        (rereading && lastReadFailed)
      : connection.status === "reconnecting" ||
        connection.status === "connecting" ||
        connection.status === "error");
  const [waitAttempt, setWaitAttempt] = useState(0);
  const [waitExpired, setWaitExpired] = useState(false);
  const [wasWaiting, setWasWaiting] = useState(waitingForGateway);
  if (wasWaiting !== waitingForGateway) {
    setWasWaiting(waitingForGateway);
    setWaitExpired(false);
  }
  useEffect(() => {
    if (!waitingForGateway) return;
    const timer = setTimeout(() => setWaitExpired(true), FIRST_BOT_RECONNECT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waitingForGateway, waitAttempt]);
  const retryGateway = () => {
    setWaitExpired(false);
    setWaitAttempt((attempt) => attempt + 1);
    if (canSubmitHere) refresh();
    else void bridge.send({ type: "retry" }).catch(() => {});
  };
  const openFirstConnect = () => {
    setConnectReadAt(connection.connectedAt);
    setKnownAtConnect(candidates.map((account) => account.id));
    setRereadOn(null);
    setFirstConnect(true);
  };

  // The gateway's default model names an account: it is chosen at first (section 4).
  const shared = sharedAccounts(accounts);
  const named = firstNewBotAccount(accounts, shared);
  const creation = accounts.creation;
  const name =
    first && creation?.status === "failed" && creation.uncertain
      ? creation.name
      : draft.name.trim() || (first ? "Juniper" : "New bot");
  const gw = defaultRef(accounts);
  const providerOf = (value: string | null) =>
    value === GATEWAY_CHOICE
      ? (gw?.provider ?? null)
      : (accounts.accounts.find((a) => a.id === value)?.provider ?? null);
  const provider = first ? (firstChoice?.account.provider ?? null) : providerOf(draft.account);
  // "View more" for this dialog, and the effort resolved once from the model's row: what Effort
  // shows and what Create sends.
  const list = useModelList(provider ?? "", connection, !first && step === "account");
  const shownEffort = effortFor(rowFor(accounts, provider, draft.model, list), draft.effort);

  // The model chosen at first for an account (section 4); null until its provider's rows arrive.
  const firstFor = (value: string, forProvider: string) =>
    value === GATEWAY_CHOICE && gw ? gw.model : firstModel(accounts, forProvider);

  function choose(value: string) {
    setOnPlan(null);
    const nextProvider = providerOf(value);
    setDraft((was) => {
      const keepModel = nextProvider && providerOf(was.account) === nextProvider ? was.model : null;
      const model = keepModel ?? (nextProvider ? firstFor(value, nextProvider) : null);
      return {
        ...was,
        account: value,
        model,
        effort: nextProvider ? firstEffort(accounts, nextProvider, model, was.effort) : null,
      };
    });
  }

  // An account chosen before its provider's rows arrived gets its first model when they do.
  // A model the person chose is never null, so it is never replaced.
  const lateModel =
    draft.account && provider && !draft.model ? firstFor(draft.account, provider) : null;
  if (lateModel && provider)
    setDraft((was) =>
      was.model === null && was.account === draft.account
        ? {
            ...was,
            model: lateModel,
            effort: firstEffort(accounts, provider, lateModel, was.effort),
          }
        : was,
    );

  // Once, when the accounts arrive and nothing is chosen yet.
  const [autoChosen, setAutoChosen] = useState(false);
  if (!first && !autoChosen && draft.account === null && named) {
    setAutoChosen(true);
    choose(named);
  }

  // A choice counts only while the list as it stands shows it: an account the last read lost,
  // or a list that failed to load, cannot be created on.
  // On the engine, only an account that can answer.
  const listedChoice =
    (!engine && draft.account === GATEWAY_CHOICE) ||
    (accounts.status === "ready" &&
      shared.some(
        (a) => a.id === draft.account && (!engine || engineState(a, engine.computer) === null),
      ));
  const busy = creation?.status === "creating" || creation?.status === "checking";
  const [existingBotError, setExistingBotError] = useState(false);
  const startExistingConversation = async (botId: string) => {
    if (pending.current || !stands()) return;
    pending.current = true;
    setPreparing(true);
    setExistingBotError(false);
    try {
      const { key } = await bridge.invoke({ type: "newMainTask", botId });
      if (stands()) onCreated(botId, key);
    } catch {
      if (stands()) setExistingBotError(true);
    } finally {
      pending.current = false;
      // As Create does: an answer that came while the gateway was away still frees the button.
      if (open.current) setPreparing(false);
    }
  };
  /** The first bot as Create sends it: the account and model first setup chose. */
  const firstSent = (): Draft => ({
    ...draft,
    name,
    account: firstChoice?.account.id ?? null,
    model: firstChoice?.model ?? null,
    effort: provider ? firstEffort(accounts, provider, firstChoice?.model ?? null) : null,
  });
  const create = async () => {
    const sent = first ? firstSent() : { ...draft, effort: shownEffort };
    if (!sent.account || !(first || listedChoice) || !provider || !sent.model || busy) return;
    if (!first && !jobGiven(sent.job)) return;
    // One Create at a time, for this opening of the dialog and the gateway it was opened on.
    if (pending.current) return;
    pending.current = true;
    setPreparing(true);
    setFirstRequestFailed(false);
    setCreateRefused(null);
    try {
      // A picture the person chose must be drawn to be sent; if it can't be, nothing is created.
      const avatar = sent.picture
        ? await pictureFor(sent.picture, previewRef.current?.querySelector("svg"))
        : null;
      // Checked again right before sending: a dialog closed, or a gateway changed, while the
      // picture was drawn sends nothing.
      if (!stands()) return;
      if (sent.picture && !avatar) {
        setPictureFailed(true);
        announce(PICTURE_FAILED);
        return;
      }
      setPictureFailed(false);
      if (first && firstChoice) chooseFirstAccount(firstChoice.account.id);
      announce(first ? "Checking this account…" : "Creating the bot");
      const starters = first && startersShown ? ticked : [];
      if (starters.length === 0) {
        await send(sent, avatar);
        return;
      }
      await drawStarters(starters);
      if (!stands()) return;
      const made = await createFirstAndStarters({
        first: async () => {
          const bot = await send(sent, avatar, false);
          if (bot) beginStarters(bot, sent, name);
          return bot?.botId ?? null;
        },
        starters,
        make: makeOne,
        report: setRow,
        goOn: stands,
      });
      if (made) endStarters(made.botId, made.allAdded);
    } finally {
      pending.current = false;
      if (open.current) setPreparing(false);
    }
  };
  /** The bot once it is made whole; `opens` false leaves its conversation to the starters. */
  const send = async (
    sent: Draft,
    avatar: string | null,
    opens = true,
  ): Promise<CreatedBot | null> => {
    if (!sent.account || !provider || !sent.model) return null;
    try {
      const made = await bridge.invoke({
        type: "createBot",
        name: sent.name.trim(),
        avatar,
        account: sent.account === GATEWAY_CHOICE ? null : sent.account,
        provider,
        model: sent.model,
        effort: sent.effort,
        ...(first ? { verifyAccountModel: true } : { job: cleanJob(sent.job) }),
        // The host refuses it unless this is still the gateway, and the target, it names.
        stamp: { gatewayId: now$.current.gatewayId, target },
      });
      const { botId, missing } = made;
      // An answer for an opening that has gone, from a gateway or connection since replaced, or for
      // a draft changed since, closes, clears and selects nothing.
      if (!stands()) return null;
      if (!first) remember(KEPT, null);
      // The bot exists; what did not land is said here, and finished by its id.
      if (missing.length > 0) {
        announce(`Created ${name}, not finished`);
        return null;
      }
      if (first) remember(FIRST_KEPT, null);
      announce(`Created ${name}`);
      void bridge.send({ type: "dismissBotCreation" }).catch(() => {});
      if (first) {
        if (opens) onCreated(botId);
      }
      // The first message goes on the connection this dialog was read on, or not at all.
      else {
        const ask = setupFor(botId, sent.job, { gatewayId: openedOn, target });
        // On the engine the job is the bot's own instructions already: the ask doesn't repeat it.
        onCreated(botId, undefined, engine && ask ? { ...ask, text: MADE_SETUP_ASK } : ask);
      }
      return made;
    } catch (error) {
      if (stands()) {
        if (first) setFirstRequestFailed(true);
        else if (engine) {
          const said = error instanceof Error ? error.message : String(error);
          // A name another bot has, by the list the app holds, is said under the name, which
          // takes focus on its step. Anything else stays above Create, where it was pressed.
          if (nameTaken(bots, "", sent.name)) {
            setNameRefused(said);
            setStep("look");
          } else setCreateRefused(said);
        }
        announce("Could not create the bot");
      }
      return null;
    }
  };
  // The starters' pictures, drawn from their rows while those are shown.
  const drawStarters = async (ids: readonly StarterBotId[]) => {
    starterPictures.current = {};
    for (const id of ids) {
      const starter = STARTER_BOTS.find((each) => each.id === id)!;
      starterPictures.current[id] = await pictureFor(
        { choice: starter.picture, upload: null },
        startersRef.current?.querySelector(`[data-starter="${id}"] svg`),
      );
    }
  };
  // Each starter on the account, model and effort the first bot's account check left it on (a
  // Finish on another account moves it), else those Create sent. Its rows are shown at once, so
  // their pictures can be drawn.
  const beginStarters = (made: CreatedBot, sent: Draft, botName: string): boolean => {
    const used =
      made.confirmed ??
      (sent.account && provider && sent.model
        ? { account: sent.account, provider, model: sent.model, effort: sent.effort }
        : null);
    if (!used?.account) return false;
    starterUse.current = {
      account: used.account,
      provider: used.provider,
      model: used.model,
      effort: used.effort,
      stamp: { gatewayId: now$.current.gatewayId, target },
    };
    flushSync(() => setMadeFirst({ botId: made.botId, name: botName }));
    setStartersBusy(true);
    announce(`Created ${botName}. Adding the starter bots`);
    return true;
  };
  // The starters ticked before a first bot left to finish, made once its Finish makes it whole.
  const finishStarters = async (made: CreatedBot, botName: string): Promise<boolean> => {
    if (!admin || ticked.length === 0 || !beginStarters(made, firstSent(), botName)) return false;
    pending.current = true;
    try {
      await drawStarters(ticked);
      const done = await createFirstAndStarters({
        first: async () => made.botId,
        starters: ticked,
        make: makeOne,
        report: setRow,
        goOn: stands,
      });
      if (done) endStarters(done.botId, done.allAdded);
    } finally {
      pending.current = false;
    }
    return true;
  };
  const makeOne = async (starter: StarterBot): Promise<StarterRow> => {
    const use = starterUse.current;
    if (!use) return { at: "failed", reason: "Nothing was sent." };
    let avatar = starterPictures.current[starter.id] ?? null;
    if (avatar === null) {
      avatar = await pictureFor(
        { choice: starter.picture, upload: null },
        startersRef.current?.querySelector(`[data-starter="${starter.id}"] svg`),
      );
      starterPictures.current[starter.id] = avatar;
    }
    if (!avatar) return { at: "failed", reason: PICTURE_NOT_DRAWN };
    return makeStarter(bridge, starter, use, avatar);
  };
  const heldRows = withHeldPartial(starterRows, creation);
  const setRow = (id: StarterBotId, row: StarterRow) => {
    rows$.current = { ...rows$.current, [id]: row };
    setStarterRows(rows$.current);
  };
  // Every starter added: the first bot's conversation opens, as it does without starters. One cut
  // short by the connection leaves its unsettled starters to be tried again.
  const endStarters = (botId: string, allAdded: boolean) => {
    if (!open.current) return;
    setStartersBusy(false);
    rows$.current = settleCutShort(ticked, rows$.current);
    setStarterRows(rows$.current);
    if (!stands()) return;
    if (allAdded) onCreated(botId);
    else announce("Some starter bots weren’t added");
  };
  const retryStarter = async (id: StarterBotId) => {
    if (!madeFirst || pending.current || !stands()) return;
    const use = starterUse.current;
    if (!use) return;
    pending.current = true;
    setStartersBusy(true);
    const before = heldRows[id];
    try {
      await tryStarterAgain(id, before, {
        make: makeOne,
        finish: (botId) => finishStarter(bridge, botId, use.stamp),
        report: setRow,
      });
      // Finishing the starter the others waited for makes them, in turn.
      const waiting = ticked.filter((each) => rows$.current[each]?.at === "waiting");
      if (stands() && rows$.current[id]?.at === "added" && waiting.length > 0)
        await createFirstAndStarters({
          first: async () => madeFirst.botId,
          starters: waiting,
          make: makeOne,
          report: setRow,
          goOn: stands,
        });
      // Settles what a dropped connection left unsettled, and opens nothing unless it still stands.
      endStarters(
        madeFirst.botId,
        ticked.every((each) => rows$.current[each]?.at === "added"),
      );
    } finally {
      pending.current = false;
      if (open.current) {
        setStartersBusy(false);
        // A try that threw before its answer: an unfinished starter can still be finished.
        if (rows$.current[id]?.at === "creating")
          setRow(
            id,
            before?.at === "unfinished" ? before : { at: "failed", reason: NOT_CONFIRMED },
          );
      }
    }
  };
  // A create the gateway refused while a bot of the same id is still being removed (#1648): Finish
  // removing asks it to end that removal, once, and then Create runs again for what was chosen.
  // Only while the name is the one refused: another name is another bot, which Create makes.
  const pendingRemoval =
    creation?.status === "failed" && creation.pendingRemoval && creation.name === name
      ? creation.pendingRemoval
      : null;
  const [removal, setRemoval] = useState<
    | { for: string; at: "finishing" }
    | { for: string; at: "again" }
    | { for: string; at: "failed"; error: string }
    | null
  >(null);
  const shownRemoval = removal && removal.for === pendingRemoval ? removal : null;
  const finishRemoval = async () => {
    if (!pendingRemoval || shownRemoval?.at === "finishing" || !stands()) return;
    setRemoval({ for: pendingRemoval, at: "finishing" });
    announce(`Finishing the removal of the earlier ${name}`);
    try {
      const outcome = await bridge.invoke({
        type: "finishBotDelete",
        botId: pendingRemoval,
        stamp: { gatewayId: now$.current.gatewayId, target },
      });
      if (!stands()) return;
      if (outcome.kind === "finished") {
        setRemoval(null);
        await create();
        return;
      }
      if (outcome.kind === "unfinished") {
        setRemoval({ for: pendingRemoval, at: "again" });
        announce(removalAgainLine(name));
        return;
      }
      const error = "message" in outcome ? outcome.message : "Nothing was sent.";
      setRemoval({ for: pendingRemoval, at: "failed", error });
      announce(`Couldn't finish removing it: ${error}`);
    } catch (error) {
      if (!stands()) return;
      const words = error instanceof Error ? error.message : String(error);
      setRemoval({ for: pendingRemoval, at: "failed", error: words });
      announce(`Couldn't finish removing it: ${words}`);
    }
  };
  const partial = creation?.status === "partial" ? creation : null;
  // Beside the first bot only where it is made as it is: not on the plan, and not while a
  // creation is to be finished, checked again or its removal waited on. A Create that failed
  // outright made nothing, so the group stays as it was, and the next Create sends its ticks.
  const startersShown =
    first &&
    madeFirst === null &&
    startersOffered({
      admin,
      here: canSubmitHere,
      ready,
      account: firstChoice !== null && onPlan === null && madeOnPlan === null && !nameIt,
      recovering: partial !== null || attempt !== null || pendingRemoval !== null,
    });
  const finish = async (account?: string) => {
    // Bound as Create is: this opening, on the gateway it was opened on.
    if (!partial?.botId || finishing || !stands()) return;
    setFinishing(true);
    try {
      const made = await bridge.invoke({
        type: "finishBot",
        botId: partial.botId,
        ...(account ? { account } : {}),
        // The host refuses it unless this is still the gateway, and the target, it names.
        stamp: { gatewayId: now$.current.gatewayId, target },
      });
      const { botId, missing } = made;
      if (!stands() || missing.length > 0) return;
      if (first) remember(FIRST_KEPT, null);
      announce(`Created ${partial.name}`);
      // Made on the plan (the engine's record of the creation): whole now, it is moved onto the
      // plan as the Create it finishes would have, and the made bot's card says how that went.
      if (partial.onPlan) {
        // Finish carries the choice made at Create (F-681), never a fresh one: where that no longer
        // holds (another mode or connection since), the host writes nothing for the plan, and the
        // card says the bot isn't on it, with Connect an account to choose again.
        const chosen = onPlan?.shown ?? null;
        let notMoved: string | null = null;
        try {
          if (!chosen) throw new Error(CLAUDE_CODE_ELSEWHERE);
          await bridge.invoke({
            type: "useClaudeCode",
            botId,
            stamp: { gatewayId: now$.current.gatewayId, target },
            shown: chosen,
          });
        } catch (error) {
          notMoved = errorText(error);
        }
        if (stands()) setMadeOnPlan({ botId, notMoved, chosen: chosen?.mode ?? "elsewhere" });
        return;
      }
      void bridge.send({ type: "dismissBotCreation" }).catch(() => {});
      if (!first) onCreated(botId, undefined, setupFor(botId, draft.job, null));
      else if (!(await finishStarters(made, partial.name))) onCreated(botId);
    } catch {
      if (stands()) announce(`Could not finish ${partial.name}`);
    } finally {
      if (open.current) setFinishing(false);
    }
  };

  // Create, with the person's Claude plan chosen as the account (#1657): the bot's name, picture
  // and job as Create sends them, made by the host on a Claude model the gateway lists and then
  // moved onto the plan. Not whole, it is the engine's partial creation, finished by the same
  // Finish as any.
  const createOnPlan = async () => {
    if (busy || pending.current || !onPlan) return;
    if (!first && !jobGiven(draft.job)) return;
    pending.current = true;
    setPreparing(true);
    setPlanError(null);
    try {
      const avatar = draft.picture
        ? await pictureFor(draft.picture, previewRef.current?.querySelector("svg"))
        : null;
      if (!stands()) return;
      if (draft.picture && !avatar) {
        setPictureFailed(true);
        announce(PICTURE_FAILED);
        return;
      }
      setPictureFailed(false);
      announce("Creating the bot");
      const made = await bridge.invoke({
        type: "createClaudeCodeBot",
        name: name.trim(),
        avatar,
        ...(first ? {} : { job: cleanJob(draft.job) }),
        stamp: { gatewayId: now$.current.gatewayId, target },
        shown: onPlan.shown,
      });
      if (!stands()) return;
      if (!first) remember(KEPT, null);
      if (made.missing.length > 0) {
        announce(`Created ${name}, not finished`);
        return;
      }
      if (first) remember(FIRST_KEPT, null);
      setMadeOnPlan({ botId: made.botId, notMoved: made.notMoved, chosen: onPlan.shown.mode });
    } catch (error) {
      if (stands()) {
        setPlanError(errorText(error));
        announce("Could not create the bot");
      }
    } finally {
      pending.current = false;
      if (open.current) setPreparing(false);
    }
  };
  const openMade = (botId: string) => {
    void bridge.send({ type: "dismissBotCreation" }).catch(() => {});
    onCreated(botId);
  };
  /** The plan offered as the account, where none is ready. */
  // Found, the plan comes first on the page, and Connect an account turns quiet beside it.
  const [planFound, setPlanFound] = useState(false);
  const planOffer = (
    placing: Omit<Parameters<typeof ClaudePlanOffer>[0], "target" | "connection" | "announce"> = {},
  ) => (
    <ClaudePlanOffer
      {...placing}
      onFound={setPlanFound}
      target={{
        kind: "choose",
        onChoose: (plan, shown) => {
          setOnPlan({ plan, shown });
          setPlanError(null);
          // Chosen from New bot's own Connect an account: back to the Account step, with it.
          if (first) setFirstConnect(false);
          else setStep("account");
          focusStep();
        },
      }}
      connection={connection}
      announce={announce}
    />
  );
  /** The plan as the chosen account, before Create. */
  const planChosen = onPlan && (
    <ul className="b-choices" data-testid="claude-plan-chosen">
      <li>
        <div className="b-choice" role="radio" aria-checked="true">
          <span className="b-choice-text">
            <span className="b-choice-title">{CLAUDE_PLAN_WORDS.planChosen(onPlan.plan)}</span>
            <span className="b-choice-sub b-wrap">
              {onPlan.shown.mode === "elsewhere"
                ? CLAUDE_PLAN_WORDS.elsewhere.chosenLine
                : CLAUDE_PLAN_WORDS.planChosenLine}
            </span>
          </span>
          <CheckIcon className="b-tick" />
        </div>
      </li>
    </ul>
  );
  const planFailed = planError !== null && (
    <Note tone="danger" testId="create-failed">
      <p role="alert">{planError}</p>
    </Note>
  );
  /** The bot made on the plan: what the host says of it, from its own list. */
  const madeCard = madeOnPlan && (
    <PlanMadeCard
      botId={madeOnPlan.botId}
      name={name}
      chosen={madeOnPlan.chosen}
      notMoved={madeOnPlan.notMoved}
      connection={connection}
      announce={announce}
      onMessage={() => openMade(madeOnPlan.botId)}
      // Off the plan: the app's own next steps for the bot made here, its Connect page or Delete.
      onConnect={() => {
        openMade(madeOnPlan.botId);
        requestBotSettings(madeOnPlan.botId, "connect");
      }}
      onDelete={
        onDeleteBot
          ? () => onDeleteBot({ id: madeOnPlan.botId, name: name.trim(), isDefault: false })
          : null
      }
    />
  );

  let head: ReactNode;
  let body: ReactNode;
  let foot: ReactNode;
  const close = (
    <button
      type="button"
      className="icon-button b-close"
      aria-label="Close"
      title="Close (Esc)"
      onClick={onClose}
    >
      <CloseIcon />
    </button>
  );
  const back = (label: string, to: () => void) => (
    <button type="button" className="icon-button b-back" aria-label={label} onClick={to}>
      <BackIcon />
    </button>
  );

  if (first && madeFirst !== null) {
    // The first bot is made: each starter ticked is added in turn, then its conversation opens.
    head = (
      <header className="b-head">
        <h2 id="create-title" tabIndex={-1}>
          Make your first bot
        </h2>
        {close}
      </header>
    );
    body = (
      <>
        <p className="b-hint" data-testid="first-made">
          {madeFirst.name} is ready.
        </p>
        <StarterGroup
          ticked={ticked}
          rows={heldRows}
          disabled
          onTick={() => {}}
          onRetry={(id) => void retryStarter(id)}
          groupRef={startersRef}
        />
      </>
    );
    foot = (
      <button
        type="button"
        className="button"
        data-variant="primary"
        data-size="lg"
        disabled={startersBusy || !canSubmitHere}
        onClick={() => {
          if (stands()) onCreated(madeFirst.botId);
        }}
        data-testid="create"
      >
        {startersBusy ? "Adding starter bots…" : `Open ${madeFirst.name}`}
      </button>
    );
  } else if (first && !showFirstConnect) {
    // A read under way after a failed one keeps the failure shown while it loads.
    const failed = accountReadFailed || (rereading && lastReadFailed && !ready);
    const signedInAccount = accounts.accounts.find((account) => account.id === signedIn);
    const legacyCheck =
      partial?.missing.includes("account-model") && !partial.missing.includes("task");
    const checking = creation?.accountCheck === "checking";
    // About the account Create would use now, even when setup found it rather than kept it.
    const problem =
      creation?.status === "failed" &&
      creation.accountChecked === (firstChoice?.account.id ?? signedIn)
        ? creation.accountCheck
        : null;
    // Finish after a check left to it. The account the catalogue refused (`accountChecked`) needs
    // another, which the person names in the list; after a read that didn't complete, Finish
    // checks the same account again. Either way only an account the person named is sent, never
    // one the sheet came to by itself.
    const refused = legacyCheck ? (partial?.accountChecked ?? null) : null;
    const named = signedIn !== null && firstChoice !== null ? signedIn : null;
    const replacement = refused !== null && named !== null && named !== refused;
    const canRecover = legacyCheck || problem === "unusable" || problem === "unchecked";
    // Every saved account with a model to choose from, not a toggle between two: a usable third
    // account stays in reach after the first two fail.
    // It stays while the failed check stands, so choosing another account keeps the list (and focus).
    const checkFailed =
      creation?.status === "failed" &&
      (creation.accountCheck === "unusable" || creation.accountCheck === "unchecked");
    // One Account list: the one that asks the person to name an account gives way to a partial
    // creation's note below, so this one is left out only where that list is really shown.
    const choices =
      !(nameIt && !partial) &&
      (legacyCheck || checkFailed) &&
      candidates.some((account) => account.id !== signedIn) &&
      ready &&
      canSubmitHere &&
      admin &&
      !busy &&
      !preparing;
    const retry = (
      <button type="button" className="button" onClick={refresh}>
        Try again
      </button>
    );
    head = (
      <header className="b-head">
        <h2 id="create-title" tabIndex={-1}>
          Make your first bot
        </h2>
        {close}
      </header>
    );
    const nameField = (
      <label className="b-field">
        Name
        <input
          className="input"
          autoComplete="off"
          maxLength={40}
          placeholder="Juniper"
          value={creation?.uncertain ? creation.name : draft.name}
          disabled={busy || preparing || creation?.uncertain}
          onChange={(event) => setDraft((was) => ({ ...was, name: event.target.value }))}
        />
      </label>
    );
    body = (
      <>
        {madeOnPlan ? (
          madeCard
        ) : partial ? (
          <Note tone="warn" testId="create-partial">
            <p>
              {refused !== null && !replacement
                ? `${partial.name} was created. Clawtrate couldn’t confirm a model for this account. Choose another account to finish setup.`
                : `${partial.name} was created. Choose Finish to complete its setup.`}
            </p>
          </Note>
        ) : !canSubmitHere || !admin ? (
          engine ? (
            engineWait(cantMake)
          ) : (
            <p role="status">
              {waitingForGateway && waitExpired
                ? "Your gateway hasn’t reconnected. Try again to finish setup."
                : connection.status !== "connected" && connection.target === target
                  ? "Waiting for your gateway to reconnect. Setup will continue when it returns."
                  : "Reconnect to this gateway with full control to finish setting up."}
            </p>
          )
        ) : failed ? (
          !engine && (
            <Note tone="warn">
              <p>Couldn’t load this gateway’s accounts and models.</p>
              {retry}
            </Note>
          )
        ) : !ready ? (
          engine ? (
            engineWait("looking")
          ) : (
            <p role="status">Checking which models your gateway can use…</p>
          )
        ) : engine ? (
          // Every account, one that can't answer saying why: the person chooses among the others.
          <>
            {nameField}
            <AccountChoices
              label="Account"
              list={sharedAccounts(accounts)}
              accounts={accounts}
              bots={bots}
              chosen={firstChoice?.account.id ?? signedIn}
              onChoose={chooseFirstAccount}
              disabled={busy || preparing || creation?.uncertain === true}
              gatewayLine=""
              now={now}
              engine={engine}
            />
            {startersShown && (
              <StarterGroup
                ticked={ticked}
                rows={null}
                disabled={busy || preparing}
                onTick={(id, on) => {
                  const next = withStarter(ticked, id, on);
                  setTicked(next);
                  keepFirstDraft(draft.name, signedIn, unsureNow, next);
                }}
                onRetry={() => {}}
                groupRef={startersRef}
              />
            )}
          </>
        ) : nameIt ? (
          <label className="b-field">
            Account
            <select
              className="input"
              value=""
              onChange={(event) => chooseFirstAccount(event.target.value)}
            >
              <option value="" disabled>
                Choose an account
              </option>
              {candidates.map((account) => (
                <option key={account.id} value={account.id}>
                  {accountName(account, accounts)}
                </option>
              ))}
            </select>
          </label>
        ) : onPlan ? (
          <>
            {nameField}
            {planChosen}
          </>
        ) : firstChoice ? (
          <>
            {nameField}
            <p className="b-hint">
              Uses{" "}
              {foundForThem ||
              attempt !== null ||
              accounts.accounts.filter(
                (account) => account.provider === firstChoice.account.provider,
              ).length > 1
                ? accountName(firstChoice.account, accounts)
                : providerName(firstChoice.account.provider)}
              . <InfoTip id="first-bot-account-check" about="checking this account" />
            </p>
            <InfoCard id="first-bot-account-check">
              When you press Create bot, Clawtrate asks your gateway to send one short test message
              through this account to check that it can run the model. It is a real request: your
              provider may bill it or count it against your account’s allowance, and a failed test
              can be noted on the account.
            </InfoCard>
            {startersShown && (
              <StarterGroup
                ticked={ticked}
                rows={null}
                disabled={busy || preparing}
                onTick={(id, on) => {
                  const next = withStarter(ticked, id, on);
                  setTicked(next);
                  keepFirstDraft(draft.name, signedIn, unsureNow, next);
                }}
                onRetry={() => {}}
                groupRef={startersRef}
              />
            )}
          </>
        ) : planFound && !keptAccount && attempt === null && !signedInAccount ? null : (
          <Note tone="warn">
            <p>
              {keptAccount && !accounts.mainShared
                ? "This gateway keeps the sign-in for its own bot. You can use it with that bot."
                : attempt !== null
                  ? "Your gateway doesn’t list the account this bot was being created with right now. Clawtrate checks again by itself."
                  : signedInAccount
                    ? `Your gateway has no ${providerName(signedInAccount.provider)} model this bot can use. Connect another account.`
                    : "No account is ready to use. Connect an account to continue."}
            </p>
          </Note>
        )}
        {!engine &&
          !partial &&
          !onPlan &&
          !madeOnPlan &&
          ready &&
          canSubmitHere &&
          admin &&
          !firstChoice &&
          !nameIt &&
          planOffer()}
        {!madeOnPlan && planFailed}
        {checking && <p role="status">Checking this account…</p>}
        {(problem === "unusable" || problem === "unchecked") && (
          <Note tone="warn" testId="first-account-check">
            <p>
              {problem === "unusable"
                ? "This account can’t run a model here."
                : "Clawtrate couldn’t check this account."}
            </p>
          </Note>
        )}
        {choices && (
          <label className="b-field">
            Account
            <select
              className="input"
              value={signedIn ?? ""}
              onChange={(event) => chooseFirstAccount(event.target.value)}
            >
              {signedIn === null && (
                <option value="" disabled>
                  Choose an account
                </option>
              )}
              {candidates.map((account) => (
                <option key={account.id} value={account.id}>
                  {accountName(account, accounts)}
                </option>
              ))}
            </select>
          </label>
        )}
        {creation?.status === "failed" && !creation.accountCheck && (
          <Note tone="danger" testId="create-failed">
            <p>
              {creation.uncertain
                ? "The gateway didn’t confirm whether it made your bot. Create bot checks before trying again."
                : "The gateway couldn’t create your bot. Try again or connect another account."}
            </p>
          </Note>
        )}
        {firstRequestFailed && !creation && (
          <Note tone="danger">
            <p>
              Clawtrate couldn’t confirm that the bot was created. Check the bot list before trying
              again.
            </p>
          </Note>
        )}
        {existingBotError && <p role="alert">Couldn’t open a conversation. Try again.</p>}
      </>
    );
    // On the engine, Create stands where an account is to be chosen, off until one that can
    // answer is: the line under it says why.
    const engineCreate = engine !== null && ready && canSubmitHere && admin;
    const engineLine = engineCreate
      ? engineCreateLine(
          firstChoice?.account ?? accounts.accounts.find((each) => each.id === signedIn) ?? null,
          candidates.length > 0,
          engine.computer,
        )
      : null;
    // The bot made on the plan: its card ends the sheet, with no empty foot under it.
    foot = madeOnPlan ? null : (
      <>
        {waitingForGateway && waitExpired && (
          <button type="button" className="button" onClick={retryGateway}>
            Try again
          </button>
        )}
        {partial && (refused === null || replacement) && (
          <button
            type="button"
            className="button"
            data-variant="primary"
            disabled={!canSubmitHere || !admin || finishing}
            onClick={() => void finish(legacyCheck ? (named ?? undefined) : undefined)}
          >
            {finishing ? "Finishing…" : `Finish ${partial.name}`}
          </button>
        )}
        {!partial &&
          !firstChoice &&
          keptAccount?.keptBy &&
          !accounts.mainShared &&
          canSubmitHere &&
          admin && (
            <button
              type="button"
              className="button"
              disabled={preparing}
              onClick={() => void startExistingConversation(keptAccount.keptBy!)}
            >
              Start a conversation with this bot
            </button>
          )}
        {!madeOnPlan &&
          !partial &&
          (onPlan || (firstChoice && problem !== "unusable") || engineCreate) && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-size="lg"
              // Refused while a bot of the same id is still being removed: Finish removing and
              // create is the press that can help.
              disabled={
                busy ||
                preparing ||
                !canSubmitHere ||
                !admin ||
                pendingRemoval !== null ||
                (engineCreate && !firstChoice)
              }
              onClick={() => void (onPlan ? createOnPlan() : create())}
              data-testid="create"
            >
              {checking
                ? "Checking…"
                : busy || preparing
                  ? "Creating…"
                  : problem === "unchecked" && !onPlan && !(startersShown && ticked.length > 0)
                    ? "Try again"
                    : createLabel(startersShown ? ticked.length : 0)}
            </button>
          )}
        {engineLine && !partial && !busy && !preparing && (
          <p className="b-hint" role="status" style={{ textAlign: "center", margin: 0 }}>
            {engineLine}
          </p>
        )}
        {!engine &&
          ready &&
          !madeOnPlan &&
          canSubmitHere &&
          admin &&
          !busy &&
          !preparing &&
          attempt === null &&
          (canRecover ||
            (!partial &&
              (!firstChoice || (creation?.status === "failed" && !creation.uncertain)))) && (
            <button
              type="button"
              className="button"
              // Filled where Create isn't offered beside it: the account chosen can't run a model.
              data-variant={
                (firstChoice && problem !== "unusable") || onPlan || planFound ? "quiet" : "primary"
              }
              onClick={() => {
                if (!partial) void bridge.send({ type: "dismissBotCreation" }).catch(() => {});
                openFirstConnect();
              }}
            >
              {signedIn || firstChoice ? "Connect another account" : "Connect an account"}
            </button>
          )}
      </>
    );
  } else if (!first && step === "look") {
    head = (
      <header className="b-head">
        <h2 id="create-title" tabIndex={-1}>
          New bot
        </h2>
        {close}
      </header>
    );
    body = (
      <>
        <PicturePreview draft={shown} label={`${name}'s picture`} previewRef={previewRef} />
        <label className="visually-hidden" htmlFor="b-name">
          Name
        </label>
        <input
          className="input b-name"
          id="b-name"
          data-b-focus=""
          autoComplete="off"
          maxLength={40}
          placeholder="Name"
          value={draft.name}
          aria-invalid={nameRefused ? true : undefined}
          data-refused={nameRefused ? "" : undefined}
          aria-describedby={nameRefused ? "b-name-error" : undefined}
          onChange={(event) => {
            setDraft((was) => ({ ...was, name: event.target.value }));
            setNameRefused(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              // On to the job while it's empty; else on, but not while a picture is being read.
              if (!jobGiven(draft.job)) jobRef.current?.focus();
              else toAccount();
            }
          }}
        />
        {nameRefused && (
          <p className="b-field-error" id="b-name-error" role="alert">
            {nameRefused}
          </p>
        )}
        <label className="b-label b-job-label" htmlFor="b-job">
          {JOB_PROMPT}
        </label>
        <textarea
          ref={jobRef}
          className="input b-job"
          id="b-job"
          rows={2}
          maxLength={MAX_BOT_JOB_CHARS}
          placeholder={JOB_EXAMPLE}
          value={draft.job}
          aria-invalid={jobMissing && !jobGiven(draft.job) ? true : undefined}
          aria-describedby={jobMissing && !jobGiven(draft.job) ? "b-job-error" : undefined}
          onChange={(event) => setDraft((was) => ({ ...was, job: event.target.value }))}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              toAccount();
            }
          }}
        />
        {jobMissing && !jobGiven(draft.job) && (
          <p className="b-field-error" id="b-job-error" role="alert">
            {NEEDS_A_JOB}
          </p>
        )}
        <AvatarPicker
          draft={shown}
          onChange={(picture) => setDraft((was) => ({ ...was, picture }))}
          onBusy={setPictureBusy}
        />
      </>
    );
    foot = (
      <button
        type="button"
        className="button"
        data-variant="primary"
        data-size="lg"
        disabled={pictureBusy || nameRefused !== null}
        onClick={toAccount}
      >
        {pictureBusy ? "Reading the picture…" : "Next"}
      </button>
    );
  } else if (!first && step === "account" && madeCard) {
    // The bot made on the plan: the host's card for it is the whole sheet.
    head = (
      <header className="b-head">
        <h2 id="create-title" tabIndex={-1}>
          {name}
        </h2>
        {close}
      </header>
    );
    body = madeCard;
    foot = null;
  } else if (!first && step === "account") {
    head = (
      <header className="b-head">
        {back("Back to the picture", () => setStep("look"))}
        <h2 id="create-title" tabIndex={-1}>
          Account
        </h2>
        {close}
      </header>
    );
    const loading = accounts.status === "loading" || accounts.status === "idle";
    const failed = accounts.status === "error";
    const line = gatewayLine(accounts, gw?.provider ?? null, gw?.model ?? null, null);
    // On the engine, why Create is off for want of an account that can answer.
    const chosenAccount = shared.find((each) => each.id === draft.account) ?? null;
    const engineLine =
      engine &&
      !loading &&
      !failed &&
      shared.length > 0 &&
      (draft.account === null || chosenAccount !== null)
        ? engineCreateLine(
            chosenAccount,
            shared.some((each) => engineState(each, engine.computer) === null),
            engine.computer,
          )
        : null;
    const who = provider ? providerName(provider) : null;
    // On the engine, an agent that listed its models offers them as a gateway's are.
    const listed = engine !== null && provider !== null && modelsOf(accounts, provider).length > 1;
    // "No accounts yet", or, beside the plan found first, only a quiet Connect an account: one
    // element whichever, its button in one place, so a check that answers while it has focus
    // changes only its look.
    const noAccounts = (found: boolean) => (
      <div className={found ? "b-actions" : "work-empty"} data-testid="no-accounts">
        {!found && (
          <span className="empty-mark">
            <LockIcon />
          </span>
        )}
        {!found && <h4>No accounts yet</h4>}
        {!found && (
          <p>
            {engine
              ? `To run ${name}, set up Claude Code or Codex on ${engine.computer}.`
              : `Sign in with a subscription you already have, and ${name} runs on it.`}
          </p>
        )}
        {engine && canSetUp && (
          <div style={{ marginTop: 12 }}>
            <button
              type="button"
              className="button"
              data-variant="primary"
              onClick={() => {
                if (requestAgentsPage(null, "new-bot")) onClose();
              }}
            >
              Set up
            </button>
          </div>
        )}
        {!engine && admin && (
          <div style={found ? undefined : { marginTop: 12 }}>
            <button
              type="button"
              className="button"
              data-variant={found ? "quiet" : "primary"}
              onClick={() => setStep("connect")}
            >
              Connect an account
            </button>
          </div>
        )}
      </div>
    );
    body = (
      <>
        <PicturePreview draft={shown} label={null} previewRef={previewRef} small />
        {pictureFailed && (
          <div className="b-upload">
            <p className="b-field-error" role="alert">
              {PICTURE_FAILED}
            </p>
            <button
              type="button"
              className="button"
              data-variant="quiet"
              data-size="sm"
              onClick={() => {
                // The bot then gets the Clawling its id gives; the name and account stay.
                setDraft((was) => ({ ...was, picture: null }));
                setPictureFailed(false);
              }}
            >
              Use the default picture
            </button>
          </div>
        )}
        <p className="b-lead">
          Choose the account {name} runs on.{!engine && " The sign-in stays on your gateway."}
        </p>
        {loading && (
          <div aria-busy="true" aria-label="Loading accounts" data-testid="accounts-loading">
            <div className="skeleton" style={{ height: 58, width: "100%" }} />
            <div className="skeleton" style={{ height: 58, width: "100%" }} />
            <div className="skeleton" style={{ height: 58, width: "100%" }} />
          </div>
        )}
        {failed && !engine && (
          <Note tone="danger">
            <p>
              <b>Couldn't load the gateway's accounts.</b>
            </p>
            <div className="b-actions">
              <button
                type="button"
                className="button"
                data-size="sm"
                onClick={() => void bridge.send({ type: "refreshAccounts" })}
              >
                Try again
              </button>
            </div>
          </Note>
        )}
        {!loading &&
          !failed &&
          shared.length === 0 &&
          !onPlan &&
          (partial || engine
            ? noAccounts(false)
            : planOffer({
                instead: noAccounts(planFound),
                whenFound: admin && noAccounts(planFound),
              }))}
        {onPlan && planChosen}
        {planFailed}
        <AccountChoices
          label="Accounts"
          list={loading || failed ? [] : shared}
          accounts={accounts}
          bots={bots}
          chosen={draft.account}
          onChoose={choose}
          disabled={!admin}
          gatewayLine={line}
          now={now}
          engine={engine}
        />
        {!engine && !loading && !failed && shared.length > 0 && (
          <ul className="b-choices" style={{ marginTop: 12 }}>
            <li>
              <button
                type="button"
                className="b-choice"
                data-kind="add"
                disabled={!admin}
                aria-disabled={!admin || undefined}
                onClick={() => setStep("connect")}
              >
                <PlusIcon />
                <span className="b-choice-text">
                  <span className="b-choice-title">Connect another account</span>
                </span>
              </button>
            </li>
          </ul>
        )}
        {draft.account !== null && draft.account === defaultAccount(accounts) && (
          <p className="b-hint">Chosen because the gateway's default model names it.</p>
        )}
        {provider && who && engine && !listed && (
          // The one model an account has on the engine, in words: nothing to open.
          <>
            <h4 className="b-group">Model</h4>
            <p className="b-model-plain" data-testid="model-plain">
              {modelsOf(accounts, provider).find((m) => m.id === draft.model)?.name ?? draft.model}
            </p>
          </>
        )}
        {provider && who && (!engine || listed) && (
          <>
            <h4 className="b-group">Model</h4>
            <ModelPair
              accounts={accounts}
              provider={provider}
              anyAccount={draft.account === GATEWAY_CHOICE}
              update={connection.openclawUpdate}
              announce={announce}
              model={draft.model}
              list={list}
              effort={shownEffort}
              disabled={!admin}
              onModel={(model, row) =>
                setDraft((was) => ({ ...was, model, effort: effortFor(row, was.effort) }))
              }
              onEffort={(effort) => setDraft((was) => ({ ...was, effort }))}
            />
            {!engine && (
              <p className="b-hint">
                {who}'s models, as the gateway lists them. Which ones{" "}
                {draft.account === GATEWAY_CHOICE ? "an account" : "this account"} may use is {who}
                's decision. Change either later in {name}'s settings.
              </p>
            )}
          </>
        )}
      </>
    );
    foot = granted ? (
      <GrantedBar />
    ) : !admin ? (
      engine ? (
        engineWait(cantMake)
      ) : (
        <AdminBar
          connection={connection}
          info={info}
          need="Creating a bot changes the gateway's settings, which needs admin access. What you chose stays here while you ask."
        />
      )
    ) : (
      <>
        {creation?.status === "failed" && pendingRemoval !== null && (
          <Note tone="warn" testId="create-removal-pending">
            {shownRemoval?.at === "again" ? (
              <p>{removalAgainLine(name)}</p>
            ) : (
              <>
                <p>
                  <b>{removalPendingLead(name)}</b> {removalPendingLine(name)}
                </p>
                {shownRemoval?.at === "failed" && (
                  <p>Couldn&apos;t finish removing it: {shownRemoval.error}</p>
                )}
                <div className="b-actions">
                  <button
                    type="button"
                    className="button"
                    data-variant="primary"
                    data-size="sm"
                    disabled={!canSubmitHere || shownRemoval?.at === "finishing" || busy}
                    onClick={() => void finishRemoval()}
                  >
                    {FINISH_AND_CREATE}
                  </button>
                </div>
              </>
            )}
          </Note>
        )}
        {creation?.status === "failed" && !creation.pendingRemoval && (
          <Note tone="danger" testId="create-failed">
            <p>
              <b>Could not create the bot.</b>{" "}
              {creation.uncertain ? creation.error : "Please try again."}
            </p>
          </Note>
        )}
        {partial && (
          <Note tone="warn" testId="create-partial">
            <p>
              <b>{partial.name} exists, and isn't finished.</b> {partial.error}
            </p>
            <div className="b-actions">
              <button
                type="button"
                className="button"
                data-variant="primary"
                data-size="sm"
                disabled={!canSubmitHere || finishing}
                onClick={() => void finish()}
              >
                Finish {partial.name}
              </button>
              {/* A bot the gateway's list doesn't show yet can't be opened. One whose first-run
                  questions are still on isn't opened as it is: that would drop the Finish that
                  turns them off, and its first reply would ask for a name and a picture. */}
              {!partial.missing.includes("listed") && !partial.missing.includes("identity") && (
                <button
                  type="button"
                  className="button"
                  data-variant="quiet"
                  data-size="sm"
                  onClick={() => {
                    void bridge.send({ type: "dismissBotCreation" }).catch(() => {});
                    onCreated(partial.botId!, undefined, setupFor(partial.botId!, draft.job, null));
                  }}
                >
                  Open {partial.name} as it is
                </button>
              )}
            </div>
          </Note>
        )}
        {createRefused && !busy && !preparing && (
          <Note tone="danger" testId="create-not-sent">
            <p>
              Couldn&apos;t create {name}. {createRefused}
            </p>
          </Note>
        )}
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="lg"
          disabled={
            busy ||
            preparing ||
            partial !== null ||
            pendingRemoval !== null ||
            (!onPlan && (!draft.account || !listedChoice || !draft.model)) ||
            !jobGiven(draft.job) ||
            !canSubmitHere
          }
          onClick={() => void (onPlan ? createOnPlan() : create())}
          data-testid="create"
        >
          {/* On the plan nothing is sent to the bot to set it up: the plain Create. */}
          {busy || preparing ? "Creating…" : onPlan ? "Create bot" : CREATE_AND_SET_UP}
        </button>
        {engineLine && !busy && (
          <p className="b-hint" role="status" style={{ textAlign: "center", margin: 0 }}>
            {engineLine}
          </p>
        )}
        {!canSubmitHere && engine && engineWait("reconnecting")}
        {!canSubmitHere && !engine && (
          <p className="b-hint" role="status" style={{ textAlign: "center", margin: 0 }}>
            {connection.gatewayUrl !== gateway ||
            (connection.status === "connected" && connection.gatewayId !== null)
              ? "Reopen New bot to use this gateway. Your draft is kept."
              : "Waiting for the gateway to say which gateway it is."}
          </p>
        )}
        {!engine && !draft.account && !onPlan && !busy && (
          <p className="b-hint" style={{ textAlign: "center", margin: 0 }}>
            Choose an account, or let the gateway choose.
          </p>
        )}
        {!engine && draft.account && !listedChoice && !busy && (
          <p
            className="b-hint"
            role="status"
            style={{ textAlign: "center", margin: 0 }}
            data-testid="choice-gone"
          >
            {accounts.status === "ready"
              ? "The account chosen is no longer on the gateway. Choose another, or let the gateway choose."
              : "The gateway's accounts aren't loaded, so the account chosen can't be used. Try again, or let the gateway choose."}
          </p>
        )}
        {creation?.status === "checking" && (
          <p className="b-hint" role="status" style={{ textAlign: "center", margin: 0 }}>
            Checking whether {name} was created…
          </p>
        )}
        {creation?.status === "creating" && creation.slow && (
          <p className="b-hint" role="status" style={{ textAlign: "center", margin: 0 }}>
            Still creating. What you entered is kept.
          </p>
        )}
      </>
    );
  } else {
    return (
      <Dialog kind="create" labelledBy="create-title" onClose={onClose} testId="new-bot">
        <Connect
          from="create"
          draftName={draft.name.trim() || null}
          forBot={null}
          accounts={accounts}
          bots={bots}
          connection={connection}
          info={info}
          announce={announce}
          skipLabel={first}
          waitingForGateway={waitingForGateway}
          {...(first && waitExpired ? { onRetryGateway: retryGateway } : {})}
          {...(first
            ? {
                ownSignIn,
                onBegin: beginOwnSignIn,
              }
            : {})}
          onDone={(account) => {
            if (first) {
              if (account) chooseFirstAccount(account);
              setFoundForThem(false);
              setFirstConnect(false);
              focusStep();
              return;
            }
            if (account && accounts.accounts.some((a) => a.id === account && a.keptBy === null))
              choose(account);
            setStep("account");
          }}
          onLeave={first ? onClose : () => setStep("account")}
        >
          {(view) => (
            <div className="b-sheet">
              <header className="b-head">
                {view.onBack !== onClose && back(view.backLabel, view.onBack)}
                <h2 id="create-title" tabIndex={-1}>
                  {view.title}
                </h2>
                {close}
              </header>
              <div className="b-body">
                {/* The person's Claude plan: first when found, else Claude's tile among the plans
                    (#1657); in New bot, not for a bot already half made; not on the engine. */}
                {!engine && view.top && (first || !partial)
                  ? planOffer({ before: view.body })
                  : view.body}
              </div>
              {view.foot && <footer className="b-foot">{view.foot}</footer>}
              {announcer}
            </div>
          )}
        </Connect>
      </Dialog>
    );
  }

  return (
    <Dialog kind="create" labelledBy="create-title" onClose={onClose} testId="new-bot">
      <div className="b-sheet">
        {head}
        <div className="b-body">{body}</div>
        {foot && <footer className="b-foot">{foot}</footer>}
        {announcer}
      </div>
    </Dialog>
  );
}
