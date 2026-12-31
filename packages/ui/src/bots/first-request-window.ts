// Create attempts and first requests held by this window. The shared Create command and words
// in first-request.ts also run on devices without browser storage or window locks.
import {
  MADE_THEN_REMOVED,
  newSendId,
  randomId,
  withModelsOf,
  type AccountsState,
  type Bot,
  type BotMade,
  type BotHome,
  type ClawtrateBridge,
  type ConnectionState,
  type CreatedBot,
  type DiscoveryState,
  type GatewayStamp,
} from "@clawtrate/core";
import { projectKey, recall, remember } from "./memory.ts";
import { modelsOf, newBotState } from "./words.ts";
import { keepRequest, requestIdOf, requestKept } from "./request-kept.ts";
import { endForm, freeForm, isBlank, saveForm, takeForm, type FormDraft } from "./bot-forms.ts";
import type { SetupAsk } from "./setup-ask.ts";
import {
  createRefusedWords,
  choiceGoneAwayWords,
  requestText,
  requestGiven,
  createOutcome,
  type CreateChoices,
  COST_CHANGED,
  costChanged,
  type CreateAttempt,
  DRAFT,
  firstDraft,
  type SuggestedBot,
} from "./first-request.ts";

/** The first request a draft holds, of either kind. */
const typedRequest = (typed: unknown) => {
  const draft = typed as { request?: string; draft?: { request?: string } } | null | undefined;
  return draft?.draft?.request ?? draft?.request ?? "";
};
/**
 * New bot's drafts put by, the latest last: that of a Create that failed once New bot was closed,
 * and one another Create's took the place of. New bot opens with the latest once it holds none.
 */
const putBy: unknown[] = [];

/** `typed` is New bot's draft again; one in its place is put by. */
function takeUp(typed: unknown): void {
  const other = recall(DRAFT);
  if (other === typed) return;
  const at = putBy.indexOf(typed);
  if (at >= 0) putBy.splice(at, 1);
  if (other !== null && !onlyTheCards(other)) putBy.push(other);
  remember(DRAFT, typed);
}

/** Whether New bot's draft came from a card, which keeps its words: the draft goes with the dialog. */
export const isSuggested = (kept: unknown): boolean =>
  (kept as { draft?: { suggested?: unknown } } | null)?.draft?.suggested !== undefined;

/** Whether the person changed what the card suggested, or added something of their own to it. */
export function suggestionChanged(kept: unknown): boolean {
  const draft = (kept as { draft?: FormDraft & { suggested?: SuggestedBot } } | null)?.draft;
  if (draft?.suggested === undefined) return false;
  const { suggested, picture = null, name, job, account = null, preset, picked } = draft;
  return (
    picture !== null ||
    // `picked` is the person's own model or effort. A subscription is their own too, unless New bot
    // chose it (`preset`).
    picked !== undefined ||
    (account !== null && preset !== true) ||
    name !== suggested.name ||
    job !== suggested.job ||
    !isBlank({ ...draft, name: "", job: "" })
  );
}
const onlyTheCards = (kept: unknown) => isSuggested(kept) && !suggestionChanged(kept);

/** Whether a suggestion the person changed is held here, open or put by: nothing on the disk has it. */
export const suggestionsHeld = (): boolean => [recall(DRAFT), ...putBy].some(suggestionChanged);

/**
 * New bot is opened from a bot's suggestion, filled in, or as it was left with changes of the
 * person's; a draft of the person's own, or a changed one of another card, is put by.
 */
export function openSuggested(suggested: SuggestedBot): void {
  const { name, job, proposal, on } = suggested;
  const left = [recall(DRAFT), ...putBy].find((kept) => {
    const its = (kept as { draft?: { suggested?: SuggestedBot } } | null)?.draft?.suggested;
    return its?.on === on && its.proposal.proposalId === proposal.proposalId;
  });
  if (left !== undefined && suggestionChanged(left)) return takeUp(left);
  takeUp({ draft: { name, job, suggested }, step: "look" });
}

/** New bot's draft as it opens on the engine `on`, the computer `homeId`. */
export function openedDraft<T>(on: string | null = null, homeId?: string): T | null {
  if (recall(DRAFT) === null) {
    // A changed suggestion waits for its own card.
    const at = putBy.findLastIndex((each) => !isSuggested(each));
    const typed = at < 0 ? null : putBy.splice(at, 1)[0];
    const before = typed === null ? takeForm(on) : null;
    // Its computer's from here on, wherever New bot opens next.
    remember(DRAFT, before === null ? typed : { draft: { ...before, homeId }, step: "look" });
  }
  return recall<T>(DRAFT);
}

const creates = new Map<string, CreateAttempt>();
/** The Creates sent and not answered yet, by their ids. */
const going = new Set<string>();
const keptAt = (on: string, first: boolean) => `${first ? "first" : "new"}\n${on}`;

let version = 0;
const listeners = new Set<() => void>();
function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}
export function onCreates(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const createsVersion = () => version;
/** A form is New bot's again (`freeForm`): one open with nothing in it takes it. */
export const formIsBack = (): void => changed();

function keep(attempt: CreateAttempt, first: boolean): CreateAttempt {
  creates.set(keptAt(attempt.on, first), attempt);
  changed();
  return attempt;
}

/** The Create kept for the engine `on`; none for another engine's, or before an engine is known. */
export const keptAttempt = (on: string | null, first = false): CreateAttempt | null =>
  (on === null ? undefined : creates.get(keptAt(on, first))) ?? null;

/** Whether `attempt` still stands: the one kept for its engine, not answered since. */
export const attemptStands = (attempt: CreateAttempt, first = false) =>
  keptAttempt(attempt.on, first)?.id === attempt.id;

/** Whether it was sent and its answer is still to come. */
export const createGoing = (attempt: CreateAttempt) => going.has(attempt.id);
/** Whether it waits to be finished: sent and not answered yet, or its answer was lost. */
export const createWaits = (attempt: CreateAttempt) => attempt.unconfirmed || createGoing(attempt);

/** The connection a try goes on: the engine, the target, and when it connected. */
export const connectionKey = (
  connection: Pick<ConnectionState, "gatewayId" | "target" | "connectedAt">,
) => `${connection.gatewayId}\n${connection.target}\n${connection.connectedAt}`;

/** The window is on the engine `on`: a Create of another goes again once it is back on that one. */
export function createsAway(on: string): void {
  for (const [at, attempt] of creates)
    if (attempt.on !== on && createWaits(attempt)) creates.set(at, { ...attempt, again: true });
  changed();
}

/** The attempt that stands on the engine `on`: none when it was sent to another. */
export const attemptOn = (attempt: CreateAttempt | null, on: string | null) =>
  attempt !== null && attempt.on === on ? attempt : null;

/**
 * The attempt a try sends under on the engine `on`, with the request it sends: the one standing
 * there, or a new one. One whose answer was lost goes with the choices its press made; any other
 * with those of this press. One that never went is its own form's alone: that form is still found by
 * its id, so another form's Create goes under a new one.
 */
export function attemptFor(
  standing: CreateAttempt | null,
  request: string,
  listed: readonly string[],
  on: string,
  choices: CreateChoices,
  first = false,
  tried?: string,
  form = attemptOn(standing, on)?.form,
): CreateAttempt {
  const there = attemptOn(standing, on);
  const own = there?.unconfirmed || there?.form === form ? there : null;
  const attempt = {
    id: own?.id ?? randomId(),
    ...(form === undefined ? {} : { form }),
    unconfirmed: own?.unconfirmed ?? false,
    request,
    listed,
    on,
    choices: own?.unconfirmed ? own.choices : choices,
    ...(own?.made === undefined ? {} : { made: own.made }),
    ...(tried === undefined ? {} : { tried }),
  };
  going.add(attempt.id);
  return keep(attempt, first);
}

/** The attempt sent again by itself, as it stands, with the bots listed as it goes. */
export function goAgain(
  attempt: CreateAttempt,
  listed: readonly string[],
  tried: string,
  first: boolean,
): CreateAttempt {
  const { again: _, ...stands } = attempt;
  going.add(attempt.id);
  return keep({ ...stands, listed, tried }, first);
}

/**
 * Whether the choices a Create was sent with can still be sent: its subscription listed, of the
 * same agent and able to answer, and its model still offered when the agent lists its models, at
 * the cost its press showed.
 * When they can't, a try would make a bot that differs from the one pressed for: none goes.
 */
export function choicesUsable(
  choices: CreateChoices,
  accounts: AccountsState,
  computer: string,
): boolean {
  if (accounts.status !== "ready") return false;
  const account = accounts.accounts.find((each) => each.id === choices.account);
  if (!account || account.provider !== choices.provider || newBotState(account, computer) !== null)
    return false;
  const models = modelsOf(withModelsOf(accounts, choices.account), choices.provider);
  return (
    (models.length === 0 ||
      choices.reviewed?.unlisted === true ||
      models.some((each) => each.id === choices.model)) &&
    !costChanged(choices, accounts)
  );
}

/** How often, and how long, a bot still being made is looked at before that waits for a connection. */
const MAKING_LOOK_MS = 1_000;
const MAKING_LOOKS = 20;

/** Wait for an in-progress Create before deciding whether to offer it again. */
export async function readMade(
  bridge: Pick<ClawtrateBridge, "invoke">,
  stamp: GatewayStamp,
  commandId: string,
): Promise<BotMade> {
  const read = (): Promise<BotMade> =>
    bridge
      .invoke({ type: "readBotMade", commandId, stamp })
      .catch(() => ({ kind: "unread" }) as const);
  let became = await read();
  for (let tries = 0; became.kind === "making" && tries < MAKING_LOOKS; tries += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, MAKING_LOOK_MS));
    became = await read();
  }
  return became;
}

/**
 * What became of a Create whose answer was lost and that can't go again as it was pressed: the
 * engine is only asked, by the Create's id, and makes nothing. `made`: the bot it made. `later`: not
 * known yet. `not-made`: none so far, or this engine can't say.
 */
async function createBecame(
  bridge: Pick<ClawtrateBridge, "getState" | "invoke">,
  attempt: CreateAttempt,
): Promise<{ made: CreatedBot } | "not-made" | "later"> {
  const { gatewayId, target } = bridge.getState().connection;
  if (gatewayId !== attempt.on) return "later";
  const became = await readMade(bridge, { gatewayId, target }, attempt.id);
  if (became.kind === "made") {
    const { botId } = became;
    const createdAt = bridge.getState().bots.find((bot) => bot.id === botId)?.createdAt;
    return { made: { botId, missing: [], ...(createdAt === undefined ? {} : { createdAt }) } };
  }
  return became.kind === "making" || became.kind === "unread" ? "later" : "not-made";
}

/**
 * Asks the engine which bot the Create `id` made, with a name no bot can have: an engine that never
 * had it makes none, now or when it still comes, for the id then has its answer.
 */
export const closeCreate = (id: string, provider: string, stamp: GatewayStamp) => ({
  ...{ type: "createBot" as const, name: " ", avatar: null, account: null },
  ...{ provider, model: "default", effort: null, permissions: "ask" as const },
  ...{ stamp, commandId: id },
});

/**
 * Ends a Create whose answer was lost and that can't go again as it was pressed (#7012): the bot it
 * made, or why it made none, now or later. Null when the engine hasn't said, or when `why`, asked
 * right before, gives no reason: what a look found can come after its answer. Then it stands.
 */
export async function endLost(
  bridge: Pick<ClawtrateBridge, "getState" | "invoke">,
  attempt: CreateAttempt,
  first: boolean,
  why: () => string | null,
): Promise<{ made: CreatedBot } | { refused: string } | null> {
  // Keep the request unsent even if the price returns while the engine looks up the bot.
  if (!attempt.ending && why() === COST_CHANGED)
    attempt = keep({ ...attempt, ending: COST_CHANGED }, first);
  const became = await createBecame(bridge, attempt);
  if (typeof became === "object") return became;
  const { gatewayId, target } = bridge.getState().connection;
  if (became === "later" || gatewayId !== attempt.on || !attemptStands(attempt, first)) return null;
  const { ending: _, ...before } = attempt;
  const ending = attempt.ending ?? why();
  if (ending === null) return null;
  keep({ ...attempt, ending }, first);
  const { id, choices } = attempt;
  const stamp = { gatewayId, target };
  try {
    return { made: await bridge.invoke(closeCreate(id, choices.provider, stamp)) };
  } catch (error) {
    const outcome = createOutcome(error);
    const said = error instanceof Error ? error.message : String(error);
    if (outcome === "refused") {
      // Only a refusal the engine kept closes the id: one it couldn't write down doesn't.
      const kept = await bridge
        .invoke({ type: "readBotMade", commandId: id, stamp })
        .catch(() => ({ kind: "unread" }) as const);
      if (!["refused", "removed", "older"].includes(kept.kind)) return null;
      return { refused: said.includes(MADE_THEN_REMOVED) ? said : ending };
    }
    // It never left: the Create may still go as it was pressed.
    if (outcome === "not-sent" && !attempt.ending && attemptStands(attempt, first))
      keep(before, first);
    return null;
  }
}

/**
 * Whether a Create can be finished: its choices can still be sent, or its bot was made already, so
 * nothing has to be (`madeAlready`).
 */
export const canFinish = (attempt: CreateAttempt, accounts: AccountsState, computer: string) =>
  attempt.made !== undefined ||
  (!attempt.ending && choicesUsable(attempt.choices, accounts, computer));

/**
 * The bot a Create made, where its choices can't be sent any more: the answer it had stands for
 * the one a try would get. Null while they can: the engine is asked again.
 */
export const madeAlready = (
  attempt: CreateAttempt | null,
  accounts: AccountsState,
  computer: string,
): CreatedBot | null =>
  attempt?.made !== undefined &&
  (attempt.ending === COST_CHANGED || !choicesUsable(attempt.choices, accounts, computer))
    ? attempt.made
    : null;

/**
 * Whether an unconfirmed Create should be tried again by itself: a bot is listed that wasn't when
 * its last try went, so it may be the one it made. Nothing listed says which Create made a bot, so
 * the try asks the engine, under the Create's own id: the engine answers with the bot that id
 * made, never one matched by name.
 */
export const listedSince = (attempt: CreateAttempt | null, bots: readonly { id: string }[]) =>
  attempt?.unconfirmed === true && bots.some((bot) => !attempt.listed.includes(bot.id));

/**
 * Whether a Create that waits goes again by itself now, on its engine: a bot was listed since
 * (`listedSince`), the engine is on a new connection, or it was left (`again`).
 */
export const comesDue = (
  attempt: CreateAttempt,
  bots: readonly { id: string }[],
  connection: Pick<ConnectionState, "gatewayId" | "target" | "connectedAt">,
) =>
  attempt.again === true ||
  (attempt.tried !== undefined && attempt.tried !== connectionKey(connection)) ||
  (createWaits(attempt) && listedSince({ ...attempt, unconfirmed: true }, bots));

/**
 * What stands after a Create failed: nothing once the engine refused it, so the next press is a
 * new Create; the same attempt when this try never went; marked unconfirmed when the answer was
 * lost, until a later try is answered.
 */
export function attemptAfter(
  attempt: CreateAttempt,
  error: unknown,
  first = false,
): CreateAttempt | null {
  const outcome = createOutcome(error);
  const next =
    outcome === "refused"
      ? null
      : outcome === "unconfirmed"
        ? { ...attempt, unconfirmed: true }
        : attempt;
  if (next === null) {
    attemptDone(attempt, first);
    return null;
  }
  going.delete(attempt.id);
  // The window left its engine while it went: it still goes again.
  const left = keptAttempt(attempt.on, first)?.again === true;
  return keep(left ? { ...next, again: true } : next, first);
}

/**
 * The bot was made, or the Create ended: the next New bot, or first setup, is a new Create. Its form
 * is one like any other again, unless its bot was made (`made`, `formMade`).
 */
export function attemptDone(attempt: CreateAttempt, first = false, made = false): void {
  if (!made && attempt.form !== undefined) freeForm(attempt.on, attempt.form);
  going.delete(attempt.id);
  if (attemptStands(attempt, first)) creates.delete(keptAt(attempt.on, first));
  changed();
}

/**
 * A Create answered where nothing can finish it (the window on another engine, or on a new
 * connection to its own), or left before it was: held as one whose answer was lost, so it goes
 * again on its engine under the same id, and finishes as the press would have. `made`: the bot it
 * was answered with.
 */
export function attemptHeld(
  attempt: CreateAttempt,
  first = false,
  made: CreatedBot | undefined = attempt.made,
): CreateAttempt {
  const { told: _, ...stands } = attempt;
  going.delete(attempt.id);
  return keep(
    { ...stands, unconfirmed: true, again: true, ...(made === undefined ? {} : { made }) },
    first,
  );
}

/** The Create the open New bot holds, by its id: that dialog finishes it, and nothing else does. */
let holder: string | null = null;
export const createHeld = (attempt: CreateAttempt) => holder === attempt.id;

/**
 * New bot, or first setup, holds the Create `attempt` while it is open: the draft it was left with
 * is New bot's again. Returns how it lets go: a Create that still waits keeps its draft with it,
 * so New bot opened on another engine meanwhile starts empty.
 */
export function holdCreate(attempt: CreateAttempt, first: boolean): () => void {
  holder = attempt.id;
  if (!first && attempt.typed !== undefined) takeUp(attempt.typed);
  return () => {
    holder = null;
    const kept = keptAttempt(attempt.on, first);
    if (kept?.id === attempt.id && createWaits(kept)) {
      const typed = recall(first ? firstDraft(attempt.on) : DRAFT) ?? undefined;
      if (!first) remember(DRAFT, null);
      keep({ ...kept, typed }, first);
    } else changed();
  };
}

/**
 * A try of `tried` answered with no dialog there to finish it (#3932, #3931): one its dialog sent
 * before it closed, or one that went by itself (`alone`). The bot made, its request and its unsent
 * words go to it by the shell, which leaves the person where they are. Refused, the shell says so,
 * and New bot opens with what was typed. A lost answer, or any that came with the window on another
 * engine, a refusal too, holds it to go again there; New bot opened on it since does that itself.
 */
export function answeredAway(
  tried: CreateAttempt,
  first: boolean,
  answer: { made: CreatedBot } | { error: unknown },
  now: Pick<ConnectionState, "gatewayId" | "target">,
  alone = false,
  /** Its model's cost changed since the press: its request waits in the bot's message field. */
  changed = false,
): void {
  // What its last press sent: New bot may have been opened, pressed and closed again since.
  const kept = keptAttempt(tried.on, first);
  if (kept?.id !== tried.id) return;
  const made = "made" in answer ? answer.made : undefined;
  if (createHeld(kept)) return void attemptHeld(kept, first, made);
  if ("made" in answer) {
    const { botId, createdAt } = answer.made;
    const request = changed || kept.ending === COST_CHANGED ? "" : kept.request;
    const stamp = { gatewayId: kept.on, target: now.target };
    const forBot = {
      bot: { on: kept.on, botId, made: createdAt },
      ask: firstRequestAsk(botId, request, stamp, kept),
      draft: unsentDraft(botId, request, typedRequest(kept.typed) || kept.request, kept.form),
    };
    const given = now.gatewayId === kept.on && madeAway.give(forBot);
    if (!given) return void attemptHeld(kept, first, made);
    formMade(kept.on, kept.form, forBot.bot, forBot.ask, forBot.draft);
    attemptDone(kept, first, true);
    if (first) remember(firstDraft(kept.on), null);
    return;
  }
  const { error } = answer;
  if (createOutcome(error) === "refused") {
    const why = error instanceof Error ? error.message : String(error);
    // Sent again under its id, its engine refuses it again, and that is said there.
    const said =
      now.gatewayId === kept.on &&
      failAway(kept, first, createRefusedWords(kept.choices.name, why));
    if (!said) attemptHeld(kept, first);
  } else if (alone) attemptAfter({ ...kept, unconfirmed: true }, error, first);
  else attemptHeld(kept, first);
}

/**
 * A Create no dialog holds ends with no bot: the shell says `why`, and New bot, or first setup,
 * opens with what was typed.
 */
function failAway(attempt: CreateAttempt, first: boolean, why: string): boolean {
  const { on, typed } = attempt;
  if (!createFailed.give({ why, on, first, typed })) return false;
  attemptDone(attempt, first);
  // A card keeps its own words.
  if (typed === undefined || onlyTheCards(typed)) return true;
  if (isSuggested(typed)) {
    putBy.push(typed);
    return true;
  }
  const draft = ((typed as { draft?: unknown }).draft ?? typed) as Partial<FormDraft>;
  if (draft.id !== undefined) saveForm(on, { ...draft, id: draft.id });
  if (first) remember(firstDraft(on), typed);
  else putBy.push(typed);
  return true;
}

/**
 * A lost Create no dialog holds, whose subscription can't be used any more: the shell says it
 * once, and it never goes by itself. It stands until New bot, which says why, is opened and closed.
 */
export function choiceGoneAway(attempt: CreateAttempt, first: boolean): void {
  const why = choiceGoneAwayWords(attempt.choices.name);
  if (createFailed.give({ why, on: attempt.on, first, waits: attempt.id }))
    keep({ ...attempt, told: true }, first);
}

/**
 * Whether what the shell says of a Create is still so: one it couldn't confirm waits, told, and
 * hasn't gone again or ended since. A refused one stays refused.
 */
export function notMadeStill({ on, first, waits }: NotMade): boolean {
  if (waits === undefined) return true;
  const kept = keptAttempt(on, first);
  return kept?.id === waits && kept.told === true;
}

/**
 * New bot is opened from what the shell said of a Create: with what was typed for that one, never
 * a draft begun since, which is put by. One that still waits brings its own (`holdCreate`), and
 * first setup keeps its own for each engine.
 */
export function openFrom({ first, typed }: NotMade): void {
  if (!first && typed !== undefined) takeUp(typed);
}

/**
 * Words typed in the request field that a press didn't send (#3734): a filled field with Create,
 * which sends nothing; words typed while a Create waited, for the Create that went by itself; an
 * edit made since a Create and ask press. Never sent by itself, they wait in the new bot's message
 * field for a press of their own. None when the field holds what was sent, or nothing.
 */
export type UnsentDraft = { botId: string; text: string; id: string; form?: string };

/** `form`: the form they are from. With nothing sent, they are what its request's id stands for. */
export function unsentDraft(
  botId: string,
  sent: string,
  field: string,
  form?: string,
): UnsentDraft | undefined {
  if (!requestGiven(field) || requestText(field) === requestText(sent)) return undefined;
  const id = form !== undefined && !requestGiven(sent) ? requestIdOf(form) : newSendId();
  return { botId, text: requestText(field), id, ...(form !== undefined && { form }) };
}

/**
 * The bot of the form `form` was made: its words are kept for that bot's chat, sent or not, and then
 * the form goes. With no room for them there the form stands, and the next start finds that bot by it.
 */
export function formMade(
  on: string,
  form: string | undefined,
  bot: MadeBot,
  ...words: (SetupAsk | UnsentDraft | undefined)[]
): void {
  if (form !== undefined) remember(projectKey(form), null);
  for (const each of words) keepRequest(bot, each);
  if (words.every((each) => each === undefined || requestKept(each.id))) endForm(on, form);
}

const placed = new WeakSet<UnsentDraft>();

/**
 * The words to put in the message field, once: the first time this carrier is placed, and null
 * every time after, so a conversation drawn again never puts them there twice.
 */
export function placeOnce(draft: UnsentDraft): string | null {
  if (placed.has(draft)) return null;
  placed.add(draft);
  changed();
  return draft.text;
}

/**
 * The first request of a bot made with Create and ask, sent once in its main conversation as soon
 * as it opens, on the connection New bot was read on (`setup-ask.ts`). On the engine its message
 * id comes from its form's (`attempt`), so the same form never sends it twice. None for a
 * blank request. Words the press didn't send go apart from it (`unsentDraft`).
 */
export function firstRequestAsk(
  botId: string,
  request: string,
  stamp: GatewayStamp,
  attempt: Pick<CreateAttempt, "id" | "form"> | null,
): SetupAsk | undefined {
  const text = requestText(request);
  if (text === "") return undefined;
  const { form } = attempt ?? {};
  const id = attempt ? requestIdOf(form ?? attempt.id) : randomId();
  return {
    ...{ botId, text, stamp, state: "send", id, request: true },
    ...(form !== undefined && { form }),
  };
}

/**
 * A bot as its engine made it (#3734): that engine (`on`), the bot's id, and when the engine made
 * it (`made`). A held Create's bot and a kept ask's bot are this one only.
 */
export type MadeBot = { on: string | null; botId: string; made: number | undefined };

/** What the window holds that says which bots there are, and on which engine. */
export type Listing = {
  connection: Pick<ConnectionState, "gatewayId">;
  bots: readonly Pick<Bot, "id" | "createdAt">[];
  discovery: Pick<DiscoveryState, "botsRead">;
};

/**
 * Where `bot` stands in the window now: the one check a held Create and a kept ask go through
 * before either is offered or sent (#3734). `here`: the window is on its engine, with that
 * engine's list, which lists it as it was made. `other`: that list has no such bot: it was
 * removed, or another was made under its id. `unknown`: the window isn't on its engine's list.
 * Only `here` is ever sent to. Where a gateway keeps no record of when it made a bot (`made`
 * unknown), its id alone is matched.
 */
export function madeBotNow(bot: MadeBot, now: Listing): "here" | "other" | "unknown" {
  const read = now.discovery.botsRead?.gatewayId ?? now.connection.gatewayId;
  if (bot.on !== now.connection.gatewayId || read !== bot.on) return "unknown";
  return now.bots.some(
    (each) => each.id === bot.botId && (bot.made === undefined || each.createdAt === bot.made),
  )
    ? "here"
    : "other";
}

/** The bot `botId` as the window lists it now, on its engine: what an ask taken now is for. */
export const madeBotOf = (botId: string, on: string | null, now: Listing): MadeBot => ({
  on,
  botId,
  made: now.bots.find((each) => each.id === botId)?.createdAt,
});

/** Words the shell holds for a new bot's message field, with the bot they are for. */
export type HeldDraft = { draft: UnsentDraft; bot: MadeBot };

/**
 * The words held once a bot is made with some unsent (`draft`): each bot's own, on its engine,
 * until they are put in its message field (`placeOnce`). Another bot made never clears them.
 */
export const draftTaken = (
  held: readonly HeldDraft[],
  draft: UnsentDraft,
  bot: MadeBot,
): HeldDraft[] => [
  ...held.filter(
    (each) => !placed.has(each.draft) && !(each.bot.on === bot.on && each.bot.botId === bot.botId),
  ),
  { draft, bot },
];

/**
 * The words for the main conversation of `botId` now: only the bot they were typed for, listed on
 * its engine as it was made (`madeBotNow`). A bot made again under its id gets none.
 */
export const draftHere = (
  held: readonly HeldDraft[],
  botId: string | undefined,
  now: Listing,
): UnsentDraft | null =>
  held.find((each) => each.bot.botId === botId && madeBotNow(each.bot, now) === "here")?.draft ??
  null;

/**
 * An ask the shell holds for a bot's main conversation, with the bot it is for. `away`: that bot
 * was made with New bot closed, so its conversation isn't opened, and the ask goes without it.
 */
export type HeldAsk = { ask: SetupAsk; bot: MadeBot; away?: true };

/** A bot made once New bot was closed: its first request and its unsent words, for the shell. */
export type MadeAway = { bot: MadeBot; ask: SetupAsk | undefined; draft: UnsentDraft | undefined };

/**
 * A Create that failed once New bot was closed: what is said, its engine, where it is said, and
 * whether it was first setup's. `typed`: the draft it was refused with. `waits`: the id of one that
 * couldn't be confirmed and still stands.
 */
export type NotMade = {
  why: string;
  on: string;
  first: boolean;
  typed?: unknown;
  waits?: string;
};

/** Whoever takes what a closed New bot leaves, one at a time; `give` is false when none takes it. */
function taker<T>() {
  let taking: ((given: T) => boolean) | null = null;
  return {
    set(take: (given: T) => boolean): () => void {
      taking = take;
      return () => {
        if (taking === take) taking = null;
      };
    },
    give: (given: T) => taking?.(given) ?? false,
  };
}

/** The shell, for a bot made with New bot closed (#3932). */
export const madeAway = taker<MadeAway>();
/** The shell, for a Create that failed with New bot closed (#3931). */
export const createFailed = taker<NotMade>();

/**
 * What the shell holds once a bot is made, or asked from its Settings (`ask`, none for a bot made
 * with nothing to send). A first request that wasn't sent yet stays, for its engine and bot, until
 * it goes or the person takes it away: neither another bot nor an ask to set its own bot up clears
 * it (#4436), only a newer request for that bot. Any other ask gives way, as the one ask held
 * always did.
 */
export function askTaken(held: readonly HeldAsk[], ask: SetupAsk | null, bot: MadeBot): HeldAsk[] {
  const kept = held.filter(
    (each) =>
      each.ask.request === true &&
      !(ask?.request && each.bot.on === bot.on && each.bot.botId === bot.botId),
  );
  return ask ? [...kept, { ask, bot }] : kept;
}

/**
 * The ask held for `botId` that the window may offer now: only while its bot is `here`
 * (`madeBotNow`). One for a bot removed, or made again under its id, is never offered. A bot can
 * have its first request and an ask to set up: one still to send goes first, once none is on its
 * way, and otherwise the request is the one offered.
 */
export function heldAskFor(held: readonly HeldAsk[], now: Listing, botId: string): HeldAsk | null {
  const its = held.filter(
    (each) => each.bot.botId === botId && madeBotNow(each.bot, now) === "here",
  );
  const next = its.some((each) => each.ask.state === "sending")
    ? undefined
    : its.find((each) => each.ask.state === "send");
  return next ?? its.find((each) => each.ask.request === true) ?? its[0] ?? null;
}

/** What is held once the ask `was` became `now`: let go once sent (null). */
export const askBecame = (held: readonly HeldAsk[], was: SetupAsk, now: SetupAsk | null) =>
  now === null
    ? held.filter((each) => each.ask !== was)
    : held.map((each) => (each.ask === was ? { ...each, ask: now } : each));

/**
 * Whether words of a new bot's first request wait where only this window's memory has them, so a
 * restart would lose them: an ask not sent, words not yet in the bot's message field, or a request
 * whose Create waits to go again. Not one on its way, which the app counts itself, nor one nobody
 * can send any more: its computer isn't listed, or its bot isn't there as it was made.
 */
export function requestWaits(
  asks: readonly HeldAsk[],
  drafts: readonly HeldDraft[],
  now: Listing & { botHomes?: readonly BotHome[] },
): boolean {
  const homes = now.botHomes ?? [{ gatewayId: now.connection.gatewayId }];
  const known = homes.every(({ gatewayId }) => typeof gatewayId === "string");
  const listed = (on: string | null) => !known || homes.some(({ gatewayId }) => gatewayId === on);
  const opens = (bot: MadeBot) => {
    if (!listed(bot.on)) return false;
    // Another computer's own list, read since it connected, says it as well as the one in use.
    const there = now.botHomes?.find(
      (home) => !home.current && home.gatewayId === bot.on && home.connected && home.tasksRead,
    );
    const at = there && {
      connection: { gatewayId: bot.on },
      bots: there.bots,
      discovery: { botsRead: null },
    };
    return madeBotNow(bot, at ?? now) !== "other";
  };
  return (
    asks.some(({ ask, bot }) => ask.request && ask.state !== "sending" && opens(bot)) ||
    drafts.some(({ draft, bot }) => !placed.has(draft) && opens(bot)) ||
    [...creates.values()].some(
      (attempt) =>
        attempt.unconfirmed &&
        !createGoing(attempt) &&
        [attempt.request, typedRequest(attempt.typed)].some(requestGiven) &&
        listed(attempt.on),
    )
  );
}
