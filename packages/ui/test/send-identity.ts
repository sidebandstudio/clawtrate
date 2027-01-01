// The real message field on a real engine, for what it says before Send against what each scripted agent
// was then given (#6723): a bot on another computer, files, and two people. No real program, sign-in,
// person or computer: each is a stand-in.
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { ScriptedAgent, type AgentModel, type ScriptStep } from "@clawtrate/agents";
import {
  AttachmentStore,
  validateAttachmentMeta,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, type FunctionComponent } from "react";
import { createEngineSession } from "../../engine-client/src/index.ts";
import {
  connected,
  engine,
  peer,
  stamp,
  until,
  type Peer,
} from "../../engine-client/test/engine.ts";
import { otherComputer } from "../../engine-client/test/other-computer.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { Composer, type AttachFiles } from "../src/Composer.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { act, create, textOf, waitUntil, type Renderer } from "./rail-harness.ts";

export const MODELS: AgentModel[] = [
  { id: "gpt-a", name: "GPT A", isDefault: true, efforts: ["low", "high"], fast: true },
  { id: "gpt-b", name: "GPT B", isDefault: false, efforts: ["low", "high"], fast: true },
];
export const ANSWER: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
/** Goes on until it is told something, or stopped. */
export const LONG: ScriptStep[] = [{ type: "heed", saying: "Heard" }];
export const ASKS: ScriptStep[] = [
  { type: "ask", id: "q", kind: "question", prompt: "Which bed?" },
  ...ANSWER,
];

type Files = readonly { readonly name?: string; readonly path: string }[] | undefined;
const read = (files: Files) =>
  (files ?? []).map(({ name = "", path }) => [name, readFileSync(path, "utf8")]);

/** `Field`, drawn as the app draws it on the engine `gatewayId`. */
export const onEngine = (Field: () => unknown, gatewayId: string | null) =>
  createElement(ThreadLinksContext.Provider, {
    value: { gatewayId, tasks: [], open() {}, bot: () => null, engine: true },
    children: createElement(Field as FunctionComponent),
  });

/** What an agent got: words told to a run under way, a run of their own, or an answer to its question. */
export type Got = {
  how: "told" | "run" | "answer";
  where: string;
  text: string;
  files: string[][];
  model: string | null;
  fast: boolean;
};

/** Keeps in `log`, for `agent` at `where`, all it is given: the run's choice with what goes into one. */
function recorded(agent: ScriptedAgent, where: (home?: string) => string, log: Got[]) {
  const open = agent.openSession.bind(agent);
  return Object.assign(agent, {
    openSession: async (input: Parameters<typeof open>[0]) => {
      const session = await open(input);
      let on = { model: null as string | null, fast: false };
      const at = where(input?.home);
      const start = session.startTurn.bind(session);
      session.startTurn = async (given) => {
        on = { model: given.choice?.model ?? null, fast: given.choice?.fast === true };
        log.push({ how: "run", where: at, text: given.text, files: read(given.files), ...on });
        return start(given);
      };
      const steer = session.steerTurn.bind(session);
      session.steerTurn = async (given) => {
        const { files } = given as { files?: Files };
        await steer(given);
        log.push({ how: "told", where: at, text: given.text, files: read(files), ...on });
      };
      const respond = session.respond.bind(session);
      session.respond = async (given) => {
        await respond(given);
        const text = "text" in given.answer ? given.answer.text : given.answer.optionId;
        log.push({ how: "answer", where: at, text: String(text), files: [], ...on });
      };
      return session;
    },
  });
}

class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

/**
 * An engine whose bot Finch has two subscriptions of Codex here, "Codex" and "Codex · Work", each run
 * played by `first`, then answers. With `mill`, another computer it can work on, whose program lists
 * models, and with `fastThere` false none and has no fast mode. `unlisted`: neither lists any, though
 * each has a fast mode.
 */
export async function world({
  first = LONG,
  mill = false,
  fastThere = true,
  people = false,
  unlisted = false,
}: {
  first?: ScriptStep[];
  mill?: boolean;
  fastThere?: boolean;
  people?: boolean;
  unlisted?: boolean;
} = {}) {
  const lists = unlisted ? {} : { models: MODELS };
  const got: Got[] = [];
  const scripts = [first, ANSWER, ANSWER, ANSWER, ANSWER];
  const there = [first, ANSWER, ANSWER, ANSWER, ANSWER];
  const capabilities = {
    ...{ asksEveryTime: true as const, canSteer: true, hasSpeedOption: true },
    permissionModes: ["ask", "full-access"] as const,
  };
  const agent = new ScriptedAgent({ turns: scripts, capabilities });
  Object.assign(agent, { look: async () => ({ found: true, signedIn: true, ...lists }) });
  let workHome = "";
  recorded(agent, (home) => (home !== undefined && home === workHome ? "Work" : "Codex"), got);
  const e = await engine([], {
    ...{ remoteTurns: true, agents: new Map([["codex", agent]]) },
    ...(people && { people }),
  });
  const owner = await peer(e.address);
  await until(owner.client, (state) =>
    state.accounts.models.some((each) => each.id === (unlisted ? "default" : "gpt-b")),
  );
  const { botId: finch } = await owner.apply({
    ...{ type: "createBot", name: "Finch", avatar: null, account: null, provider: "codex" },
    ...{ model: "gpt-a", effort: null, job: "Helps.", stamp: stamp(owner.client) },
  });
  workHome = realpathSync(tempDir("send-identity-"));
  const add = { agent: "codex", name: "Work", home: workHome };
  const work = (await owner.client.command("subscription.add", add)).made[0]!;
  await owner.client.call("agents.look", { subscription: work });
  const other = mill ? await otherComputer(e, owner, there, "Old mill", true) : undefined;
  if (other) {
    Object.assign(other.agent, {
      ...(fastThere && {
        look: async () => ({ found: true as const, signedIn: true, ...lists }),
      }),
      capabilities: () => ({
        ...new ScriptedAgent({ turns: [], capabilities }).capabilities(),
        hasSpeedOption: fastThere,
      }),
    });
    recorded(other.agent, () => "mill", got);
    // Its program is looked at as it joins: once more, for what it lists.
    await other.leave();
    await until(owner.client, (state) => state.workMachines?.every((each) => !each.connected));
    other.rejoin();
    await until(owner.client, (state) =>
      state.workMachines?.some(
        (each) =>
          each.connected && each.agents?.length && (!fastThere || unlisted || each.models?.length),
      ),
    );
  }
  const invited = async (name: string, role: "member" | "manager") => {
    const { code, personId } = (await owner.client.call("person.invite", { name, role })) as {
      code: string;
      personId: string;
    };
    const app = await peer(e.address, { pair: { code, name: `${name}'s Mac` } });
    await connected(app.client);
    return { app, personId };
  };
  return {
    ...{ e, owner, finch, work, mill: other, got },
    /** The next session, here or there, answers at once: another setup opens its own. */
    quick() {
      scripts[0] = ANSWER;
      there[0] = ANSWER;
    },
    bot: (change: object) => owner.client.command("bot.update", { botId: finch, ...change }),
    /** A person with a device of their own, on the role given. */
    person: async (name: string, role: "member" | "manager") => (await invited(name, role)).app,
    invited,
  };
}
export type World = Awaited<ReturnType<typeof world>>;

/** A chat of `who`'s with Finch, one of its own or `open`, and its message field as their app draws it. */
export async function chat(at: World, who: Peer, open?: string) {
  const store = new HostStore();
  const session = createEngineSession(who.client, { attachments: store });
  const apply = (command: BridgeCommand) => session.apply(command as never);
  const made = open ?? (await apply({ type: "newTask", botId: at.finch, label: "Beds" }));
  const key = typeof made === "string" ? made : (made as { key: string }).key;
  await apply({ type: "openSession", key });
  const row = () => who.client.state.tasksByBot[at.finch]?.find((each) => each.key === key);
  await until(who.client, () => row());
  const { gatewayId } = who.client.state.connection;
  const attachFiles: { current: AttachFiles | null } = { current: null };
  const [notices, said]: [string[], string[]] = [[], []];
  // As in the app's window: all that is drawn reads by the host's one subscription.
  const readers = new Set<(state: ClawtrateState) => void>();
  who.client.store.subscribe((state) => {
    for (const each of readers) each(state);
  });
  const bridge = {
    getState: () => who.client.state,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      readers.add(listener);
      return () => readers.delete(listener);
    },
    invoke: apply,
    send: async (command: BridgeCommand) => void (await apply(command)),
    attach: async (file: { name: string; type: string; data: ArrayBuffer }) =>
      store.add({ fileName: file.name, mimeType: file.type }, file.data.byteLength, () =>
        Buffer.from(file.data).toString("base64"),
      ),
    info: { kind: "desktop", version: "0.0.0-test" },
  } as unknown as ClawtrateBridge;
  const Here = () => {
    const state = useClawtrateState();
    const bot = state.bots.find((each) => each.id === at.finch);
    if (!bot) return null;
    return createElement(Composer, {
      ...{ key, taskKey: key, bot, attachFiles },
      ...{ gateway: `engine:${gatewayId}`, gatewayId, transcript: state.transcripts[key] },
      ...{ connected: true, canAnswer: true, limits: null, notices: [], needsYou: null },
      ...{ notesHost: {} as HTMLElement, focusRef: { current: null } },
      onNotice: ({ title, reason }) => notices.push(`${title} ${reason}`),
      onAnnounce: (words) => said.push(words),
      ...{ onReview() {}, onDismissNotice() {}, onClearNotices() {} },
    });
  };
  let tree!: Renderer;
  await act(() => {
    tree = create(createElement(BridgeProvider, { bridge, children: onEngine(Here, gatewayId) }));
  });
  const byTestId = (id: string) =>
    tree.root.findAll(
      ({ type, props }) => typeof type === "string" && props["data-testid"] === id,
    )[0];
  const turns = () => who.client.record(key)?.turns ?? [];
  const settled = (check: () => unknown, what: string) =>
    act(() => waitUntil(() => !!check(), what));
  return {
    ...{ key, row, turns, notices, said, apply, settled },
    /** Sent past the field, so that the field is only looked at. */
    begin: async (text = "Start") => {
      await apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
      await settled(() => ["running"].includes(turns()[0]?.status ?? ""), "the run");
      await settled(() => at.got.length > 0, "the agent to have it");
    },
    asked: () =>
      settled(
        () => who.client.state.transcripts[key]?.runs[0]?.pendingCards.length,
        "the question",
      ),
    write: (text: string) =>
      act(() =>
        (byTestId("composer-input")!.props.onChange as (event: object) => void)({
          target: { value: text, selectionStart: text.length },
        }),
      ),
    async attach(name: string, words: string) {
      await act(async () => attachFiles.current!([new File([words], name)] as never));
      const send = () => byTestId("send")!.props.disabled !== true;
      await settled(send, "the file to be held");
    },
    /** The line under the field before Send, "" where there is none. */
    line() {
      const line = byTestId("next-run");
      return line === undefined ? "" : textOf(line);
    },
    /** What Send does with what is typed: the word beside it, "" where there is none, and its name. */
    sends() {
      const [word] = tree.root.findAll(
        ({ type, props }) => type === "button" && props.className === "send-mode",
      );
      return [word ? textOf(word) : "", byTestId("send")!.props["aria-label"] as string];
    },
    /** Whether a waiting message's row has Tell it now. */
    offersNow: () =>
      tree.root
        .findAll(({ type, props }) => type === "button" && props.className === "button")
        .some((each) => textOf(each) === "Tell it now"),
    press: () =>
      act(async () => (byTestId("send")!.props.onClick as (e: object) => void)({ detail: 0 })),
    async button(name: string) {
      const [found] = tree.root.findAll(
        ({ type, props }) => type === "button" && props["aria-label"] === name,
      );
      await act(async () => (found!.props.onClick as (e: object) => void)({ detail: 1 }));
    },
    /** Everything any agent got with `text` in it, once it came: a run it waits beside is stopped. */
    async receipts(text: string) {
      const mine = () => at.got.filter((each) => each.text.includes(text));
      const waits = () => turns().some((each) => each.status === "queued");
      await settled(() => mine().length > 0 || waits(), `${text} to be taken`);
      if (mine().length === 0) {
        const live = turns().find((each) => each.status === "running");
        if (live) await at.owner.client.stopTurn(key, live.id).catch(() => {});
        await settled(() => mine().length > 0, `${text} to run`);
      }
      await settled(
        () => !turns().some((each) => ["queued", "running"].includes(each.status)),
        "all to end",
      );
      return mine().map(({ text: _, ...each }) => each);
    },
    /** The record's own copies of the message: one, however it went. */
    kept: (text: string) =>
      (who.client.record(key)?.messages ?? []).filter(
        (each) => each.role === "person" && each.text.includes(text),
      ).length,
  };
}
