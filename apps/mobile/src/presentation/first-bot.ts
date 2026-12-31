import {
  botMainConversation,
  encodeAvatarChoice,
  nameTaken,
  reviewOf,
  sameStamp,
  STARTER_BOTS,
  type ClawtrateState,
  type AvatarChoice,
  type GatewayAccount,
  type StarterBotId,
} from "@clawtrate/core";
import { accountIdOf, OutcomeUnknownError } from "@clawtrate/engine-client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createOutcome } from "../../../../packages/ui/src/bots/first-request.ts";
import {
  starterCommand,
  withStarter,
  type StarterUse,
} from "../../../../packages/ui/src/bots/starter-make.ts";
import {
  engineCreateLine,
  FIRST_BOT_NAME,
  stillLooking,
  uncheckedAgent,
} from "../../../../packages/ui/src/bots/words.ts";
import { asksNotYetLine, notYetOn } from "../../../../packages/ui/src/bots/asks-not-yet.ts";
import { sentText } from "../../../../packages/ui/src/menu-rows.ts";
import { botListStamp, editStamp } from "../../../../packages/ui/src/stamp.ts";
import { makesBots } from "../../../../packages/ui/src/whose.ts";
import { useAgentSignIn } from "../agent-sign-in.ts";
import type { FirstBotDraft } from "../drafts.ts";
import { READS_STORE } from "../reads-store.ts";
import { useRuntime } from "../runtime.ts";
import type { PhoneAsk } from "../setup-asks.ts";
import {
  accountPlan,
  botAccounts,
  createFailedWords,
  drawBotPicture,
  engineCreate,
  newBotFoot,
  noAccountsOn,
  offersFreeModels,
  PICTURE_FAILED,
  firstLook,
  type TriedCreate,
} from "./new-bot.ts";

export const FIRST_DRAFT = "first-bot";
const initial = (picture: AvatarChoice): FirstBotDraft => ({
  name: FIRST_BOT_NAME,
  picture,
  account: null,
  /** The person's yes to a bot that works without asking, where its agent can't ask yet. */
  full: false,
});
type Offer = { botId: string; agent: string; use: StarterUse };
type Attempt = {
  pairingId: string | undefined;
  name: string;
  text: string;
  agent: string;
  use: StarterUse;
  botId?: string | undefined;
};
type Row =
  | { at: "creating" | "added" }
  | {
      at: "failed";
      reason: string;
      botId: string | undefined;
      uncertain?: boolean;
      confirm?: boolean;
    };

function reserved(error: unknown): string | undefined {
  if (error instanceof Error && "made" in error && Array.isArray(error.made)) return error.made[0];
}

function canMake(state: ClawtrateState) {
  const { connection, discovery } = state;
  return (
    connection.engine &&
    connection.canManage &&
    connection.canOperate &&
    makesBots(state) &&
    discovery.status === "ready" &&
    botListStamp(connection, discovery)
  );
}

// The screen can unmount while the phone folds or the engine publishes the new bot.
export function useFirstBot(state: ClawtrateState, created: (id: string, ask: PhoneAsk) => void) {
  const { client, send, drafts, redact, sample, work, simulator } = useRuntime();
  const [blank, setBlank] = useState(() => initial(firstLook(simulator)));
  const [working, setWorking] = useState(false);
  /** What the last press's failure says, its picture's or its Create's. */
  const [problem, setProblem] = useState<string | null>(null);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [ticked, setTicked] = useState<StarterBotId[]>([]);
  const [progress, setProgress] = useState<Partial<Record<StarterBotId, Row>>>({});
  const interrupted = useRef<Attempt | null>(null);
  const tried = useRef<TriedCreate | null>(null);
  const pending = useRef(false);
  const shown = !sample && canMake(state);
  // Opening the browser can drop the connection and unmount Home until the phone comes back.
  const signIn = useAgentSignIn(state);
  const { connection, accounts } = state;
  const key = "clawtrate.starters." + connection.gatewayId;
  const { pairingId } = connection;
  const field = drafts.place(connection, FIRST_DRAFT).key;
  const save = (form: FirstBotDraft | null) => drafts.setFirstBot(field, form, redact);
  const saved = useSyncExternalStore(drafts.subscribe, () => drafts.firstBot(field));
  const hasWords = useSyncExternalStore(drafts.subscribe, () => !!drafts.get(field));
  const onPhone = (form: FirstBotDraft | null | undefined) =>
    form && form.pairingId === pairingId ? form : { ...blank, pairingId };
  const draft = onPhone(saved);

  function openChat(attempt: Attempt, botId: string, automatic: boolean) {
    const { text, agent, use } = attempt;
    tried.current = null;
    // Kept as a sent message's words are until they are in the chat: if iOS ends the app first,
    // they come back to the bot's main chat box. `hold` empties that box: words typed there stay.
    const main = botMainConversation(botId, client.store.get().tasksByBot[botId]).key;
    const box = drafts.place(connection, main).key;
    const [typed, chip] = [drafts.get(box), drafts.chip(box)];
    const held = drafts.hold(box, text);
    if (typed || chip) drafts.set(box, typed, chip);
    created(botId, {
      botId,
      stamp: use.stamp,
      text: sentText([], text),
      state: automatic ? "send" : "unasked",
      firstMessage: true,
      held,
    });
    if (drafts.get(field) === text) drafts.set(field, "");
    save(null);
    setBlank(initial(firstLook(simulator)));
    setProblem(null);
    // Starter bots ask before changes, so none is offered where they can't yet.
    if (READS_STORE.get(key) !== "dismissed" && notYetOn(state, use.provider, null) === null) {
      setTicked([]);
      setProgress({});
      setOffer({ botId, agent, use });
    }
  }
  useEffect(() => {
    const attempt = interrupted.current;
    if (
      !attempt ||
      attempt.pairingId !== pairingId ||
      working ||
      !sameStamp(attempt.use.stamp, connection)
    )
      return;
    const now = client.store.get();
    if (
      now.connection.pairingId !== pairingId ||
      !botListStamp(now.connection, now.discovery) ||
      !sameStamp(attempt.use.stamp, now.connection)
    )
      return;
    if (drafts.get(field) !== attempt.text) {
      interrupted.current = null;
      return;
    }
    // Without a receipt, a matching name and subscription can only offer a manual Retry.
    const listed = now.bots.find((each) =>
      attempt.botId ? each.id === attempt.botId : each.name === attempt.name,
    );
    if (!listed) return;
    const found = work?.bot(listed.id);
    if (!found || found.status !== "ready") return;
    if (
      !attempt.botId &&
      accountIdOf({ agent: found.agent, id: found.subscription }) !== attempt.use.account
    )
      return;
    interrupted.current = null;
    openChat(attempt, listed.id, false);
  });
  const bot = offer && state.bots.find((each) => each.id === offer.botId);
  const rows = { ...progress };
  function existing(now: ClawtrateState, name: string, botId?: string) {
    const listed = now.bots.find(
      (each) => each.id !== offer?.botId && each.name.toLowerCase() === name.toLowerCase(),
    );
    return listed ? work?.bot(listed.id) : botId ? work?.bot(botId) : undefined;
  }
  if (shown && offer && sameStamp(offer.use.stamp, connection)) {
    for (const { id, name } of STARTER_BOTS) {
      const row = rows[id];
      if (row?.at !== "failed") continue;
      const found = existing(state, name, row.botId);
      if (found?.status === "ready") rows[id] = { at: "added" };
      else if (found?.status === "creating") rows[id] = { at: "creating" };
      else if (
        found?.status === "failed" &&
        found.name === name &&
        (found.id === row.botId ||
          (row.uncertain &&
            accountIdOf({ agent: found.agent, id: found.subscription }) === offer.use.account))
      )
        rows[id] = { ...row, botId: found.id, confirm: true };
    }
  }
  const add = async (
    capture: (id: StarterBotId) => Promise<string>,
    retry?: StarterBotId,
    typed = "",
  ) => {
    if (pending.current || !shown || !offer || !sameStamp(offer.use.stamp, shown)) return;
    const currentStamp = () => {
      const now = client.store.get();
      if (!canMake(now) || !now.bots.some((each) => each.id === offer.botId))
        throw new Error("Can't add bots now.");
      return editStamp(now, shown);
    };
    pending.current = true;
    setWorking(true);
    for (const id of retry ? [retry] : ticked) {
      const row = rows[id];
      if (retry ? row?.at !== "failed" : row) continue;
      const starter = STARTER_BOTS.find((each) => each.id === id)!;
      let botId = row?.at === "failed" ? row.botId : undefined;
      setProgress((before) => ({ ...before, [id]: { at: "creating" } }));
      try {
        const avatar = await drawBotPicture(starter.picture, () => capture(id));
        let stamp = currentStamp();
        const found = existing(client.store.get(), starter.name, botId);
        if (found?.status === "ready") {
          setProgress((before) => ({ ...before, [id]: { at: "added" } }));
          continue;
        }
        if (found && found.status !== "removed") {
          if (
            !botId ||
            found.id !== botId ||
            found.status !== "failed" ||
            found.name !== starter.name ||
            typed.trim() !== starter.name
          )
            throw new Error("Can't replace this bot.");
          const read = await send({ type: "readBotDelete", botId });
          if (
            work?.bot(botId)?.status !== "failed" ||
            read.name !== starter.name ||
            read.createdAt !== found.createdAt
          )
            throw new Error("This bot has changed.");
          const removed = await send({
            type: "deleteBot",
            botId,
            stamp: currentStamp(),
            reviewed: reviewOf(read),
            ...(read.seen !== undefined && { seen: read.seen }),
            typed,
            deleteFiles: false,
          });
          if (removed.kind !== "answered") throw new Error("Couldn't remove the failed setup.");
          stamp = currentStamp();
        }
        botId = undefined;
        await send(starterCommand(starter, { ...offer.use, stamp }, avatar));
        setProgress((before) => ({ ...before, [id]: { at: "added" } }));
      } catch (error) {
        const reason = redact(error instanceof Error ? error.message : String(error));
        const failedId = botId ?? reserved(error);
        setProgress((before) => ({
          ...before,
          [id]: {
            at: "failed",
            reason,
            botId: failedId,
            uncertain: !failedId && error instanceof OutcomeUnknownError,
          },
        }));
      }
    }
    pending.current = false;
    setWorking(false);
  };
  const starters =
    shown && offer && bot && sameStamp(offer.use.stamp, connection)
      ? {
          name: redact(bot.name),
          agent: offer.agent,
          ticked,
          /** The starter bots whose name the first bot has. */
          taken: STARTER_BOTS.flatMap(({ id, name }) => (nameTaken([bot], "", name) ? [id] : [])),
          rows,
          working,
          tick: (id: StarterBotId, checked: boolean) =>
            setTicked((before) => withStarter(before, id, checked)),
          dismiss: () => {
            READS_STORE.set(key, "dismissed");
            setOffer(null);
          },
          add,
        }
      : null;
  const options =
    shown &&
    saved !== undefined &&
    !state.bots.length &&
    !state.removedAppsWithoutBot &&
    !state.apps?.some((app) => app.saved)
      ? botAccounts(state, shown, signIn.busy)
      : null;
  const agents = new Map<string, GatewayAccount>();
  for (const account of options?.answering ?? []) {
    if (account.startsHere || !agents.has(account.provider)) agents.set(account.provider, account);
  }
  const choices = [...agents.values()].sort((a, b) => a.provider.localeCompare(b.provider));
  // The one shown while other agents were still being checked stays when they turn out ready too.
  const checking = options?.shared.some(stillLooking) === true;
  const [early, setEarly] = useState<string | null>(null);
  if (checking && choices.length === 1 && early !== choices[0]!.id) setEarly(choices[0]!.id);
  const choice =
    choices.length === 1
      ? choices[0]
      : choices.find((each) => each.id === (draft.account ?? early));
  const notYet = notYetOn(state, choice?.provider, null);
  const full = draft.full && draft.account === choice?.id && notYet !== null;
  useEffect(() => {
    if (!options) return;
    // One from an earlier pairing isn't shown, so it gives way.
    if (!saved || saved.pairingId !== pairingId) {
      if (hasWords) save(draft);
    } else if (
      options.ready &&
      !signIn.busy &&
      draft.account &&
      (choice?.id !== draft.account || draft.full !== full)
    ) {
      save({
        ...draft,
        account: choice?.id === draft.account ? draft.account : null,
        full,
      });
    }
  });
  if (!shown || !options) return { first: null, starters };
  const { on, shared, failed, ready, setup } = options;
  const plan = choice ? accountPlan(options.accounts, choice.id) : null;
  const name = draft.name.trim();
  const foot = newBotFoot(accounts.creation, working, problem, !!plan && !!name, on);
  const machine = on!;
  // With nothing else to run on, the way on is to choose an agent's free models: never by itself.
  const free = choices.length ? undefined : shared.find(offersFreeModels);
  let disabled = null;
  if (foot.busy) disabled = foot.label;
  else if (!name) disabled = "Enter a name.";
  else if (failed) disabled = `Couldn't load the accounts on ${machine}.`;
  else if (!ready) disabled = "Loading accounts…";
  else if (!choices.length)
    disabled = setup ? engineCreateLine(null, false, machine) : noAccountsOn(machine, accounts);
  else if (!choice) disabled = engineCreateLine(null, true, machine);
  else if (!plan) disabled = "Loading accounts…";
  // Nothing is chosen for them: the screen has the choice.
  else if (notYet !== null && !full) disabled = asksNotYetLine(notYet, name);
  const submit = async (text: string, capture: () => Promise<string>) => {
    if (pending.current || disabled || foot.disabled || !plan || !choice || !text.trim()) return;
    pending.current = true;
    setWorking(true);
    setProblem(null);
    let attempt: Attempt | undefined;
    try {
      let avatar: string | null;
      try {
        avatar = await drawBotPicture(draft.picture, capture);
      } catch {
        setProblem(PICTURE_FAILED);
        return;
      }
      const now = client.store.get();
      if (!canMake(now) || now.bots.length || now.connection.pairingId !== pairingId) return;
      const stamp = editStamp(now, shown);
      const use = { ...plan, account: choice.id, stamp };
      attempt = { pairingId, name, text, agent: uncheckedAgent(choice), use };
      const asks = now.engineAgents?.find((each) => each.agent === plan.provider)?.canAskFirst;
      const permissions =
        asks === false || (full && notYetOn(now, plan.provider, null) !== null) ? "full" : "ask";
      const made = engineCreate(
        draft.creating ? tried.current : null,
        { ...plan, account: choice.id, name, avatar, permissions },
        draft.picture,
        stamp,
      );
      tried.current = made.tried;
      save({ ...draft, creating: true });
      const { botId } = await send(made.command);
      const latest = client.store.get();
      if (
        !sameStamp(stamp, latest.connection) ||
        latest.connection.pairingId !== pairingId ||
        !canMake(latest) ||
        !latest.bots.some((each) => each.id === botId)
      ) {
        interrupted.current = { ...attempt, botId };
        return;
      }
      interrupted.current = null;
      openChat(attempt, botId, true);
    } catch (error) {
      const outcome = createOutcome(error);
      if (outcome === "refused") tried.current = null;
      const botId = reserved(error);
      if (attempt && (botId || error instanceof OutcomeUnknownError))
        interrupted.current = { ...attempt, botId };
      else if (attempt && outcome !== "unconfirmed" && !interrupted.current)
        save({ ...draft, creating: false });
      setProblem(createFailedWords(name, error, redact));
    } finally {
      pending.current = false;
      setWorking(false);
    }
  };
  return {
    first: {
      ...draft,
      full,
      account: choice?.id ?? null,
      choices,
      setup: setup && { ...setup, ...signIn },
      notYet,
      free,
      on: machine,
      checking,
      ready,
      failed,
      working,
      disabled,
      note: problem === PICTURE_FAILED ? problem : foot.note,
      patch: (change: Partial<Omit<FirstBotDraft, "creating" | "pairingId">>) => {
        const before = onPhone(drafts.firstBot(field));
        const account = change.full ? choice!.id : (change.account ?? before.account);
        const next = {
          ...before,
          ...change,
          account,
          full: change.full ?? (account === before.account && before.full),
        };
        // A space at the end makes no other bot, so a Create still in doubt keeps its place.
        const same =
          next.name.trim() === before.name.trim() &&
          next.account === before.account &&
          next.full === before.full &&
          encodeAvatarChoice(next.picture) === encodeAvatarChoice(before.picture);
        if (!same) {
          interrupted.current = null;
          tried.current = null;
        }
        save({ ...next, creating: same && !!before.creating });
      },
      submit,
    },
    starters,
  };
}

export type FirstBotFlow = ReturnType<typeof useFirstBot>;
