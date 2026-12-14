import { sameStamp, STARTER_BOTS, type ClawtrateState, type StarterBotId } from "@clawtrate/core";
import { useRef, useState } from "react";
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
import { botListStamp, editStamp } from "../../../../packages/ui/src/stamp.ts";
import { READS_STORE } from "../reads-store.ts";
import { useRuntime } from "../runtime.ts";
import type { PhoneAsk } from "../setup-asks.ts";
import {
  accountPlan,
  botAccounts,
  drawBotPicture,
  newBotFoot,
  noAccountsOn,
  PICTURE_FAILED,
  STARTER,
} from "./new-bot.ts";

export const FIRST_DRAFT = "first-bot";
const initial = { name: FIRST_BOT_NAME, picture: STARTER, account: null as string | null };
type Offer = { botId: string; agent: string; use: StarterUse };
type Row = { at: "creating" | "added" } | { at: "failed"; reason: string };

function canMake(state: ClawtrateState) {
  const { connection, discovery } = state;
  return (
    connection.engine &&
    connection.canAdmin &&
    connection.canWrite &&
    discovery.status === "ready" &&
    botListStamp(connection, discovery)
  );
}

// The screen can unmount while the phone folds or the engine publishes the new bot.
export function useFirstBot(state: ClawtrateState, created: (id: string, ask: PhoneAsk) => void) {
  const { client, send, drafts, redact, sample } = useRuntime();
  const [draft, setDraft] = useState(initial);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<"picture" | "create" | null>(null);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [ticked, setTicked] = useState<StarterBotId[]>([]);
  const [rows, setRows] = useState<Partial<Record<StarterBotId, Row>>>({});
  const pending = useRef(false);
  const shown = !sample && canMake(state);
  const { connection, accounts } = state;
  const key = "clawtrate.starters." + connection.gatewayId;
  const bot = offer && state.bots.find((each) => each.id === offer.botId);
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
          add: async (capture: (id: StarterBotId) => Promise<string>, retry?: StarterBotId) => {
            if (pending.current) return;
            pending.current = true;
            setWorking(true);
            for (const id of retry ? [retry] : ticked) {
              if (retry ? rows[id]?.at !== "failed" : rows[id]) continue;
              const starter = STARTER_BOTS.find((each) => each.id === id)!;
              setRows((before) => ({ ...before, [id]: { at: "creating" } }));
              try {
                const avatar = await drawBotPicture(starter.picture, () => capture(id));
                const now = client.store.get();
                if (!canMake(now) || !now.bots.some((each) => each.id === offer.botId))
                  throw new Error("Can't add bots now.");
                const stamp = editStamp(now, shown);
                await send(starterCommand(starter, { ...offer.use, stamp }, avatar));
                setRows((before) => ({ ...before, [id]: { at: "added" } }));
              } catch (error) {
                const reason = redact(error instanceof Error ? error.message : String(error));
                setRows((before) => ({ ...before, [id]: { at: "failed", reason } }));
              }
            }
            pending.current = false;
            setWorking(false);
          },
        }
      : null;
  if (!shown || state.bots.length) return { first: null, starters };
  const { on, answering, failed, ready } = botAccounts(state, shown);
  const agents = new Map<string, (typeof answering)[number]>();
  for (const account of answering) {
    if (account.startsHere || !agents.has(account.provider)) agents.set(account.provider, account);
  }
  const choices = [...agents.values()].sort((a, b) => a.provider.localeCompare(b.provider));
  const choice =
    choices.length === 1 ? choices[0] : choices.find((each) => each.id === draft.account);
  const plan = choice ? accountPlan(accounts, choice.id) : null;
  const name = draft.name.trim();
  const foot = newBotFoot(accounts.creation, working, problem === "create", !!plan && !!name, on);
  const machine = on!;
  let disabled = null;
  if (foot.busy) disabled = foot.label;
  else if (!name) disabled = "Enter a name.";
  else if (failed) disabled = `Couldn't load the accounts on ${machine}.`;
  else if (!ready) disabled = "Loading accounts…";
  else if (!choices.length) disabled = noAccountsOn(machine);
  else if (!choice) disabled = engineCreateLine(null, true, machine);
  else if (!plan) disabled = "Loading accounts…";
  const submit = async (text: string, capture: () => Promise<string>) => {
    if (pending.current || foot.disabled || !plan || !choice || !text.trim()) return;
    pending.current = true;
    setWorking(true);
    setProblem(null);
    try {
      let avatar: string | null;
      try {
        avatar = await drawBotPicture(draft.picture, capture);
      } catch {
        setProblem("picture");
        return;
      }
      const now = client.store.get();
      if (!canMake(now) || now.bots.length) return;
      const stamp = editStamp(now, shown);
      const use = { ...plan, account: choice.id, stamp };
      const { botId } = await send({ type: "createBot", name, avatar, ...use });
      if (!sameStamp(stamp, client.store.get().connection)) return;
      created(botId, { botId, stamp, text, state: "send", firstMessage: true });
      const field = drafts.place(connection, FIRST_DRAFT).key;
      if (drafts.get(field) === text) drafts.set(field, "");
      setDraft(initial);
      if (READS_STORE.get(key) !== "dismissed") {
        setTicked([]);
        setRows({});
        setOffer({ botId, agent: uncheckedAgent(choice), use });
      }
    } catch {
      setProblem("create");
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
      on: machine,
      ready,
      failed,
      working,
      disabled,
      note: problem === "picture" ? PICTURE_FAILED : foot.note,
      patch: (change: Partial<typeof draft>) => setDraft((before) => ({ ...before, ...change })),
      submit,
    },
    starters,
  };
}

export type FirstBotFlow = ReturnType<typeof useFirstBot>;
