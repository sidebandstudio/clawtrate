import type { ClawtrateState, ExchangeMessage, ExchangePlace } from "@clawtrate/core";

export const hasMore = (page: { asked: number }) => page.asked > 1;

export const olderMessages = (other: string) =>
  `Earlier messages aren't shown here. You can find them in ${other}'s tasks.`;

export const replyGone = (other: string) =>
  `${other} replied, but that task is no longer here, so the reply can't be shown.`;

/** The messages held, where the ones before them end, and whether older ones aren't shown. */
export type HeldExchange = {
  messages: ExchangeMessage[];
  earlier: ExchangePlace | null;
  older?: true;
};

/**
 * What is held with the newest page read again: each message the page has as it is now, after the
 * older ones held. A page that no longer reaches what is held takes its place, so none is missing
 * between them.
 */
export function withNewest(held: HeldExchange | null, page: HeldExchange): HeldExchange {
  const first = page.messages[0]?.id;
  const at = held?.messages.findIndex((each) => each.id === first) ?? -1;
  if (held === null || at <= 0) return page;
  return { ...held, messages: [...held.messages.slice(0, at), ...page.messages] };
}

/** The newest read may have reached some of these messages while this page was on its way. */
export function withEarlier(held: HeldExchange | null, page: HeldExchange): HeldExchange {
  if (!held) return page;
  const has = new Set(held.messages.map((each) => each.id));
  const older = page.messages.filter((each) => !has.has(each.id));
  return { ...page, messages: [...older, ...held.messages] };
}

/**
 * The newest page, with the ones before it back to a message of `known`: more than a page may have
 * come since the last read, and what is held must join it.
 */
export async function backTo(
  known: ReadonlySet<string>,
  newest: HeldExchange,
  read: (before: ExchangePlace) => Promise<HeldExchange>,
): Promise<HeldExchange> {
  let held = newest;
  while (held.earlier && !held.messages.some((each) => known.has(each.id))) {
    const page = await read(held.earlier);
    held = { ...page, messages: [...page.messages, ...held.messages] };
  }
  return held;
}

/**
 * Changes whenever the exchange may have: a task the other bot was given from here, or its work
 * there, or a call or a reply here, or a new connection. Null while there is none to read on.
 */
export function exchangeSignal(
  state: ClawtrateState,
  taskKey: string,
  botId: string,
): string | null {
  const { connection } = state;
  if (connection.engine !== true || connection.status !== "connected") return null;
  const tasks = (state.tasksByBot[botId] ?? [])
    .filter((task) => task.startedBy?.fromKey === taskKey)
    .map((task) => `${task.key} ${task.status} ${task.updatedAt}`);
  const calls = (state.transcripts[taskKey]?.runs ?? []).flatMap((run) =>
    run.steps.flatMap(({ id, status, messaged }) =>
      messaged?.botId === botId
        ? [`${id} ${status} ${messaged.taskId} ${messaged.replied} ${messaged.outcome}`]
        : [],
    ),
  );
  return [connection.gatewayId, connection.connectedAt, ...tasks, ...calls].join("\n");
}
