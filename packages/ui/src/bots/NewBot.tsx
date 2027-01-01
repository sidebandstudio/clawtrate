// New bot (bots.md sections 3 and 4): the picture, the name and what it is for, then the
// Runs on step, then Create. What was entered is kept until the app quits, its words past that,
// through a request for access; Create clears it. First-bot setup names the bot, takes what it is
// for if the person gives it, and chooses its subscription in one step, with the starter bots
// beside it.

import type {
  Bot,
  ClawtrateState,
  ConnectionState,
  CreatedBot,
  CatalogModel,
  EngineAgentKind,
  GatewayAccount,
  HostInfo,
  ReadStamp,
  ProjectFolder,
} from "@clawtrate/core";
import {
  DEFAULT_MODEL,
  cleanJob,
  firstChoice,
  isProposalRefused,
  randomId,
  MADE_THEN_REMOVED,
  jobProblem,
  nameTaken,
  newNameProblem,
  STARTER_BOTS,
  waitsForMark,
  withModelsOf,
  type StarterBot,
  type StarterBotId,
} from "@clawtrate/core";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { composing } from "../held-keys.ts";
import { useBridge } from "../bridge.tsx";
import { runsComputer } from "../access.ts";
import { DISCARD_WORDS } from "../kept-sheets.ts";
import { sameShown } from "../stamp.ts";
import { holdWords } from "../unsent-here.ts";
import { BackIcon, CloseIcon, LockIcon } from "../icons.tsx";
import { AccountChoices } from "./AccountChoices.tsx";
import { AvatarPicker, PicturePreview, pictureFor, type PictureDraft } from "./AvatarPicker.tsx";
import { chooseJob, JOB_IDEAS, type JobDrafts } from "./job-ideas.ts";
import { DECIDES_WORDS, decidesItself } from "./decides-itself.ts";
import { DecidesItselfRow } from "./DecidesItself.tsx";
import { Confirm, Dialog } from "./Dialog.tsx";
import { useFindAccounts } from "./FoundAccounts.tsx";
import { Note, Select, useAnnouncer, Wait } from "./parts.tsx";
import { homeInside } from "../computer-title.ts";
import { restarts } from "../engine-update.ts";
import { homeLabel } from "../format.ts";
import { OTHER_WORDS } from "../OtherComputer.tsx";
import { systemName } from "../help-prompt.ts";
import { ModelPair, modelMenu, rowFor, useModelList } from "./ModelPair.tsx";
import "../appearance/appearance.css";
import { projectKey, recall, remember } from "./memory.ts";
import { requestProvidersPage } from "./providers-page.ts";
import { isAgentsOwn, providerName } from "./runs-on-words.ts";
import { makesBots } from "../whose.ts";
import { requestAgentsPage } from "../setup/agents-page.ts";
import { FIRST_RUN_WORDS } from "../setup/first-run-words.ts";
import { OWN_MARK_WORDS } from "../setup/own-mark-words.ts";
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
  type StarterRow,
  type StarterUse,
  withStarter,
} from "./starters.tsx";
import { starterNamed } from "./starter-make.ts";
import { endForm, isBlank, pressForm, saveForm, takeForm, type BotForm } from "./bot-forms.ts";
import { JOB_EXAMPLE, jobGiven, JOB_PROMPT, type SetupAsk } from "./setup-ask.ts";
import {
  choiceGoneWords,
  COST_CHANGED,
  costChanged,
  costChangedWords,
  NOT_CHECKED,
  createCommand,
  DRAFT as KEPT,
  firstDraft,
  type CreateChoices,
  CREATE,
  askLabel,
  CREATE_AND_ASK,
  CREATE_ONLY,
  createRefusedWords,
  requestGiven,
  unconfirmedWords,
  type SuggestedBot,
} from "./first-request.ts";
import {
  answeredAway,
  attemptAfter,
  attemptDone,
  attemptFor,
  attemptHeld,
  attemptStands,
  canFinish,
  choicesUsable,
  comesDue,
  endLost,
  connectionKey,
  createGoing,
  createsVersion,
  createWaits,
  holdCreate,
  isSuggested,
  suggestionChanged,
  suggestionsHeld,
  formMade,
  firstRequestAsk,
  keptAttempt,
  listedSince,
  madeAlready,
  madeAway,
  onCreates,
  openedDraft,
  unsentDraft,
  type UnsentDraft,
} from "./first-request-window.ts";
import { AgentUpdate, isReady } from "../setup/FirstRun.tsx";
import {
  forgetStarters,
  keepStarters,
  starterId,
  starterLeft,
  type StarterPlan,
} from "./starter-recovery.ts";
import { FromFolder } from "./FromFolder.tsx";
import { FirstRequestField } from "./FirstRequestField.tsx";
import { asksNotYetFact } from "@clawtrate/engine/ask-words";
import { AskFirstChoice } from "./AskFirstChoice.tsx";
import { notYetOn } from "./asks-not-yet.ts";
import { EnableFreeModels, waitsForFreeModels } from "./FreeModels.tsx";
import { modelWords } from "./BotsModel.tsx";
import { LookAgain } from "./LookAgain.tsx";
import { usePlanStops } from "./plan-stops.ts";
import { agentWord } from "./works-on-words.ts";
import { changedSince, reviewedStart, typedModel } from "./reviewed-start.ts";
import {
  accountsForNewBot,
  awaitsLook,
  cantAskLine,
  effortFor,
  engineCreateLine,
  engineWaitLine,
  askFirstLine,
  FIRST_BOT_NAME,
  FIRST_BOT_RECONNECT_WAIT_MS,
  firstEffort,
  firstBotModel,
  firstBotStart,
  openCodeGoesTo,
  firstModel,
  goneLine,
  mayAnswer,
  modelsOf,
  NEW_BOT_ASKS,
  newBotState,
  startingPlan,
  todayNote,
  ASK_FIRST_CHOICES,
  FIRST_PERMISSION,
  worksFreeLine,
  stillLooking,
} from "./words.ts";
import { useUsedUpClock } from "./used-up-clock.ts";

/** The chosen model's note over Create, which describes the model's select. */
const NOTE_ID = "b-model-note";

type Picked = {
  provider: string;
  model: string;
  effort: string | null;
  typed?: boolean;
  /** First setup's: what was said of its cost as it was chosen; not there once the app restarted. */
  shown?: { note?: string | undefined };
};

type Draft = {
  /** Its own from when it is opened until its bot is made (`bot-forms.ts`). */
  id: string;
  homeId: string | undefined;
  chosenOn: ReadStamp | null;
  name: string;
  typedName?: boolean;
  /** What the person says the bot is for, kept as their text: required in New bot, optional first. */
  job: string;
  jobs?: JobDrafts | undefined;
  /** Null until the person changes the picture: the new bot then gets the Clawling its id gives. */
  picture: PictureDraft | null;
  /** An account id, or null: nothing chosen. */
  account: string | null;
  /** New bot suggested that account: the person chose neither it nor a model on it. */
  preset?: true | undefined;
  /**
   * What the subscription shown is called on its row. With no account, the one that went: nothing
   * takes its place until the person chooses.
   */
  named?: string | undefined;
  model: string | null;
  effort: string | null;
  /** The model and effort the person last chose, for a subscription chosen again that lists it. */
  picked?: Picked | undefined;
  /** The person's own choice. Unset: it works without asking (`NEW_BOT_ASKS`). */
  permissions?: "full" | "ask";
  /** New bot's optional first request, kept as typed: sent only by Create and ask. */
  request?: string;
  /** The card it was opened from. Its words are the card's to keep, never New bot's own. */
  suggested?: SuggestedBot | undefined;
};

/** What New bot shows before the picture is changed: an example, not what is sent. */
const STARTER: PictureDraft = { choice: firstChoice("clawling", "blue"), upload: null };
const SUGGESTION_UNSAVED = "Your changes to this new bot haven't been saved.";
const PICTURE_FAILED = "Couldn't draw that picture.";

const unchosen = {
  ...{ chosenOn: null, account: null, preset: undefined, named: undefined },
  ...{ model: null, effort: null, picked: undefined },
};
const freshDraft = (homeId: string | undefined): Draft => ({
  id: randomId(),
  homeId,
  name: "",
  job: "",
  picture: null,
  ...unchosen,
});

const accountsReady = ({ accounts: read, connection }: ClawtrateState) => {
  const accounts = accountsForNewBot(read, connection.computer ?? "this computer");
  return (
    accounts.status === "ready" &&
    accounts.modelsStatus === "ready" &&
    accounts.readOn !== null &&
    sameShown(accounts.readOn, connection)
  );
};

/**
 * Kept until the app quits: closing the dialog does not lose what was entered. The form is kept
 * longer (`saveForm`). A draft kept on the gateway's Connect page, by an earlier build, opens on
 * Runs on.
 */
type Kept = { draft: Draft; step: "look" | "account" | "connect" };

/**
 * Whether New bot suggested the subscription in the form and nothing else is in it, so it can still
 * suggest another (#6729). Any name typed here is the person's, first setup's own included.
 */
const onlySuggested = (draft: Draft): boolean =>
  draft.preset === true && draft.picked === undefined && draft.name.trim() === "" && isBlank(draft);

// Like the draft, kept through Escape and a trip to Set up. Unlike the draft, only in this window.
const reviewFor = (form: string) => ({
  form,
  choice: recall<{ on: string | null; project: ProjectFolder }>(projectKey(form)),
});

/** New bot's form as it opens: the one kept, else a new one. */
function openedForm(on: string | null, homeId: string | undefined): Draft {
  const kept = openedDraft<Kept>(on, homeId)?.draft;
  return { ...freshDraft(homeId), ...kept, ...(kept && onlySuggested(kept) && unchosen) };
}

type FirstDraft = {
  id: string;
  target: number;
  url: string | null;
  gatewayId: string | null;
  name: string;
  typedName?: boolean;
  job?: string;
  jobs?: JobDrafts | undefined;
  picture?: PictureDraft | null;
  /** Whether they ask before changes, once the person chose. */
  permissions?: "full" | "ask";
  account: string | null;
  /** The subscription it showed while none was chosen: with something typed, it shows it again. */
  start?: string;
  /** What the one shown is called. */
  named?: string | undefined;
  /** What the person chose on OpenCode, on `account`: the bot starts on it whatever changes since. */
  picked?: Draft["picked"];
  /** The starter bots ticked: made once the first bot is whole. */
  starters?: readonly StarterBotId[];
  /** Its first request, as typed (#3734). */
  request?: string;
};

/** A kept choice to ask first or not, for a draft that has one. */
const choiceOf = (kept: Pick<Draft, "permissions"> | null) =>
  kept?.permissions === undefined ? {} : { permissions: kept.permissions };

const idOf = (kept: { id?: string } | null) => (kept?.id === undefined ? {} : { id: kept.id });

/** First setup's draft of a form an earlier start left. */
function firstFrom(
  form: BotForm,
  { gatewayId, target, gatewayUrl: url }: ConnectionState,
): FirstDraft {
  const { firstOpenCodeModel: model, firstOpenCodeEffort: effort = null, ...rest } = form;
  return {
    ...rest,
    starters: STARTER_BOTS.flatMap(({ id }) => (form.starters?.includes(id) ? [id] : [])),
    name: form.name || FIRST_BOT_NAME,
    ...{ target, url, gatewayId },
    account: form.account ?? (model ? "opencode:opencode" : null),
    ...(model && { picked: { provider: "opencode", model, effort } }),
  };
}

function firstDraftFor(connection: ConnectionState): FirstDraft | null {
  const { gatewayId } = connection;
  const at = firstDraft(gatewayId);
  const form = recall(at) === null ? takeForm(gatewayId) : null;
  if (form !== null) remember(at, firstFrom(form, connection));
  const kept = recall<FirstDraft>(at);
  // An engine is the same one by its id, on a new connection too.
  return kept !== null &&
    kept.gatewayId === connection.gatewayId &&
    (kept.gatewayId !== null ||
      (kept.target === connection.target && kept.url === connection.gatewayUrl))
    ? kept
    : null;
}

/** How a bot just made looks, by what its press chose. */
export type MadeLook = Pick<Bot, "name" | "avatarUrl" | "permissions">;

export function NewBot({
  state,
  first = false,
  onClose,
  onSubscription = onClose,
  onCreated,
  canSetUp = false,
  setUp = null,
}: {
  state: ClawtrateState;
  /** Unused: it named the gateway's admin request and Connect page. */
  info?: HostInfo;
  first?: boolean;
  onClose: () => void;
  onSubscription?: () => void;
  /** Unused: it undid a bot made on the person's Claude plan, which the engine doesn't make. */
  onDeleteBot?: ((bot: { id: string; name: string; isDefault: boolean }) => void) | null;
  /**
   * `setup`: the first message for a bot made here, to send in its main conversation, or say isn't
   * sent. `unsent`: words typed in the request that no press sent, to wait in its message field.
   */
  onCreated: (
    botId: string,
    taskKey?: string,
    setup?: SetupAsk,
    unsent?: UnsentDraft,
    made?: number,
    /** The bot as it was made, to show until the bots listed have it. */
    look?: MadeLook,
  ) => void;
  /** Whether this person may set the engine's agents up: Set up where no account is. */
  canSetUp?: boolean;
  setUp?: EngineAgentKind | null;
}) {
  const bridge = useBridge();
  const { bots, connection, botHomes, botHomeId } = state;
  const accounts = accountsForNewBot(state.accounts, connection.computer ?? "this computer");
  // Setup can finish before its subscription and models arrive. Only this return may pick it.
  const [waitingFor, setWaitingFor] = useState(() =>
    isReady(state.engineAgents?.find((row) => row.agent === setUp)) ? setUp : null,
  );
  const [draft, setDraftState] = useState<Draft>(() =>
    first
      ? {
          ...freshDraft(botHomeId),
          ...idOf(firstDraftFor(connection)),
          name: firstDraftFor(connection)?.name ?? FIRST_BOT_NAME,
          typedName: firstDraftFor(connection)?.typedName === true,
          picture: firstDraftFor(connection)?.picture ?? null,
          job: firstDraftFor(connection)?.job ?? "",
          jobs: firstDraftFor(connection)?.jobs,
          request: firstDraftFor(connection)?.request ?? "",
          picked: firstDraftFor(connection)?.picked,
          named: firstDraftFor(connection)?.named,
          ...choiceOf(firstDraftFor(connection)),
        }
      : openedForm(connection.gatewayId, botHomeId),
  );
  // A kept draft without a job (from an earlier build) starts where the job is asked.
  const [stepState, setStepState] = useState<"look" | "account" | "connect">(() =>
    first || jobGiven(recall<Kept>(KEPT)?.draft.job ?? "")
      ? (recall<Kept>(KEPT)?.step ?? "look")
      : "look",
  );
  const step = stepState === "connect" ? "account" : stepState;
  const [jobMissing, setJobMissing] = useState(false);
  // Next was pressed with this name: what is wrong with it is said until it is edited.
  const [nameAsked, setNameAsked] = useState(false);
  // The engine's refusal of Create, said under the name until the name is edited.
  const [nameRefused, setNameRefused] = useState<string | null>(null);
  // Any other refusal of Create: said above Create, until the next press.
  const [createRefused, setCreateRefused] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const jobRef = useRef<HTMLTextAreaElement>(null);
  const [announcer, announce] = useAnnouncer();
  const pictureError = first
    ? PICTURE_FAILED
    : `${PICTURE_FAILED} Choose it again, or choose another.`;
  const [pictureFailed, setPictureFailed] = useState(false);
  const [pictureBusy, setPictureBusy] = useState(false);
  const [signedIn, setSignedIn] = useState<string | null>(
    () => (first ? firstDraftFor(connection)?.account : null) ?? null,
  );
  // First setup's suggested subscription, as last shown.
  const [startShown, setStartShown] = useState<string | null>(
    () => (first ? firstDraftFor(connection)?.start : null) ?? null,
  );
  const [shownEarly, setShownEarly] = useState(false);
  const [firstRequestFailed, setFirstRequestFailed] = useState(false);
  // The Create from its first press until its answer is known (#3734), New bot's or first
  // setup's, as it is kept for its engine: read below, once the dialog knows the one it stands on.
  // `loaded`: the one whose choices the dialog shows, from its press or as it was found.
  const version = useSyncExternalStore(onCreates, createsVersion, createsVersion);
  const [loaded, setLoaded] = useState<string | null>(null);
  // First setup's model on OpenCode, as it was shown: for which account, and at what cost. One
  // chosen before a restart has no cost yet: the one shown again now.
  const [shownFirst, setShownFirst] = useState<{
    on: string;
    model: string;
    effort: string | null;
    shown: Picked["shown"];
  } | null>(() => {
    const { picked } = draft;
    if (!first || picked?.provider !== "opencode" || signedIn === null) return null;
    const { model, effort, shown } = picked;
    return { on: `${connection.gatewayId} ${signedIn}`, model, effort, shown };
  });
  // This opening of the dialog: whether it still stands, the connection it was opened on, the
  // draft as it is now, and whether a Create is being prepared or sent.
  const open = useRef(true);
  const { homeId } = draft;
  // A computer whose session ended takes no bot until it is connected again, nor one where this
  // person makes none.
  const homes = botHomes?.filter((each) => !each.ended && makesBots(each));
  const nowhere = waitsForMark(connection) && !homes?.length;
  const home = homes?.find((each) => each.id === homeId);
  const onHome = (now: ClawtrateState) =>
    now.botHomeId === homeId &&
    now.connection.error?.code !== "DEVICE_SESSION_ENDED" &&
    (!now.botHomes ||
      now.botHomes.some(
        (each) =>
          each.id === homeId &&
          each.current &&
          each.connected &&
          (each.gatewayId === undefined || each.gatewayId === now.connection.gatewayId),
      ));
  const [original] = useState(botHomeId);
  const [opening, setOpening] = useState({ connection, homeId: botHomeId });
  const { gatewayUrl: gateway, gatewayId: openedOn, target } = opening.connection;
  const [focus, setFocus] = useState<"pending" | "accepted" | "failed" | null>(null);
  const request = useRef<{ from: string | undefined; to: string } | null>(null);
  // The host's answer and its snapshot can arrive in either order. Only an explicit choice
  // with both may replace the connection the dialog opened on.
  if (
    focus === "accepted" &&
    onHome(state) &&
    connection.status === "connected" &&
    connection.gatewayId !== null
  ) {
    setOpening({ connection, homeId: botHomeId });
    setFocus(null);
  }
  if (
    opening.homeId === botHomeId &&
    openedOn === null &&
    connection.gatewayId !== null &&
    connection.gatewayUrl === gateway &&
    connection.target === target &&
    connection.connectedAt === opening.connection.connectedAt
  )
    setOpening({ connection, homeId: botHomeId });
  // The window is back on this machine's engine, on a new connection: the dialog goes on there.
  if (
    connection.engine &&
    connection.status === "connected" &&
    openedOn !== null &&
    connection.gatewayId === openedOn &&
    opening.homeId === botHomeId &&
    homeId === botHomeId &&
    (connection.target !== target || connection.gatewayUrl !== gateway)
  )
    setOpening({ connection, homeId: botHomeId });
  const latest = useRef(draft);
  const pending = useRef(false);
  const [preparing, setPreparing] = useState(false);
  // First setup's starter bots (#1879): those ticked, and once the first bot is made, that bot and
  // each starter's progress. Their pictures are drawn as Create is pressed, while the rows that
  // draw them are shown, and kept for a Try again.
  const [ticked, setTicked] = useState<readonly StarterBotId[]>(
    () => (first ? firstDraftFor(connection)?.starters : null) ?? [],
  );
  const [madeFirst, setMadeFirst] = useState<{ botId: string; name: string } | null>(null);
  // The first bot's ask to set up, held while its starters are made: sent once it opens.
  const madeSetup = useRef<SetupAsk | undefined>(undefined);
  // With it, the words in the request that no press sent (#3734), and when the engine made the bot.
  const madeUnsent = useRef<UnsentDraft | undefined>(undefined);
  const madeAt = useRef<number | undefined>(undefined);
  const madeLook = useRef<MadeLook | undefined>(undefined);
  const [starterRows, setStarterRows] = useState<Partial<Record<StarterBotId, StarterRow>>>({});
  const [startersBusy, setStartersBusy] = useState(false);
  const startersRef = useRef<HTMLDivElement>(null);
  const starterPictures = useRef<Partial<Record<StarterBotId, string | null>>>({});
  const starterUse = useRef<Required<StarterUse> | null>(null);
  /** What Create sent, which each starter is made on too. */
  const plan = useRef<StarterPlan | null>(null);
  const starterSent = useRef<CreateChoices | null>(null);
  const rows$ = useRef<Partial<Record<StarterBotId, StarterRow>>>({});
  // Layout effects, so the guard changes as the dialog is committed, before a Create can resume.
  useLayoutEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    latest.current = draft;
  });
  const matchesOpening = (now: ConnectionState) =>
    opening.homeId === homeId &&
    now.status === "connected" &&
    now.gatewayUrl === gateway &&
    now.target === target &&
    now.gatewayId !== null &&
    now.gatewayId === openedOn;
  const canSubmitHere = !focus && onHome(state) && matchesOpening(connection);
  // A successful Create can outlive a reconnect to the same machine. Sending still needs the
  // connection that showed the subscription.
  const sameDraft = (now: ClawtrateState) =>
    open.current &&
    latest.current === draft &&
    matchesOpening(now.connection) &&
    onHome(now) &&
    (!homeId || (now.connection.canManage && now.connection.canOperate && !now.connection.saved));
  const stands = () => {
    const now = bridge.getState();
    return sameDraft(now) && (!homeId || sameShown(now.connection, connection));
  };
  const shown = draft.picture ?? STARTER;
  const previewRef = useRef<HTMLSpanElement>(null);
  const defaultPicture = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (first && pictureFailed) defaultPicture.current?.focus();
  }, [first, pictureFailed]);
  const admin = connection.canManage && (!homeId || connection.canOperate);
  const [review, setReview] = useState(() => reviewFor(draft.id));
  const project = review.choice?.project ?? null;
  const setProject = (value: ProjectFolder | null) =>
    setReview({ form: draft.id, choice: value && { on: openedOn, project: value } });
  const [readingFolder, setReadingFolder] = useState(false);
  const editedName = useRef(false);
  const editedJob = useRef(false);
  const mayPreview = state.projectFolders === true && canSubmitHere && admin && !draft.suggested;
  // During a reconnect the engine hasn't said yet who may read its folders.
  if (review.form !== draft.id) setReview(reviewFor(draft.id));
  else if (
    review.choice &&
    connection.status === "connected" &&
    connection.gatewayId !== null &&
    (review.choice.on !== connection.gatewayId ||
      !state.projectFolders ||
      !admin ||
      draft.suggested)
  ) {
    setProject(null);
    if (!first) setStepState("look");
  }
  useLayoutEffect(() => {
    remember(projectKey(review.form), review.choice);
  }, [review]);
  const formName = project?.name ?? draft.name;
  const formJob = project?.job ?? draft.job;
  // The computer the bots run on.
  const computer = connection.computer ?? "this computer";
  // The one chosen for this bot, which the window may not be on yet; undefined while unknown.
  const runsOn = home ? homeInside(home) : homeId === botHomeId ? connection.computer : undefined;
  // Why a bot can't be made here yet, on the waiting line: never an empty body.
  const engineWait = (why: Parameters<typeof engineWaitLine>[0]) => (
    <Wait>{engineWaitLine(why, connection.computer, systemName(globalThis.navigator))}</Wait>
  );
  const cantMake = connection.status === "connected" && !admin ? "no-manage" : "reconnecting";
  const clock = useUsedUpClock(accounts.accounts);
  const keepFirstDraft = (
    typed: Pick<Draft, "id" | "name" | "job" | "jobs" | "picture" | "request" | "permissions"> &
      Pick<Draft, "picked" | "named" | "typedName">,
    account: string | null,
    starters = ticked,
  ) => {
    const { id, name, job, jobs, picture, request, picked, named } = typed;
    const kept = {
      id,
      target,
      url: gateway,
      gatewayId: openedOn,
      name,
      ...(typed.typedName && { typedName: true }),
      ...(job ? { job } : {}),
      ...(jobs ? { jobs } : {}),
      ...(picture ? { picture } : {}),
      account,
      ...(startShown === null ? {} : { start: startShown }),
      ...(picked ? { picked } : {}),
      ...(named ? { named } : {}),
      ...(starters.length > 0 ? { starters } : {}),
      ...(request ? { request } : {}),
      ...choiceOf(typed),
      ...(picked?.provider === "opencode" && (account === null || account === "opencode:opencode")
        ? {
            firstOpenCodeModel: picked.model,
            ...(picked.effort === null ? {} : { firstOpenCodeEffort: picked.effort }),
          }
        : {}),
    };
    remember(firstDraft(openedOn), kept);
    saveForm(openedOn, kept);
  };
  /** What an account's row calls it. */
  const nameOf = (chosen: GatewayAccount | null | undefined) =>
    chosen ? providerName(chosen, accounts.accounts) : undefined;
  const nameAt = (id: string | null) => nameOf(accounts.accounts.find((each) => each.id === id));
  const chooseFirstAccount = (account: string) => {
    setWaitingFor(null);
    if (stuck) attemptDone(stuck, first);
    setSignedIn(account);
    keepFirstDraft({ ...draft, named: nameAt(account) }, account);
  };
  /** The engine of the computer a draft is for. */
  const engineAt = (id: string | undefined) =>
    (id === opening.homeId ? openedOn : null) ??
    botHomes?.flatMap((each) => (each.id === id ? [each.gatewayId ?? each.engineId] : []))[0] ??
    null;
  // The engine its form is kept for. It goes with it to another computer, once it is known which
  // engine that one has, and stays for the first until then.
  const typedOn = useRef(engineAt(draft.homeId) ?? openedOn);
  const keepFor = (typed: Draft, on: string | null) => {
    if (typed.suggested) return;
    if (first) return saveForm(openedOn, recall<FirstDraft>(firstDraft(openedOn)) ?? typed);
    const at = on ?? typedOn.current;
    saveForm(at, typed);
    if (at !== typedOn.current) endForm(typedOn.current, typed.id);
    typedOn.current = at;
  };
  const setDraft = (change: (draft: Draft) => Draft, account = signedIn) =>
    setDraftState((was) => {
      const next = change(was);
      if (first) keepFirstDraft(next, account);
      else {
        remember(KEPT, { draft: next, step: recall<Kept>(KEPT)?.step ?? step });
        keepFor(next, engineAt(next.homeId));
      }
      return next;
    });
  const chooseHome = async (id: string) => {
    if (pending.current || (id === homeId && canSubmitHere)) return;
    setWaitingFor(null);
    if (project && id !== homeId) {
      setProject(null);
      setStepState("look");
    }
    // Back on the same machine, what was chosen or sent there stays as shown.
    setDraft((was) => ({ ...was, homeId: id, ...(id === homeId ? {} : unchosen) }));
    setCreateRefused(null);
    if (botHomes?.some((each) => each.id === id && !each.connected)) {
      setFocus(null);
      return;
    }
    const attempt = { from: bridge.getState().botHomeId, to: id };
    request.current = attempt;
    setFocus("pending");
    const accepted = await bridge.invoke({ type: "useBotHome", homeId: id }).catch(() => false);
    if (attempt === request.current)
      setFocus((was) => (was === "pending" ? (accepted ? "accepted" : "failed") : was));
  };
  const cancel = () => {
    const last = request.current;
    const now = bridge.getState();
    // Supersede even a switch whose snapshot hasn't arrived. Leave unrelated navigation alone.
    if (
      original &&
      last &&
      ((now.botHomeId !== original &&
        (now.botHomeId === opening.homeId || now.botHomeId === last.to)) ||
        (now.botHomeId === last.from &&
          last.to !== original &&
          (focus === "pending" || focus === "accepted"))) &&
      now.botHomes?.some((each) => each.id === original && each.connected)
    )
      void bridge.invoke({ type: "useBotHome", homeId: original }).catch(() => {});
    // A Create held goes again by itself, or, where it can't, ends as its note said (#3931): New
    // bot opens again with what was typed. One whose model's cost changed is still asked about.
    if (own?.unconfirmed && !createGoing(own)) {
      if (heldLost && !costs) {
        attemptDone(own, first);
        // Its note said to look for the bot: what was typed is New bot's again, also after a restart.
        keepFor(draft, openedOn);
      } else attemptHeld(own, first);
    }
    // One opened from a card leaves nothing behind but a Create that waits, which has its draft.
    const waits = keptAttempt(openedOn, first);
    if (isSuggested(recall(KEPT)) && !(waits && createWaits(waits))) {
      remember(KEPT, null);
      endForm(openedOn, draft.id);
    }
    // Closed while the starters are added, or before the first bot was opened: its request and
    // its unsent words still go to it.
    if (madeFirst) {
      forgetStarters(plan.current);
      madeAway.give({
        bot: { on: openedOn, botId: madeFirst.botId, made: madeAt.current },
        ask: madeSetup.current,
        draft: madeUnsent.current,
      });
    }
    onClose();
  };
  // What was changed of a suggestion goes as this closes, so it asks first. A Create that waits keeps
  // it, but for one that can't go: that ends here.
  const [discarding, setDiscarding] = useState(false);
  const changed = !first && suggestionChanged({ draft });
  const askToClose = () => {
    const now = keptAttempt(openedOn, first);
    const keeps = now !== null && createWaits(now) && !(heldLost && !costs);
    if (changed && !keeps) setDiscarding(true);
    else cancel();
  };
  // Nothing on the disk has it, also on a step that isn't drawn or once something else closed this.
  useEffect(() => holdWords("suggested-bot", changed || suggestionsHeld()), [changed]);
  useEffect(() => () => holdWords("suggested-bot", suggestionsHeld()), []);
  // The new step's first field or heading takes focus in the press that shows it, never a frame
  // later: a Tab pressed straight after goes on from there (#531).
  const setStep = (next: "look" | "account") => {
    remember(KEPT, { draft, step: next });
    flushSync(() => setStepState(next));
    const dialog = document.querySelector<HTMLElement>('[data-testid="new-bot"]');
    (
      dialog?.querySelector<HTMLElement>("[data-b-focus]") ??
      dialog?.querySelector<HTMLElement>("h2")
    )?.focus();
  };

  // Past the look only with a name and a job: the bot is never made without them by this path.
  const toAccount = () => {
    // Not on with a name the engine refused, until it is edited.
    if (readingFolder || (project && !mayPreview)) return;
    if (pictureBusy || nameRefused !== null || heldByField()) return;
    setStep("account");
  };

  // The accounts are read when the dialog opens, each added subscription in its own folder too:
  // what its agent's own sign-in is says nothing of it.
  const refresh = () => void bridge.send({ type: "refreshAccounts", named: true }).catch(() => {});
  const choosingMachine = !!botHomes || homeId !== botHomeId || focus !== null;
  const noHomes = !homeId && !choosingMachine;
  const readAccounts = noHomes || (canSubmitHere && admin && !connection.saved);
  const readAgain = first || homeId || connection.engine;
  const readConnection = readAgain ? connection.connectedAt : null;
  const readGateway = readAgain ? connection.gatewayId : null;
  /** The connection on which the look this dialog asks for has ended, whatever it found. */
  const [lookedOn, setLookedOn] = useState<string | null>(null);
  useEffect(() => {
    const { connection: at, botHomeId: on } = bridge.getState();
    if (!readAccounts || on !== homeId) return;
    const ended = () => setLookedOn(connectionKey(at));
    void bridge.invoke({ type: "refreshAccounts", named: true }).then(ended, ended);
  }, [bridge, readAccounts, readConnection, readGateway, homeId]);
  // First setup opens on its account step: the agents are looked for as it opens.
  useFindAccounts(connection, first);

  const ready =
    accountsReady(state) && connection.gatewayId === openedOn && connection.target === target;
  const showAccounts = noHomes || (readAccounts && ready);
  // The Create that waits on the engine the dialog opened on; one sent to another is none of its.
  // What it sent is held as shown until a try of it is answered, and every try sends what its
  // press chose. The request isn't part of the bot: a press may change it.
  const own = keptAttempt(openedOn, first);
  const held = own !== null && (own.unconfirmed || (createGoing(own) && !preparing));
  const heldChoices = held ? own.choices : null;
  // Whether it can be finished as it was sent: when it can't, none goes.
  const heldUsable = !held || canFinish(own, accounts, computer);
  const uncheckedIn = (listed: readonly GatewayAccount[]) =>
    held &&
    awaitsLook(
      listed.find((each) => each.id === own.choices.account),
      computer,
    );
  // Its agent's first look still runs: nothing is said of the Create, or asked, before it ends.
  const heldLooking =
    held && accounts.accounts.some((each) => each.id === own.choices.account && stillLooking(each));
  const unchecked = heldLooking || uncheckedIn(accounts.accounts);
  // Not known to be lost while its subscription's own look is still to come, or its engine is asked.
  const heldLost = held && ready && !heldUsable && !unchecked && !own.ending;
  // Its subscription's look ended with no result (#7012), or its model costs other than its press
  // showed: the engine is asked to close its id. The bot it made opens. One it never had makes none
  // any more, and the dialog is free again.
  const ends =
    held &&
    ready &&
    own.unconfirmed &&
    own.made === undefined &&
    !createGoing(own) &&
    !preparing &&
    !heldLooking &&
    (own.ending ||
      (unchecked ? lookedOn === connectionKey(connection) : costChanged(own.choices, accounts)));
  // One that can't go at all: a subscription picked in its place ends it, and the next press is a
  // new Create (#3931). Never while it is on its way: its answer may still be the bot it made.
  const stuck = held && own.unconfirmed && !createGoing(own) && !preparing && heldLost ? own : null;
  // Its own subscription still answers when only its model is gone: shown to be picked again.
  const pickAgain =
    stuck !== null &&
    accounts.accounts.some(
      (each) => each.id === stuck.choices.account && newBotState(each, computer) === null,
    );
  // One this dialog didn't send, as it opens or once it stands on that engine: shown as it was
  // left, with what its press chose, before a switch can clear the plan.
  if (held && loaded !== own.id) {
    setLoaded(own.id);
    const { name: keptName, account, model, effort, job, permissions, starters } = own.choices;
    const typed = own.typed as (FirstDraft & Kept) | undefined;
    const left = first
      ? {
          job: typed?.job ?? draft.job,
          request: typed?.request ?? draft.request ?? "",
          ...choiceOf(typed ?? null),
        }
      : typed?.draft;
    setDraftState((was) => ({
      ...was,
      ...left,
      id: own.form ?? was.id,
      name: keptName,
      account,
      model,
      effort,
      job: job ?? left?.job ?? was.job,
      // The person's own choice, also where its agent decides that and the Create said "full".
      permissions: left?.permissions ?? permissions,
      suggested: typed?.draft?.suggested,
      chosenOn: homeId ? accounts.readOn : null,
    }));
    if (first) {
      setTicked(starters ?? []);
      // The model its press showed, at that cost: should the Create end, no other stands in for it.
      const shown = { note: own.choices.reviewed?.note };
      setShownFirst({ on: `${openedOn} ${account}`, model, effort, shown });
    } else setStepState("account");
  }
  const costs =
    own?.ending === COST_CHANGED || (stuck !== null && costChanged(stuck.choices, accounts));
  // Asked once a connection, and again once a bot is listed that wasn't.
  const asks =
    ends && canSubmitHere && admin
      ? [own?.id, connectionKey(connection), listedSince(own, bots)].join("\n")
      : null;
  useEffect(() => {
    const asked = keptAttempt(openedOn, first);
    if (asks === null || asked === null) return;
    let wanted = true;
    const why = () => {
      const { accounts: listed } = bridge.getState();
      if (uncheckedIn(listed.accounts)) return NOT_CHECKED;
      return costChanged(asked.choices, listed) ? COST_CHANGED : null;
    };
    void endLost(bridge, asked, first, why).then((became) => {
      const now = keptAttempt(openedOn, first);
      if (!wanted || now?.id !== asked.id || became === null) return;
      if ("made" in became) return void attemptHeld(now, first, became.made);
      attemptDone(now, first);
      if (!first) setCreateRefused(became.refused);
      announce(createRefusedWords(now.choices.name, became.refused));
    });
    return () => {
      wanted = false;
    };
    // `uncheckedIn` goes by the Create's own subscription, which is never another's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asks, bridge, openedOn, first, announce]);
  // The engine said after this opened that a Create of an earlier start made no bot: its form is back,
  // whole, while nothing is typed in this one. Before paint, and never over words of the person's.
  const untouched = isBlank(first ? { ...draft, account: signedIn, starters: ticked } : draft);
  const takesForm = !project && !held && !preparing && untouched;
  useLayoutEffect(() => {
    const form = takesForm ? takeForm(openedOn) : null;
    if (form === null) return;
    if (!first) {
      const next = { ...freshDraft(homeId), ...form };
      remember(KEPT, { draft: next, step: "look" });
      setStepState("look");
      return setDraftState(next);
    }
    const back = firstFrom(form, connection);
    remember(firstDraft(openedOn), back);
    const { id, name, job = "", jobs, request = "", picked, picture = null, account } = back;
    const own = { id, name, job, jobs, request, picked, picture, ...choiceOf(back) };
    const typedName = back.typedName === true;
    setDraftState({ ...freshDraft(homeId), ...own, typedName, named: back.named });
    setSignedIn(account);
    setStartShown(back.start ?? null);
    setTicked(back.starters ?? []);
    if (picked?.provider !== "opencode" || account === null) return;
    const { model, effort, shown } = picked;
    setShownFirst({ on: `${connection.gatewayId} ${account}`, model, effort, shown });
    // Once each time a form comes back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, openedOn]);
  // Held by this dialog while it is open, and let go as it closes, with its draft.
  const holds = own !== null && createWaits(own) ? own.id : null;
  useLayoutEffect(() => {
    const now = keptAttempt(openedOn, first);
    if (holds !== null && now?.id === holds) return holdCreate(now, first);
  }, [holds, openedOn, first]);
  // On the engine, from a press until its answer and while a Create is held: Back and what the bot
  // is made with stay as sent. A change meanwhile would leave the Create's answer with nothing to
  // finish: the bot made, and its request never sent.
  const holding = held || (preparing && connection.engine === true);
  // The subscription the person chose, or one shown beside their words, stays on the same computer's
  // engine whatever becomes of it since, through a reconnect too: none takes its place, and Create
  // waits until the list confirms it and its model again.
  const staysHere = (project !== null || !onlySuggested(draft)) && homeId === opening.homeId;
  const keepChosen =
    draft.account !== null &&
    staysHere &&
    (openedOn === null || draft.chosenOn?.gatewayId === openedOn) &&
    // Not once this person may make no bots there: that choice is theirs to make again.
    !(connection.status === "connected" && !admin);
  // Never while a Create is held: a reconnect or a read since changes nothing it was sent with.
  if (
    draft.chosenOn &&
    !keepChosen &&
    !held &&
    !preparing &&
    (!showAccounts ||
      !sameShown(draft.chosenOn, connection) ||
      !accounts.accounts.some((each) => each.id === draft.account))
  )
    setDraft((was) => ({ ...was, ...unchosen, ...(staysHere && { named: was.named }) }));
  const permitted = draft.permissions ?? NEW_BOT_ASKS;
  // An automatic choice must never give a bot more freedom than the person chose.
  const suggestions =
    permitted === "ask"
      ? {
          ...accounts,
          accounts: accounts.accounts.filter(
            (each) =>
              !decidesItself(state.engineAgents, each.provider) &&
              cantAskLine(each, computer) === null,
          ),
        }
      : accounts;
  // First setup starts on the plan that is signed in, shown chosen for the person to change. With
  // several usable accounts and none of them a signed-in plan, the person chooses: Create never
  // sends through an account picked for them unseen. One goes straight on.
  // Derived on each read, so a plan that stops answering is no longer chosen.
  // With something typed, the one shown stays while it is there: signed out, it holds Create.
  // Once the one chosen or shown isn't listed any more, nothing is until the person chooses.
  const firstGone =
    connection.engine === true &&
    first &&
    ready &&
    (signedIn ?? startShown) !== null &&
    nameAt(signedIn ?? startShown) === undefined;
  // So does one shown while other agents were still being checked, for as long as it can answer.
  const keepsShown =
    connection.engine === true &&
    first &&
    ready &&
    signedIn === null &&
    suggestions.accounts.some(
      (each) =>
        each.id === startShown &&
        (!untouched || project !== null || (shownEarly && newBotState(each, computer) === null)),
    );
  const { candidates, starting, firstPick, firstChoice } = firstBotStart(
    first && ready ? (signedIn === null ? suggestions : accounts) : null,
    computer,
    clock,
    {
      engine: connection.engine === true,
      signedIn,
      kept: keepsShown ? startShown : null,
      gone: firstGone,
    },
  );
  const nowShown = firstChoice?.account.id ?? starting;
  if (connection.engine && signedIn === null && nowShown !== null && nowShown !== startShown)
    setStartShown(nowShown);
  if (!shownEarly && nowShown !== null && accounts.accounts.some(stillLooking)) setShownEarly(true);
  // Its name as its row has it now, for once it isn't listed. Never under a Create on its way.
  const called = nameAt(first ? (signedIn ?? startShown) : draft.account);
  if (ready && !held && !preparing && called !== undefined && called !== draft.named)
    setDraftState((was) => ({ ...was, named: called }));
  // Kept beside the person's words also when it was first shown, or renamed, after they were typed.
  const keepsStart = first && !held && !preparing && madeFirst === null && !untouched;
  useEffect(() => {
    const kept = recall<FirstDraft>(firstDraft(openedOn));
    if (!keepsStart || ((kept?.start ?? null) === startShown && kept?.named === draft.named))
      return;
    keepFirstDraft(draft, signedIn);
    // As the one shown, or its name, changes: what is typed is kept as it is typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keepsStart, startShown, draft.named, openedOn]);
  // A first setup that lost the connection: after a while, Try again.
  const waitingForEngine =
    first &&
    connection.target === target &&
    (connection.status === "reconnecting" ||
      connection.status === "connecting" ||
      connection.status === "error");
  const [waitAttempt, setWaitAttempt] = useState(0);
  const [waitExpired, setWaitExpired] = useState(false);
  const [wasWaiting, setWasWaiting] = useState(waitingForEngine);
  if (wasWaiting !== waitingForEngine) {
    setWasWaiting(waitingForEngine);
    setWaitExpired(false);
  }
  useEffect(() => {
    if (!waitingForEngine) return;
    const timer = setTimeout(() => setWaitExpired(true), FIRST_BOT_RECONNECT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waitingForEngine, waitAttempt]);
  // A Create that failed or wasn't confirmed keeps the request: bring it and its line into view
  // above the note, so Create and ask sends what the person can see (#3734).
  const requestKept = (createRefused !== null || held) && !preparing;
  useEffect(() => {
    if (requestKept)
      document.getElementById("b-request-line")?.scrollIntoView?.({ block: "nearest" });
  }, [requestKept]);
  const retryEngine = () => {
    setWaitExpired(false);
    setWaitAttempt((attempt) => attempt + 1);
    if (canSubmitHere) refresh();
    else void bridge.send({ type: "retry" }).catch(() => {});
  };

  const idea = draft.jobs?.selected;
  const suggestedName = !first && idea && !nameTaken(bots, "", idea) ? idea : "";
  const name = formName.trim() || suggestedName || (first ? FIRST_BOT_NAME : "New bot");
  // A name is held against this computer's bots only where no other can be chosen for the bot, and
  // never while a Create may be making it.
  const nameProblem =
    held || preparing
      ? null
      : (newNameProblem(
          (homes?.length ?? 0) > 1 ? [] : bots,
          first ? name : formName.trim() || suggestedName,
        ) ??
        (first &&
        nameTaken(
          STARTER_BOTS.filter(({ id }) => ticked.includes(id)),
          "",
          name,
        )
          ? starterNamed(name)
          : null));
  const nameSaid = nameRefused ?? (first || nameAsked ? nameProblem : null);
  // First setup takes an empty job.
  const jobWrong = first && !jobGiven(formJob) ? null : jobProblem(formJob);
  const jobSaid = jobGiven(formJob) ? jobWrong : jobMissing && !first ? "A job is required." : null;
  /** Whether the name or the job holds the bot up: the first that does says why, and has the focus. */
  function heldByField(): boolean {
    if (nameProblem === null && jobWrong === null) return false;
    setNameAsked(true);
    setJobMissing(true);
    if (!first && step !== "look") setStep("look");
    (nameProblem === null ? jobRef : nameRef).current?.focus();
    // In a short window the field alone fills the form, with the reason out of sight under it.
    const why = nameProblem === null ? "b-job-error" : "b-name-error";
    requestAnimationFrame(() =>
      document.getElementById(why)?.scrollIntoView?.({ block: "nearest" }),
    );
    return true;
  }
  const providerOf = (value: string | null) =>
    accounts.accounts.find((a) => a.id === value)?.provider ?? null;
  const provider = first
    ? (firstChoice?.account.provider ?? null)
    : showAccounts
      ? providerOf(draft.account)
      : null;
  // The models of the subscription chosen, where it lists its own; Refresh for this dialog; and the
  // effort resolved once from the model's row: what Effort shows and what Create sends.
  const offered = withModelsOf(accounts, first ? firstChoice?.account.id : draft.account);
  // First setup shows OpenCode's model, which decides who answers and what it costs.
  const firstOpenCode = first && connection.engine === true && provider === "opencode";
  const list = useModelList(
    provider ?? "",
    first ? (firstChoice?.account.id ?? null) : draft.account,
    connection,
    firstOpenCode || (!first && step === "account"),
  );
  // Once shown, it stands only while OpenCode lists it at the same cost: when that changes, the
  // person chooses again, and no other takes its place unseen.
  const firstOn = `${connection.gatewayId} ${firstChoice?.account.id}`;
  const showFirst = (model: string, effort: string | null) => {
    const { note } = rowFor(offered, provider, model) ?? {};
    setShownFirst({ on: firstOn, model, effort, shown: { note } });
  };
  /** The person's own choice there: its account, model and effort stay as one, whatever signs in since. */
  const chooseFirst = (model: string, effort: string | null) => {
    const account = firstChoice?.account.id;
    if (account === undefined) return;
    setWaitingFor(null);
    showFirst(model, effort);
    setSignedIn(account);
    const shown = { note: rowFor(offered, provider, model)?.note };
    setDraft(
      (was) => ({ ...was, picked: { provider: "opencode", model, effort, shown } }),
      account,
    );
  };
  const firstShown = firstOpenCode && shownFirst?.on === firstOn ? shownFirst : null;
  if (firstOpenCode && provider && firstShown === null && firstChoice?.model)
    showFirst(firstChoice.model, firstEffort(offered, provider, firstChoice.model));
  const shownRow = rowFor(offered, provider, firstShown?.model ?? null);
  if (firstShown !== null && firstShown.shown === undefined && shownRow?.available)
    showFirst(firstShown.model, firstShown.effort);
  const firstModelId =
    firstShown === null
      ? (firstChoice?.model ?? null)
      : shownRow?.available && (!firstShown.shown || shownRow.note === firstShown.shown.note)
        ? firstShown.model
        : null;
  const firstRow = rowFor(offered, provider, firstModelId);
  const goesTo = firstOpenCode && firstRow ? openCodeGoesTo(firstRow) : null;
  const model = first ? firstModelId : draft.model;
  const modelRow = rowFor(offered, provider, model);
  const shownEffort = effortFor(modelRow, draft.effort);
  // OpenCode can change its pick from a paid model to a free one, or back again.
  // Remember the actual model shown here and submit that same id.
  const openCode = connection.engine === true && provider === "opencode";
  const startId = openCode ? rowFor(offered, provider, DEFAULT_MODEL)?.startingModelId : undefined;
  const startsNow = model === DEFAULT_MODEL && startId ? startId : model;
  const typed =
    draft.picked?.model === model && draft.picked?.provider === provider && draft.picked?.typed;
  const typedRow = typed && modelRow === undefined ? typedModel(provider, model) : undefined;
  const selected = rowFor(offered, provider, startsNow) ?? typedRow;
  const modelGone =
    openCode &&
    !first &&
    !held &&
    !typed &&
    startsNow !== null &&
    startsNow !== DEFAULT_MODEL &&
    accounts.modelsStatus === "ready" &&
    !selected?.available;
  const permissionNeeded =
    !held &&
    waitsForFreeModels(state, selected) &&
    !accounts.accounts.some(
      (row) =>
        row.id === (first ? firstChoice?.account.id : draft.account) &&
        row.freeModels === "offered",
    );
  const permission = permissionNeeded && (
    <EnableFreeModels
      key={`${openedOn}-${target}`}
      connection={connection}
      owner={admin && canSetUp && runsComputer(connection)}
      disabled={!canSubmitHere || holding}
      onEnable={() =>
        first && firstModelId && chooseFirst(firstModelId, firstShown?.effort ?? null)
      }
    />
  );
  // On an agent that decides by itself when it asks, a line says so in the choice's place.
  const canAskFirst = !decidesItself(state.engineAgents, provider);
  // The agent, where its bots can't ask before changes yet: "Ask me first" is off there.
  const notYet = canAskFirst ? notYetOn({ accounts }, provider, null) : null;

  function choose(value: string, preset?: true) {
    if (!preset) setWaitingFor(null);
    const nextProvider = providerOf(value);
    const next = withModelsOf(accounts, value);
    // One chosen from a list stays only where the next subscription lists it too.
    const modelGone =
      (stuck !== null &&
        !choicesUsable({ ...stuck.choices, account: value }, accounts, computer)) ||
      (rowFor(offered, provider, draft.model) !== undefined &&
        rowFor(next, nextProvider, draft.model) === undefined);
    if (stuck) attemptDone(stuck, first);
    setDraft((was) => {
      const keepModel =
        nextProvider && providerOf(was.account) === nextProvider && !modelGone ? was.model : null;
      const { picked } = was;
      const back =
        picked?.provider === nextProvider && rowFor(next, nextProvider, picked.model)?.available
          ? picked
          : null;
      const pick =
        back?.model ?? keepModel ?? (nextProvider ? firstModel(next, nextProvider) : null);
      const model =
        nextProvider === "opencode" && connection.engine
          ? (rowFor(next, nextProvider, pick)?.startingModelId ?? pick)
          : pick;
      const effort = back?.effort ?? was.effort;
      return {
        ...was,
        account: value,
        preset,
        named: nameAt(value),
        chosenOn: homeId ? accounts.readOn : null,
        model,
        effort: nextProvider ? firstEffort(next, nextProvider, model, effort) : null,
      };
    });
  }

  // An account chosen before its provider's rows arrived gets its first model when they do.
  // A model the person chose is never null, so it is never replaced.
  const lateModel =
    !first && !held && draft.account && provider && !draft.model
      ? firstModel(offered, provider)
      : !first && !held && draft.model === DEFAULT_MODEL
        ? startId
        : null;
  if (lateModel && lateModel !== draft.model && provider)
    setDraft((was) =>
      was.model === draft.model && was.account === draft.account
        ? {
            ...was,
            model: lateModel,
            effort: firstEffort(offered, provider, lateModel, was.effort),
          }
        : was,
    );

  // A switch clears the plan. Only the machine the dialog opened on can suggest one,
  // and only while its subscriptions are visible.
  const preset =
    connection.engine &&
    !first &&
    !held &&
    admin &&
    homeId === original &&
    showAccounts &&
    ((draft.account === null && draft.named === undefined) ||
      (project === null && onlySuggested(draft))) &&
    accounts.status === "ready"
      ? startingPlan(suggestions, computer, clock)
      : null;
  const installed =
    waitingFor && !holding && canSubmitHere && showAccounts && accounts.status === "ready" && admin
      ? accounts.accounts.find(
          (each) =>
            each.provider === waitingFor &&
            isAgentsOwn(each) &&
            newBotState(each, computer) === null,
        )
      : null;
  if (installed) {
    if (!suggestions.accounts.includes(installed)) setWaitingFor(null);
    else if (first) chooseFirstAccount(installed.id);
    else choose(installed.id);
  } else if (preset !== null && preset !== draft.account) choose(preset, true);

  // Only the plan list scrolls to the chosen plan.
  const options = useRef<HTMLDivElement>(null);
  usePlanStops(options, first ? firstPick : draft.account, step, ready, accounts.accounts);

  // A choice counts only while the list as it stands shows it and its account can answer: one
  // the last read lost cannot be created on.
  const listedChoice =
    showAccounts &&
    accounts.status === "ready" &&
    accounts.accounts.some((a) => a.id === draft.account && newBotState(a, computer) === null);
  /** Why this bot can't ask before changes, while it is to: Create waits for it. */
  const cantAsk =
    canAskFirst && permitted === "ask"
      ? cantAskLine(
          first
            ? (firstChoice?.account ?? null)
            : (accounts.accounts.find((each) => each.id === draft.account) ?? null),
          computer,
          first && ticked.length > 0 ? "these bots" : formName.trim() || undefined,
        )
      : null;
  const firstNoted =
    firstOpenCode && provider
      ? modelMenu(offered, provider, heldChoices?.model ?? firstModelId, true).row
      : undefined;
  /** First setup's model, on OpenCode: who answers and what it costs, before Create. */
  const firstModelField = firstOpenCode && provider && (
    <>
      <h4 className="b-group">Model</h4>
      <ModelPair
        accounts={offered}
        provider={provider}
        choiceOnly
        announce={announce}
        model={heldChoices?.model ?? firstModelId}
        list={list}
        effort={firstEffort(offered, provider, firstModelId, firstShown?.effort)}
        disabled={preparing || held}
        noteId={NOTE_ID}
        onModel={(model, row) => chooseFirst(model, effortFor(row, firstShown?.effort))}
        onEffort={(effort) => firstModelId && chooseFirst(firstModelId, effort)}
      />
      {goesTo && (
        <p className="b-hint" data-testid="model-goes-to">
          {goesTo}
        </p>
      )}
    </>
  );
  const firstModelSent = heldChoices?.model ?? firstModelId;
  /** Any other agent's: what the first bot runs on, in words. Its settings have the menu. */
  const firstModelWords = first &&
    connection.engine === true &&
    !firstOpenCode &&
    provider &&
    firstModelSent !== null && (
      <>
        <h4 className="b-group">Model</h4>
        <p className="b-model-plain" data-testid="model-plain">
          {modelWords(provider, firstModelSent, rowFor(offered, provider, firstModelSent))}
        </p>
      </>
    );
  // That it works without asking is said once, over Create. An agent that decides says so here.
  const firstAccess =
    first && connection.engine && provider && !canAskFirst
      ? DECIDES_WORDS.text(agentWord(provider))
      : null;
  const permissionLine = useRef<HTMLParagraphElement>(null);
  const choosePermission = (permissions: "ask" | "full") => {
    if (!first) return setDraft((was) => ({ ...was, permissions }));
    // Save once per press, outside the state updater that React can run twice.
    const next = { ...draft, permissions };
    keepFirstDraft(next, signedIn);
    setDraftState(next);
  };
  /** Whether the bot asks before changes, and why it can't where that is so. */
  const askFirstChoice = (disabled: boolean) => {
    const why = cantAsk ?? (notYet === null ? null : asksNotYetFact(notYet));
    return (
      <AskFirstChoice
        value={permitted}
        notYet={notYet !== null}
        why={why}
        disabled={disabled}
        onChoose={choosePermission}
      />
    );
  };
  /**
   * Right over Create, where nothing scrolls: what is known of the model chosen, by its row as the
   * model's select shows it, and what the chosen permission means.
   */
  const overCreate = (row: CatalogModel | undefined, testId = "model-note") => (
    <>
      {row?.note !== undefined && (
        <p
          className="b-hint"
          id={NOTE_ID}
          style={{ textAlign: "center", margin: 0 }}
          data-testid={testId}
        >
          {row.note}
        </p>
      )}
      {first && provider && canAskFirst && cantAsk === null && (
        <div className="b-first-permission">
          <p
            className="b-hint"
            ref={permissionLine}
            role="status"
            tabIndex={-1}
            data-testid="permission-line"
          >
            {FIRST_PERMISSION[permitted]}
          </p>
          {permitted === "full" &&
            notYet === null &&
            firstChoice?.account.programNeeds !== "asks" && (
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={preparing || held}
                onClick={() => {
                  // The button goes away. Keep focus on its result, just before Create.
                  flushSync(() => choosePermission("ask"));
                  permissionLine.current?.focus({ preventScroll: true });
                }}
              >
                {ASK_FIRST_CHOICES[0].name}
              </button>
            )}
        </div>
      )}
      {!first && provider && canAskFirst && permitted === "full" && (
        <p
          className="b-hint"
          style={{ textAlign: "center", margin: 0 }}
          data-testid="permission-line"
        >
          {worksFreeLine(runsOn)}
        </p>
      )}
    </>
  );
  /** The first bot as Create sends it: the account and model first setup chose. */
  const firstSent = (): Draft => ({
    ...draft,
    name,
    account: firstChoice?.account.id ?? null,
    model: firstModelId,
    effort: provider ? firstEffort(offered, provider, firstModelId, firstShown?.effort) : null,
  });
  /**
   * `ask`: Create and ask, which sends the first request as the field shows it; Create sends none.
   * `request`: what a Create that goes by itself sends: what its press sent, and nothing since.
   */
  const create = async (ask = false, request = ask ? (draft.request ?? "") : "") => {
    if (readingFolder) return;
    const sent = first
      ? { ...firstSent(), job: formJob, request }
      : {
          ...draft,
          job: formJob,
          name: formName.trim() || suggestedName,
          effort: shownEffort,
          request,
        };
    // What this press chooses to make. A held Create goes with its own press's choices, and only
    // while they can still be sent: never a bot that differs from the one pressed for.
    const permissions = canAskFirst ? permitted : "full";
    const reviewed =
      sent.account && provider && sent.model
        ? reviewedStart(state, {
            ...{ account: sent.account, provider, model: sent.model, effort: sent.effort },
            ...{ permissions, typed: typed === true },
          })
        : undefined;
    const pressed: CreateChoices | null =
      sent.account && provider && sent.model
        ? {
            name: sent.name.trim(),
            account: sent.account,
            provider,
            // The whole id where the engine is held to one, so its words and the bot's are the same.
            model: reviewed?.model ?? sent.model,
            reviewed,
            effort: sent.effort,
            ...(jobGiven(sent.job) ? { job: cleanJob(sent.job) } : {}),
            ...(project ? { instructions: project.instructions } : {}),
            permissions,
            ...(first && startersShown && ticked.length > 0 ? { starters: ticked } : {}),
            // On another computer it is a bot like any other: the card isn't there.
            ...(sent.suggested && sent.suggested.on === openedOn
              ? { proposal: sent.suggested.proposal }
              : {}),
          }
        : null;
    const choices = heldChoices ?? pressed;
    if (!choices || permissionNeeded || modelGone) return;
    if (heldChoices ? !heldUsable : !(first || listedChoice) || cantAsk !== null) return;
    // One Create at a time, for this opening of the dialog and the connection it was opened on.
    if (pending.current || !canSubmitHere || !admin) return;
    if (!heldChoices && heldByField()) return;
    pending.current = true;
    setPreparing(true);
    setFirstRequestFailed(false);
    setCreateRefused(null);
    try {
      // A picture the person chose must be drawn to be sent; if it can't be, nothing is created.
      // A held Create goes with the one its first try did.
      const avatar = heldChoices
        ? (heldChoices.avatar ?? null)
        : sent.picture
          ? await pictureFor(sent.picture, previewRef.current?.querySelector("svg"))
          : null;
      // Checked again right before sending: a dialog closed, or a connection changed, while the
      // picture was drawn sends nothing.
      if (!stands()) return;
      if (!heldChoices && sent.picture && !avatar) {
        setPictureFailed(true);
        announce(pictureError);
        return;
      }
      setPictureFailed(false);
      if (first) chooseFirstAccount(choices.account);
      announce(first ? "Checking this subscription…" : "Creating the bot");
      const starters = choices.starters ?? [];
      if (starters.length === 0) {
        await send(sent, { ...choices, avatar });
        return;
      }
      await drawStarters(starters);
      if (!stands()) return;
      const made = await createFirstAndStarters({
        first: async () => {
          const bot = await send(sent, { ...choices, avatar }, false);
          if (bot) beginStarters(bot, choices, name);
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
  const opensChat = (botId: string) =>
    onCreated(
      ...([botId, undefined, madeSetup.current, madeUnsent.current] as const),
      ...([madeAt.current, madeLook.current] as const),
    );
  /** The bot once it is made; `opens` false leaves its conversation to the starters. */
  const send = async (
    sent: Draft,
    choices: CreateChoices,
    opens = true,
  ): Promise<CreatedBot | null> => {
    if (!stands()) return null;
    // Its bot was made, and its subscription went before the dialog could finish it.
    const already = held ? madeAlready(own, accounts, computer) : null;
    if (homeId && !already) {
      const now = bridge.getState();
      if (
        !accountsReady(now) ||
        !now.accounts.accounts.some(
          (each) =>
            each.id === choices.account &&
            each.provider === choices.provider &&
            newBotState(each, computer) === null,
        )
      )
        return null;
    }
    // On the engine, a Create goes under its own id, the same for every try until it is answered,
    // to the engine its press sent it to, with what that press chose and the request this one
    // sends; first setup's too. A gateway takes no such id.
    const tried =
      !bridge.getState().connection.engine || openedOn === null
        ? null
        : attemptFor(
            own,
            sent.request ?? "",
            bots.map((bot) => bot.id),
            openedOn,
            choices,
            first,
            connectionKey(connection),
            draft.id,
          );
    if (tried) {
      setLoaded(tried.id);
      if (first) plan.current = keepStarters(tried);
    }
    // The form as it is now, with what its press chose, until it is known what became of this
    // Create: its request goes to its bot, or it comes back here whole, should the app end first. A
    // card keeps its own words, but not a question of the person's.
    if (tried && (!draft.suggested || requestGiven(draft.request ?? "")))
      pressForm(
        tried.on,
        {
          ...draft,
          ...{ account: choices.account, model: choices.model, effort: choices.effort },
          permissions: draft.permissions ?? choices.permissions,
          ...(first && { starters: ticked }),
          // The model that was named is the one that comes back, whatever OpenCode picks by then.
          ...(first &&
            choices.provider === "opencode" &&
            choices.model !== DEFAULT_MODEL && {
              firstOpenCodeModel: choices.model,
              firstOpenCodeEffort: choices.effort,
            }),
        },
        { id: tried.id, provider: choices.provider, request: sent.request ?? "" },
      );
    else keepFor(draft, openedOn);
    try {
      const made =
        already ??
        (await bridge.invoke(createCommand(choices, { gatewayId: openedOn, target }, tried?.id)));
      const { botId } = made;
      if (tried) {
        // Finished already: New bot opened again since sent it once more, and was answered first.
        if (!attemptStands(tried, first)) return null;
        if (!open.current) {
          const { connection: at, accounts: listed } = bridge.getState();
          answeredAway(tried, first, { made }, at, false, costChanged(choices, listed));
          return null;
        }
        // Answered where the dialog can't finish it, as on another engine or across a reconnect:
        // held, and sent again under the same id once it can, to finish as the press would.
        if (!sameDraft(bridge.getState())) {
          attemptHeld(tried, first, made);
          return null;
        }
      } else if (!sameDraft(bridge.getState())) return null;
      announce(`Created ${name}`);
      // The request was written for the model as its press showed it. At another cost it isn't
      // sent: it waits in the message field, for the person to send.
      const changed =
        own?.ending === COST_CHANGED || costChanged(choices, bridge.getState().accounts);
      const request = changed ? "" : (sent.request ?? "");
      // The first message goes on the connection this dialog was read on, or not at all: the
      // person's own request, if Create and ask sent one. Nothing else is sent, in first setup
      // too: the job is the bot's own instructions already. Words in the request that no press
      // sent (a Create's, or an edit since the press) wait, unsent, in the bot's message field.
      madeSetup.current = firstRequestAsk(botId, request, { gatewayId: openedOn, target }, tried);
      const field = draft.request ?? "";
      madeUnsent.current = unsentDraft(
        ...([botId, request, field || (sent.request ?? "")] as const),
        tried?.form,
      );
      madeAt.current = made.createdAt;
      madeLook.current = {
        name: choices.name,
        avatarUrl: choices.avatar ?? null,
        permissions: choices.permissions,
      };
      // Kept for its bot before New bot lets go of them: never in neither.
      const madeBot = { on: openedOn, botId, made: made.createdAt };
      if (tried) {
        formMade(tried.on, draft.id, madeBot, madeSetup.current, madeUnsent.current);
        // The Create is answered: the next press is a new one, whatever the dialog shows by then.
        attemptDone(tried, first, true);
      } else endForm(openedOn, draft.id);
      remember(first ? firstDraft(openedOn) : KEPT, null);
      if (opens) opensChat(botId);
      return made;
    } catch (error) {
      // A Create whose answer was lost keeps its id for the next try, and says so above Create.
      // New bot shows what it sent, the first request as it is now, on the step with Create; first
      // setup shows it all on its one step. One the window left goes again once it is back.
      if (tried) {
        if (!attemptStands(tried, first)) return null;
        const now = bridge.getState().connection;
        if (!open.current) {
          answeredAway(tried, first, { error }, now);
          return null;
        }
        // A refusal too: sent again under its id, its engine refuses it again, and that is said there.
        if (!matchesOpening(now)) {
          attemptHeld(tried, first);
          return null;
        }
        const next = attemptAfter(tried, error, first);
        if (next?.unconfirmed) {
          if (!first) {
            if (recall<Kept>(KEPT)?.step !== "account") setStep("account");
            setDraft((was) => ({ ...sent, request: was.request ?? "" }));
          }
          announce(unconfirmedWords(name));
          return null;
        }
      }
      if (tried || stands()) {
        keepFor(draft, openedOn);
        const said = error instanceof Error ? error.message : String(error);
        const changed = changedSince(said);
        // Unanswered engine requests are held above. First setup can show a known refusal here.
        if (changed !== undefined || (first && tried !== null)) setCreateRefused(changed ?? said);
        else if (first) setFirstRequestFailed(true);
        else {
          // Its card can't be used any more: what stands here is the person's own from now on, and
          // the next press makes an ordinary bot of it.
          if (isProposalRefused(said)) setDraft((was) => ({ ...was, suggested: undefined }));
          // A name another bot has, by the list the app holds, is said under the name, which
          // takes focus on its step. Anything else stays above Create, where it was pressed: a
          // bot made, then removed, too, whatever bot has its name since.
          if (!said.includes(MADE_THEN_REMOVED) && nameTaken(bots, "", sent.name)) {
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
  // Each starter on the account, model and effort Create sent. Its rows are shown at once, so
  // their pictures can be drawn.
  const beginStarters = (made: CreatedBot, sent: CreateChoices, botName: string) => {
    starterUse.current = {
      account: sent.account,
      provider: sent.provider,
      model: sent.model,
      effort: sent.effort,
      permissions: sent.permissions,
      reviewed: sent.reviewed,
      stamp: { gatewayId: openedOn, target },
    };
    starterSent.current = sent;
    flushSync(() => setMadeFirst({ botId: made.botId, name: botName }));
    setStartersBusy(true);
    announce(`Created ${botName}. Adding the starter bots`);
  };
  const makeOne = async (starter: StarterBot, retry = false): Promise<StarterRow> => {
    const use = starterUse.current;
    if (!use) return { at: "failed", reason: "Nothing was sent." };
    const pressed = starterSent.current;
    if (pressed && costChanged(pressed, bridge.getState().accounts))
      return { at: "failed", reason: COST_CHANGED };
    let avatar = starterPictures.current[starter.id] ?? null;
    if (avatar === null) {
      avatar = await pictureFor(
        { choice: starter.picture, upload: null },
        startersRef.current?.querySelector(`[data-starter="${starter.id}"] svg`),
      );
      starterPictures.current[starter.id] = avatar;
    }
    if (!avatar) return { at: "failed", reason: PICTURE_NOT_DRAWN };
    if (!plan.current) return makeStarter(bridge, starter, use, avatar);
    const id = retry
      ? await starterLeft(bridge, use.stamp, plan.current, starter.id)
      : starterId(plan.current, starter.id);
    if (id === null) return { at: "added" };
    if (!id || !stands()) return { at: "failed", reason: NOT_CONFIRMED };
    return makeStarter(bridge, starter, use, avatar, id);
  };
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
    if (allAdded) {
      forgetStarters(plan.current);
      opensChat(botId);
    } else announce("Some starter bots weren’t added");
  };
  const retryStarter = async (id: StarterBotId) => {
    if (!madeFirst || pending.current || !stands()) return;
    const use = starterUse.current;
    if (!use) return;
    pending.current = true;
    setStartersBusy(true);
    const before = starterRows[id];
    try {
      await tryStarterAgain(id, before, {
        make: (starter) => makeOne(starter, true),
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
  // Beside the first bot where an account is chosen for it.
  const startersShown =
    first &&
    madeFirst === null &&
    startersOffered({
      admin,
      here: canSubmitHere,
      ready,
      account: firstChoice !== null,
      recovering: false,
    });
  // A Create that waits comes due once a bot is listed that wasn't when it went (#3734), or its
  // engine is on a new connection (#3931). Nothing listed says which Create made a bot, so the same
  // Create goes again by itself, under its own id: the engine answers with the bot that id made,
  // never one matched by name, and the dialog finishes as the press would have, first setup's
  // starters with it. The bot opens, and the request its press sent goes once: never an edit made
  // since, which waits in its message field.
  // Before paint, so the note that it may not have been made never shows beside it.
  // Only on the engine it was sent to, and only while what its press chose can still be sent.
  const finishing =
    held &&
    comesDue(own, bots, connection) &&
    showAccounts &&
    accountsReady(state) &&
    heldUsable &&
    !preparing &&
    canSubmitHere &&
    admin;
  useLayoutEffect(() => {
    if (finishing) void create(false, own.request);
    // Once each time it comes due: the try lists the new bot as seen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishing]);
  // Its note is for its own engine: with the window on another one, nothing is told of it there.
  const elsewhere = connection.gatewayId !== null && connection.gatewayId !== openedOn;
  const unconfirmed = held && !preparing && !finishing && !elsewhere;
  const cannotGo = costs ? costChangedWords(name) : choiceGoneWords(name);
  const unconfirmedLine = heldLost || costs ? cannotGo : unconfirmedWords(name);

  const notCreated = createRefused && !preparing && (
    <Note tone="danger" testId="create-not-sent">
      <p>{createRefusedWords(name, createRefused)}</p>
      {changedSince(createRefused) !== undefined && (
        <LookAgain onLooked={() => setCreateRefused(null)} />
      )}
    </Note>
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
      onClick={askToClose}
    >
      <CloseIcon />
    </button>
  );
  /** What was said of the name it had no longer counts. */
  const nameEdited = () => {
    setNameRefused(null);
    setNameAsked(false);
    // It named the bot by the name it had.
    setCreateRefused(null);
  };
  const projectWaiting = project !== null && (!mayPreview || (first && !ready));
  const folder = (mayPreview || project) && (
    <FromFolder
      key={openedOn}
      state={state}
      busy={readingFolder}
      onBusy={setReadingFolder}
      disabled={preparing || held || projectWaiting}
      project={project}
      change={(next) => {
        if (!next || project) {
          if (!next) nameEdited();
          return setProject(next);
        }
        const current = latest.current;
        // Even an otherwise blank form needs the same id the next time it opens.
        if (first) {
          if (!recall(firstDraft(openedOn)))
            remember(firstDraft(openedOn), {
              ...current,
              target,
              url: gateway,
              gatewayId: openedOn,
            });
        } else remember(KEPT, { draft: current, step });
        nameEdited();
        setProject({
          ...next,
          name:
            editedName.current ||
            current.typedName ||
            (current.name.trim() && !(first && current.name === FIRST_BOT_NAME))
              ? current.name
              : next.name,
          job: editedJob.current || jobGiven(current.job) ? current.job : next.job,
        });
      }}
    />
  );
  const editName = (value: string) => {
    if (project) setProject({ ...project, name: value });
    else {
      editedName.current = true;
      setDraft((was) => ({ ...was, name: value, typedName: true }));
    }
    nameEdited();
  };
  const jobLabel = (
    <div className="b-job-label">
      <label htmlFor="b-job">{JOB_PROMPT}</label>
      {!project && (
        <Select
          label="Choose a job"
          labelShown={false}
          value={idea ?? ""}
          choices={[
            { value: "", label: "Write my own" },
            ...JOB_IDEAS.map(({ title }) => ({ value: title, label: title })),
          ]}
          disabled={preparing || held}
          onChoose={(title) => setDraft((was) => ({ ...was, ...chooseJob(was, title) }))}
        />
      )}
    </div>
  );
  // Runs on owns the choice. Back shows what this draft would do, including a blocked choice.
  const jobPermission =
    provider && !canAskFirst
      ? DECIDES_WORDS.text(agentWord(provider))
      : permitted === "full"
        ? worksFreeLine(runsOn)
        : (cantAsk ?? askFirstLine(name, provider, true));
  // New bot's job field. First setup offers the same one, which may be left empty there.
  const jobField = (optional: boolean) => (
    <textarea
      ref={jobRef}
      className="input b-job"
      id="b-job"
      data-keeps-words=""
      rows={optional ? 1 : 2}
      placeholder={JOB_EXAMPLE}
      value={formJob}
      disabled={preparing || held || projectWaiting}
      aria-invalid={jobSaid !== null || undefined}
      aria-describedby={
        [
          jobSaid !== null && "b-job-error",
          firstAccess && "b-first-access",
          !optional && connection.engine && "b-job-permission",
        ]
          .filter(Boolean)
          .join(" ") || undefined
      }
      onChange={(event) => {
        const job = event.target.value;
        if (project) setProject({ ...project, job });
        else {
          editedJob.current = true;
          setDraft((was) => ({ ...was, job }));
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey && !composing(event)) {
          event.preventDefault();
          // A held key makes no bot (#5578).
          if (event.repeat) return;
          if (optional) void create();
          else toAccount();
        }
      }}
    />
  );
  const nameError = nameSaid !== null && (
    <p className="b-field-error" id="b-name-error" role="alert">
      {nameSaid}
    </p>
  );
  const jobError = jobSaid !== null && (
    <p className="b-field-error" id="b-job-error" role="alert">
      {jobSaid}
    </p>
  );
  const nameState = {
    ref: nameRef,
    "aria-invalid": nameSaid !== null ? true : undefined,
    "data-refused": nameSaid !== null ? "" : undefined,
    "aria-describedby": nameSaid !== null ? "b-name-error" : undefined,
    onChange: (event: ChangeEvent<HTMLInputElement>) => editName(event.target.value),
  };
  const back = (label: string, to: () => void) => (
    <button type="button" className="icon-button b-back" aria-label={label} onClick={to}>
      <BackIcon />
    </button>
  );
  // An agent whose own step is still open is set up there, and the page comes back here.
  const onSetUp = canSetUp
    ? (agent: EngineAgentKind) => {
        if (requestAgentsPage(agent, "new-bot")) onClose();
      }
    : undefined;
  // The agents that page has a row for, while the computer they'd be installed on is there.
  const installs =
    canSetUp && canSubmitHere ? (state.engineAgents ?? []).map((each) => each.agent) : [];
  // One that is signed out: its own page signs it in, and what was typed is kept meanwhile.
  const signIn = (account: GatewayAccount) =>
    canSetUp &&
    canSubmitHere &&
    !held &&
    newBotState(account, computer) === "Not signed in" &&
    !awaitsLook(account, computer)
      ? () => {
          if (isAgentsOwn(account)) {
            if (requestAgentsPage(account.provider as EngineAgentKind, "new-bot")) onClose();
          } else if (requestProvidersPage(account.id)) onSubscription();
        }
      : undefined;
  // The one chosen has it under Create. With none ready, an agent's own is signed in from its row
  // or the list of agents.
  const signsInBelow = (chosen: GatewayAccount, anyReady: boolean) =>
    signIn(chosen) !== undefined && (anyReady || !isAgentsOwn(chosen));
  const signInTo = (chosen: GatewayAccount | null, anyReady: boolean) =>
    chosen !== null &&
    signsInBelow(chosen, anyReady) && (
      <button type="button" className="button" data-size="lg" onClick={signIn(chosen)}>
        {FIRST_RUN_WORDS.signIn}
      </button>
    );
  // Every other one that is signed out has it in its row, while its computer is there.
  const rowSignIn =
    (chosen: GatewayAccount | null, anyReady: boolean) => (account: GatewayAccount) =>
      !canSubmitHere ||
      (isAgentsOwn(account) && !installs.some((agent) => agent === account.provider)) ||
      (account.id === chosen?.id && signsInBelow(chosen, anyReady))
        ? undefined
        : signIn(account);
  // Where no agent is ready, the way to the welcome's list of agents to set up: the one thing the
  // dialog asks for then, filled, while Create stays off.
  const setUpAgents = canSetUp && (
    <button
      type="button"
      className="button"
      data-variant="primary"
      data-size="lg"
      onClick={() => {
        if (requestAgentsPage(null, "new-bot")) onClose();
      }}
    >
      Set up an agent
    </button>
  );

  // A saved New bot form can reopen in first setup after the last bot is removed.
  // Create draws the chosen creature from this preview.
  const smallPicture = (
    <>
      <PicturePreview
        draft={shown}
        label={first ? `${name}'s picture` : null}
        previewRef={previewRef}
        small
      />
      {pictureFailed && (
        <div className="b-upload">
          <p className="b-field-error" role="alert">
            {pictureError}
          </p>
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-size="sm"
            ref={defaultPicture}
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
    </>
  );

  if (nowhere) {
    // As a sentence names this computer; the bots' own is this one too where they run on it.
    const here = connection.otherComputer?.here ?? computer;
    const on = botHomes?.find((each) => each.current);
    const there = on === undefined || on.thisMac || on.kind === "here" ? here : on.name;
    head = (
      <header className="b-head">
        <h2 id="create-title" tabIndex={-1}>
          New bot
        </h2>
        {close}
      </header>
    );
    body = <p className="b-lead">{OWN_MARK_WORDS.noBots(here, there)}</p>;
  } else if (first && madeFirst !== null) {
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
          rows={starterRows}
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
          if (!stands()) return;
          forgetStarters(plan.current);
          onCreated(
            madeFirst.botId,
            undefined,
            madeSetup.current,
            madeUnsent.current,
            madeAt.current,
          );
        }}
        data-testid="create"
      >
        {startersBusy ? "Adding starter bots…" : `Open ${madeFirst.name}`}
      </button>
    );
  } else if (first) {
    // With no request, the single button names the bots it makes.
    const plainCreate = createLabel(startersShown ? ticked.length : 0);
    const making = startersShown ? ticked.length + 1 : 1;
    const asking = requestGiven(draft.request ?? "");
    const createOff =
      readingFolder ||
      preparing ||
      !canSubmitHere ||
      !admin ||
      permissionNeeded ||
      modelGone ||
      (held ? !heldUsable : firstModelId === null || cantAsk !== null);
    const firstAccount =
      firstChoice?.account ?? accounts.accounts.find((each) => each.id === firstPick) ?? null;
    const anyReady =
      candidates.length > 0 || (suggestions !== accounts && firstBotModel(accounts, null) !== null);
    head = (
      <header className="b-head">
        <h2 id="create-title" tabIndex={-1}>
          Make your first bot
        </h2>
        {close}
      </header>
    );
    const firstFields = (
      <>
        <label className="b-field">
          Name
          <input
            className="input"
            data-keeps-words=""
            autoComplete="off"
            maxLength={40}
            placeholder={FIRST_BOT_NAME}
            value={formName}
            disabled={preparing || held || projectWaiting}
            {...nameState}
          />
        </label>
        {nameError}
        <div className="b-field">
          {jobLabel}
          {jobField(true)}
          {jobError}
          {firstAccess && (
            <p className="b-hint" id="b-first-access">
              {firstAccess}
            </p>
          )}
        </div>
        {folder}
      </>
    );
    body = (
      <>
        {!canSubmitHere || !admin || !ready ? (
          <>
            {engineWait(!canSubmitHere || !admin ? cantMake : "looking")}
            {project && <div className="b-create-options">{firstFields}</div>}
          </>
        ) : (
          // Every account, one that can't answer saying why: the person chooses among the others.
          <>
            <div className="b-create-options" ref={options}>
              {draft.picture && smallPicture}
              {firstFields}
              <AccountChoices
                label="Subscription"
                list={accounts.accounts}
                accounts={accounts}
                bots={bots}
                chosen={
                  pickAgain ? null : (heldChoices?.account ?? firstChoice?.account.id ?? firstPick)
                }
                onChoose={chooseFirstAccount}
                disabled={preparing || (held && !stuck)}
                gatewayLine=""
                now={clock}
                engine={{
                  ...{ computer, onSetUp, installs, showUsedUp: true },
                  signIn: rowSignIn(firstAccount, anyReady),
                }}
              />
            </div>
            <div className="b-create-review">
              {firstModelField || firstModelWords}
              {permission}
              {provider && !canAskFirst && <DecidesItselfRow agent={provider} />}
              {provider && canAskFirst && (
                <>
                  {askFirstChoice(preparing || held)}
                  {cantAsk !== null && notYet === null && <AgentUpdate agent={provider} />}
                </>
              )}
              {accounts.accounts.length > 0 && (
                <FirstRequestField
                  bot={name}
                  job={formJob}
                  request={draft.request ?? ""}
                  plain={plainCreate}
                  count={making}
                  grow
                  disabled={preparing}
                  onChange={(request) => setDraft((was) => ({ ...was, request }))}
                />
              )}
            </div>
            {startersShown && (
              <StarterGroup
                ticked={ticked}
                rows={null}
                disabled={preparing || held}
                onTick={(id, on) => {
                  const next = withStarter(ticked, id, on);
                  setTicked(next);
                  keepFirstDraft(draft, signedIn, next);
                }}
                onRetry={() => {}}
                groupRef={startersRef}
              />
            )}
          </>
        )}
        {notCreated}
        {firstRequestFailed && (
          <Note tone="danger">
            <p>
              Clawtrate couldn’t confirm that the bot was created. Check the bot list before trying
              again.
            </p>
          </Note>
        )}
      </>
    );
    // Create stands where an account is to be chosen, off until one that can answer is: the line
    // under it says why.
    const offered = ready && canSubmitHere && admin;
    const line = offered
      ? firstGone && !held && draft.named !== undefined && anyReady
        ? goneLine(draft.named)
        : (engineCreateLine(firstAccount, anyReady, computer, nameOf(firstAccount)) ??
          (firstOpenCode && firstModelId === null && !held
            ? firstShown
              ? "OpenCode no longer lists that model at that cost. Choose a model again."
              : "Choose a model for this bot."
            : null))
      : null;
    foot = (
      <>
        {waitingForEngine && waitExpired && (
          <button type="button" className="button" onClick={retryEngine}>
            Try again
          </button>
        )}
        {offered && overCreate(firstNoted)}
        {unconfirmed && (
          <Note tone="warn" testId="create-unconfirmed">
            <p>{unconfirmedLine}</p>
          </Note>
        )}
        {(firstChoice || offered) && (
          <div className="b-create-pair">
            {asking && !preparing && (
              <button
                type="button"
                className="button"
                data-variant="quiet"
                data-size="lg"
                disabled={createOff}
                onClick={() => void create(false)}
                data-testid="create-only"
              >
                {CREATE_ONLY}
              </button>
            )}
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-size="lg"
              disabled={createOff}
              onClick={() => void create(asking)}
              data-testid="create"
            >
              {preparing ? "Creating…" : asking ? askLabel(making, name) : plainCreate}
            </button>
          </div>
        )}
        {line && !preparing && (
          <p className="b-hint" role="status" style={{ textAlign: "center", margin: 0 }}>
            {line}
          </p>
        )}
        {offered &&
          !preparing &&
          (signInTo(firstAccount, anyReady) ||
            (!anyReady &&
              !accounts.accounts.some((each) => awaitsLook(each, computer)) &&
              setUpAgents))}
      </>
    );
  } else if (step === "look") {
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
          data-keeps-words=""
          autoComplete="off"
          maxLength={40}
          placeholder={suggestedName || "Name"}
          value={formName}
          disabled={projectWaiting}
          {...nameState}
          onKeyDown={(event) => {
            if (composing(event)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              // On to the job while it's empty; else on, but not while a picture is being read.
              if (!jobGiven(formJob)) jobRef.current?.focus();
              else toAccount();
            }
          }}
        />
        {nameError}
        {jobLabel}
        {jobField(false)}
        {jobError}
        {connection.engine && (
          <p className="b-hint" id="b-job-permission" data-testid="permission-line">
            {jobPermission}
          </p>
        )}
        {folder}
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
        disabled={readingFolder || projectWaiting || pictureBusy || nameRefused !== null}
        onClick={toAccount}
      >
        {pictureBusy ? "Reading the picture…" : "Next"}
      </button>
    );
  } else {
    head = (
      <header className="b-head">
        {/* Not while a Create may make the bot: what it sent stays as it is shown. */}
        {!holding && back("Back to the picture", () => setStep("look"))}
        <h2 id="create-title" tabIndex={-1}>
          Runs on
        </h2>
        {close}
      </header>
    );
    const loading = accounts.status === "loading" || accounts.status === "idle";
    // Why Create is off for want of an account that can answer.
    const chosenAccount = accounts.accounts.find((each) => each.id === draft.account) ?? null;
    const anyReady = accounts.accounts.some((each) => mayAnswer(each, computer));
    const wentAway =
      chosenAccount === null && anyReady && !held && draft.named !== undefined
        ? goneLine(draft.named)
        : null;
    const line =
      !loading &&
      accounts.accounts.length > 0 &&
      (chosenAccount !== null || draft.account !== null || wentAway !== null || !anyReady)
        ? (wentAway ?? engineCreateLine(chosenAccount, anyReady, computer, nameOf(chosenAccount)))
        : null;
    // An agent that listed its models offers them; one with only its default says it in words.
    const listed = provider !== null && modelsOf(offered, provider).length > 1;
    const machines =
      homes ??
      (homeId !== botHomeId && botHomeId
        ? [
            {
              id: botHomeId,
              name: computer,
              kind: "here" as const,
              connected: connection.status === "connected",
            },
          ]
        : null);
    const intro = (
      <>
        {smallPicture}
        {machines ? (
          <>
            <p className="b-lead">Choose where {name} lives and which subscription it uses.</p>
            <div className="b-field b-machine">
              <Select
                label="Machine"
                value={homeId ?? ""}
                none="Choose a machine"
                choices={machines.map((each) => ({
                  value: each.id,
                  label: each.connected
                    ? homeLabel(each)
                    : `${homeLabel(each)} · ${"engineUpdate" in each && restarts(each) ? OTHER_WORDS.restartingWord : "Offline"}`,
                }))}
                onChoose={(id) => void chooseHome(id)}
                disabled={preparing || held}
              />
            </div>
            {showAccounts && accounts.accounts.length > 0 && (
              <h4 className="b-group">Subscriptions</h4>
            )}
          </>
        ) : (
          <p className="b-lead">Choose the subscription {name} runs on.</p>
        )}
      </>
    );
    const subscriptions = (
      <div className="b-create-options" ref={options}>
        {intro}
        {loading && (
          <div aria-busy="true" aria-label="Loading subscriptions" data-testid="accounts-loading">
            <div className="skeleton" style={{ height: 58, width: "100%" }} />
            <div className="skeleton" style={{ height: 58, width: "100%" }} />
            <div className="skeleton" style={{ height: 58, width: "100%" }} />
          </div>
        )}
        {!loading && accounts.accounts.length === 0 && (
          <div className="work-empty" data-testid="no-accounts">
            <span className="empty-mark">
              <LockIcon />
            </span>
            <h4>No subscriptions yet</h4>
            <p>{`To run ${name}, set up an agent on ${computer}.`}</p>
            {canSetUp && (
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
          </div>
        )}
        <AccountChoices
          label="Subscriptions"
          list={loading ? [] : accounts.accounts}
          accounts={accounts}
          bots={bots}
          chosen={pickAgain ? null : draft.account}
          onChoose={choose}
          disabled={!admin || (holding && !stuck)}
          gatewayLine=""
          now={clock}
          engine={{
            computer,
            onSetUp,
            installs,
            showUsedUp: true,
            signIn: rowSignIn(chosenAccount, anyReady),
          }}
        />
      </div>
    );
    const review = (
      <div className="b-create-review">
        {provider && !listed && (
          // The one model an account has, in words: nothing to open.
          <>
            <h4 className="b-group">Model</h4>
            <p className="b-model-plain" data-testid="model-plain">
              {draft.model !== null && modelWords(provider, draft.model, modelRow)}
            </p>
          </>
        )}
        {provider && listed && (
          <>
            <h4 className="b-group">Model</h4>
            <ModelPair
              accounts={offered}
              choiceOnly={!!startId}
              provider={provider}
              announce={announce}
              model={draft.model}
              list={list}
              effort={shownEffort}
              disabled={!admin || holding}
              onModel={(model, row) => {
                setWaitingFor(null);
                setDraft((was) => {
                  const effort = effortFor(row, was.effort);
                  return {
                    ...was,
                    model,
                    effort,
                    picked: { provider, model, effort, typed: row === undefined },
                  };
                });
              }}
              noteId={NOTE_ID}
              onEffort={(effort) => {
                setWaitingFor(null);
                setDraft((was) => {
                  const { model, picked } = was;
                  // Under another model, as where this subscription doesn't list the one picked.
                  const other =
                    picked !== undefined &&
                    (picked.provider !== provider || picked.model !== model);
                  if (!model || other) return { ...was, effort };
                  return { ...was, effort, picked: { ...picked, provider, model, effort } };
                });
              }}
            />
            {modelRow?.today && (
              <p className="b-hint" data-testid="model-today">
                {todayNote(modelRow.today)}
              </p>
            )}
          </>
        )}
        {modelGone && (
          <p className="b-field-error" role="status">
            OpenCode no longer lists this model. Choose another model.
          </p>
        )}
        {permission}
        {provider && !canAskFirst && <DecidesItselfRow agent={provider} />}
        {provider && canAskFirst && (
          <>
            {askFirstChoice(holding)}
            {cantAsk !== null && notYet === null && <AgentUpdate agent={provider} />}
          </>
        )}
        {admin && !loading && accounts.accounts.length > 0 && (
          <FirstRequestField
            bot={name}
            job={formJob}
            request={draft.request ?? ""}
            disabled={preparing}
            onChange={(request) => setDraft((was) => ({ ...was, request }))}
          />
        )}
      </div>
    );
    body = !showAccounts ? (
      intro
    ) : (
      <>
        {subscriptions}
        {review}
      </>
    );
    const waitingForHome = () => {
      if (!choosingMachine)
        return admin && canSubmitHere ? engineWait("looking") : engineWait(cantMake);
      if (
        !homeId ||
        (!home && homeId !== botHomeId) ||
        (homeId === botHomeId && connection.error?.code === "DEVICE_SESSION_ENDED")
      )
        return (
          <p className="b-hint" role="status">
            That machine is no longer available. Choose another.
          </p>
        );
      if (
        home?.connected === false ||
        (homeId === botHomeId && (connection.status !== "connected" || connection.saved))
      )
        return (
          <>
            <p className="b-hint" role="status">
              Reconnect or choose another machine.
            </p>
            <button
              type="button"
              className="button"
              onClick={() => void bridge.send({ type: "retryBotHome", homeId }).catch(() => {})}
            >
              Reconnect
            </button>
          </>
        );
      if (focus === "pending" || focus === "accepted")
        return <Wait>Connecting to {home ? homeInside(home) : computer}…</Wait>;
      if (!canSubmitHere) {
        const resume = !focus && home && homeId !== botHomeId;
        return (
          <>
            {!resume && (
              <p className="b-hint" role="status">
                Couldn’t confirm this machine. Try again or choose another.
              </p>
            )}
            <button type="button" className="button" onClick={() => void chooseHome(homeId)}>
              {resume ? `Use ${homeInside(home)}` : "Try again"}
            </button>
          </>
        );
      }
      if (!admin)
        return (
          <p className="b-hint" role="status">
            You can’t create bots on this machine. Choose another.
          </p>
        );
      return (
        <>
          <Wait>Checking subscriptions…</Wait>
          {!loading && (
            <button type="button" className="button" onClick={refresh}>
              Try again
            </button>
          )}
        </>
      );
    };
    const asking = requestGiven(draft.request ?? "");
    const createOff =
      preparing ||
      !canSubmitHere ||
      permissionNeeded ||
      modelGone ||
      (held
        ? !heldUsable
        : !draft.account ||
          !listedChoice ||
          !draft.model ||
          !jobGiven(formJob) ||
          cantAsk !== null);
    foot = !showAccounts ? (
      waitingForHome()
    ) : !admin ? (
      engineWait(cantMake)
    ) : (
      <>
        {typedRow
          ? overCreate(typedRow, "typed-model-note")
          : overCreate(
              provider && listed
                ? modelMenu(offered, provider, draft.model, !!startId).row
                : undefined,
            )}
        {notCreated}
        {unconfirmed && (
          <Note tone="warn" testId="create-unconfirmed">
            <p>{unconfirmedLine}</p>
          </Note>
        )}
        {/* Keep both actions on one row when the person types a request. */}
        <div className="b-create-pair">
          {asking && !preparing && (
            <button
              type="button"
              className="button"
              data-variant="quiet"
              data-size="lg"
              disabled={createOff}
              onClick={() => void create(false)}
              data-testid="create-only"
            >
              {CREATE_ONLY}
            </button>
          )}
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="lg"
            disabled={createOff}
            onClick={() => void create(asking)}
            data-testid="create"
          >
            {preparing ? "Creating…" : asking ? CREATE_AND_ASK : CREATE}
          </button>
        </div>
        {line && (
          <p className="b-hint" role="status" style={{ textAlign: "center", margin: 0 }}>
            {line}
          </p>
        )}
        {!loading &&
          accounts.accounts.length > 0 &&
          (signInTo(chosenAccount, anyReady) || (!anyReady && setUpAgents))}
        {!canSubmitHere && engineWait("reconnecting")}
      </>
    );
  }

  return (
    <>
      <Dialog kind="create" labelledBy="create-title" onClose={askToClose} testId="new-bot">
        <div className="b-sheet" data-first={first || undefined}>
          {head}
          <div className="b-body">{body}</div>
          {foot && <footer className="b-foot">{foot}</footer>}
          {announcer}
        </div>
      </Dialog>
      {discarding && (
        <Confirm
          title={DISCARD_WORDS.title}
          text={SUGGESTION_UNSAVED}
          action={DISCARD_WORDS.action}
          cancel={DISCARD_WORDS.cancel}
          onCancel={() => setDiscarding(false)}
          onAction={cancel}
        />
      )}
    </>
  );
}
