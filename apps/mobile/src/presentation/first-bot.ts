import {
  botMainConversation,
  reviewOf,
  sameStamp,
  STARTER_BOTS,
  type BotDeleteRead,
  type ClawtrateState,
  type AvatarChoice,
  type StarterBotId,
} from "@clawtrate/core";
import { accountIdOf, OutcomeUnknownError } from "@clawtrate/engine-client";
import { useEffect, useRef, useState } from "react";
import { changedLine } from "../../../../packages/ui/src/bots/delete-words.ts";
import { createOutcome } from "../../../../packages/ui/src/bots/first-request.ts";
import {
  starterCommand,
  withStarter,
  type StarterUse,
} from "../../../../packages/ui/src/bots/starter-make.ts";
import {
  engineCreateLine,
  FIRST_BOT_NAME,
  uncheckedAgent,
} from "../../../../packages/ui/src/bots/words.ts";
import { asksNotYetLine, notYetOn } from "../../../../packages/ui/src/bots/asks-not-yet.ts";
import { botListStamp, editStamp } from "../../../../packages/ui/src/stamp.ts";
import { makesBots } from "../../../../packages/ui/src/whose.ts";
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
const initial = (picture: AvatarChoice) => ({
  name: FIRST_BOT_NAME,
  picture,
  account: null as string | null,
  /** The person's yes to a bot that works without asking, where its agent can't ask yet. */
  full: false,
});
type Offer = { botId: string; agent: string; use: StarterUse };
type Attempt = {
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
      note?: string | null;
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
  const [draft, setDraft] = useState(() => initial(firstLook(simulator)));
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
  const { connection, accounts } = state;
  const key = "clawtrate.starters." + connection.gatewayId;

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
      text,
      state: automatic ? "send" : "unasked",
      firstMessage: true,
      held,
    });
    const field = drafts.place(connection, FIRST_DRAFT).key;
    if (drafts.get(field) === text) drafts.set(field, "");
    setDraft(initial(firstLook(simulator)));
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
    if (!attempt || working || !sameStamp(attempt.use.stamp, connection)) return;
    const now = client.store.get();
    if (
      !botListStamp(now.connection, now.discovery) ||
      !sameStamp(attempt.use.stamp, now.connection)
    )
      return;
    if (drafts.get(drafts.place(connection, FIRST_DRAFT).key) !== attempt.text) {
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
  // Keep the read from when the name field appeared, even if a message arrives as they type.
  const [reviews] = useState(() => new Map<string, Promise<BotDeleteRead>>());
  useEffect(() => {
    for (const { id } of STARTER_BOTS) {
      const row = rows[id];
      if (row?.at !== "failed" || !row.confirm || !row.botId || reviews.has(row.botId)) continue;
      const opened = send({ type: "readBotDelete", botId: row.botId });
      opened.catch(() => {});
      reviews.set(row.botId, opened);
    }
  });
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
            row?.at !== "failed" ||
            !botId ||
            found.id !== botId ||
            found.status !== "failed" ||
            found.name !== starter.name ||
            typed.trim() !== starter.name
          )
            throw new Error("Can't replace this bot.");
          const opened = reviews.get(botId);
          reviews.delete(botId);
          const read = await opened;
          if (
            !read ||
            read.botId !== botId ||
            !sameStamp(read.stamp, stamp) ||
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
          if (removed.kind === "changed" && removed.reason === "messages") {
            reviews.set(botId, Promise.resolve(removed.read));
            const note = changedLine(starter.name, removed);
            setProgress((before) => ({ ...before, [id]: { ...row, confirm: false, note } }));
            continue;
          }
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
  if (!shown || state.bots.length) return { first: null, starters };
  const { on, shared, answering, failed, ready } = botAccounts(state, shown);
  const agents = new Map<string, (typeof answering)[number]>();
  for (const account of answering) {
    if (account.startsHere || !agents.has(account.provider)) agents.set(account.provider, account);
  }
  const choices = [...agents.values()].sort((a, b) => a.provider.localeCompare(b.provider));
  const choice =
    choices.length === 1 ? choices[0] : choices.find((each) => each.id === draft.account);
  const plan = choice ? accountPlan(accounts, choice.id) : null;
  const name = draft.name.trim();
  const notYet = notYetOn(state, choice?.provider, null);
  const foot = newBotFoot(accounts.creation, working, problem, !!plan && !!name, on);
  const machine = on!;
  // With nothing else to run on, the way on is to choose an agent's free models: never by itself.
  const free = choices.length ? undefined : shared.find(offersFreeModels);
  let disabled = null;
  if (foot.busy) disabled = foot.label;
  else if (!name) disabled = "Enter a name.";
  else if (failed) disabled = `Couldn't load the accounts on ${machine}.`;
  else if (!ready) disabled = "Loading accounts…";
  else if (!choices.length) disabled = noAccountsOn(machine, accounts);
  else if (!choice) disabled = engineCreateLine(null, true, machine);
  else if (!plan) disabled = "Loading accounts…";
  // Nothing is chosen for them: the screen has the choice.
  else if (notYet !== null && !draft.full) disabled = asksNotYetLine(notYet, name);
  const submit = async (text: string, capture: () => Promise<string>) => {
    if (pending.current || foot.disabled || !plan || !choice || !text.trim()) return;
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
      if (!canMake(now) || now.bots.length) return;
      const stamp = editStamp(now, shown);
      const use = { ...plan, account: choice.id, stamp };
      attempt = { name, text, agent: uncheckedAgent(choice), use };
      const asks = now.engineAgents?.find((each) => each.agent === plan.provider)?.canAskFirst;
      const permissions =
        asks === false || (draft.full && notYetOn(now, plan.provider, null) !== null)
          ? "full"
          : "ask";
      const made = engineCreate(
        tried.current,
        { ...plan, account: choice.id, name, avatar, permissions },
        draft.picture,
        stamp,
      );
      tried.current = made.tried;
      const { botId } = await send(made.command);
      const latest = client.store.get();
      if (
        !sameStamp(stamp, latest.connection) ||
        !canMake(latest) ||
        !latest.bots.some((each) => each.id === botId)
      ) {
        interrupted.current = { ...attempt, botId };
        return;
      }
      interrupted.current = null;
      openChat(attempt, botId, true);
    } catch (error) {
      if (createOutcome(error) === "refused") tried.current = null;
      const botId = reserved(error);
      if (attempt && (botId || error instanceof OutcomeUnknownError))
        interrupted.current = { ...attempt, botId };
      setProblem(createFailedWords(name, error, redact));
    } finally {
      pending.current = false;
      setWorking(false);
    }
  };
  return {
    first: {
      ...draft,
      account: choice?.id ?? null,
      choices,
      notYet,
      free,
      on: machine,
      ready,
      failed,
      working,
      disabled,
      note: problem === PICTURE_FAILED ? problem : foot.note,
      patch: (change: Partial<typeof draft>) => setDraft((before) => ({ ...before, ...change })),
      submit,
    },
    starters,
  };
}

export type FirstBotFlow = ReturnType<typeof useFirstBot>;
