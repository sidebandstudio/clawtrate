// Slack and Discord from the engine's shell, as Settings shows them (#4187): as the engine says,
// within what the state holds, for who may link a bot. A service this app doesn't know, as a newer
// engine may offer, is left out with everything of it.
import {
  CHAT_SERVICES,
  MAX_BOTS,
  MAX_SERVICE_LINKS,
  type ChatServiceName,
  type ClawtrateState,
  type ServiceLinksState,
  type ServiceWaitCard,
  type TaskServiceWait,
} from "@clawtrate/core";
import type { ServiceWaiting, Shell } from "@clawtrate/engine/wire";

const known = (service: ChatServiceName) => CHAT_SERVICES.includes(service);

/**
 * Undefined from an engine that offers neither, or to someone who can't link. The same ones keep
 * their object, so `reviewed` is the sequence at which this last changed.
 */
export function serviceLinksOf(state: ClawtrateState, shell: Shell): ServiceLinksState | undefined {
  if (shell.serviceLinks === undefined) return undefined;
  const { cannotLink, linking, links, offered, outdated, reachable } = shell.serviceLinks;
  const said = {
    offered: offered.filter(known),
    reachable,
    ...(outdated === true && { outdated }),
    links: links.filter(({ service }) => known(service)).slice(0, MAX_SERVICE_LINKS),
    cannotLink: cannotLink.slice(0, MAX_BOTS),
    linking: linking && known(linking.service) ? linking : null,
  };
  const { reviewed: _, ...held } = state.serviceLinks ?? { reviewed: 0 };
  return JSON.stringify(held) === JSON.stringify(said)
    ? state.serviceLinks
    : { reviewed: shell.sequence, ...said };
}

const STANDS: readonly TaskServiceWait["stands"][] = ["start", "post", "posting"];
const CARD_STANDS: readonly ServiceWaitCard["stands"][] = [
  ...STANDS,
  "posted",
  "failed",
  "uncertain",
  "ended",
  "expired",
];

/**
 * What waits for this device's person from Slack and Discord, by the task it is in, oldest first.
 * What a newer engine tells of and this app can't show is left out: it would lead to no card.
 */
export function serviceWaitsIn({ serviceLinks }: Shell): Map<string, TaskServiceWait[]> {
  const links = new Map(serviceLinks?.links.map((link) => [link.id, link]));
  const byTask = new Map<string, TaskServiceWait[]>();
  for (const { at, linkId, seq, stands, taskId } of serviceLinks?.waiting ?? []) {
    const link = links.get(linkId);
    if (link === undefined || !known(link.service) || !STANDS.includes(stands)) continue;
    const { place, service } = link;
    byTask.set(taskId, [...(byTask.get(taskId) ?? []), { seq, stands, service, place, at }]);
  }
  return byTask;
}

/**
 * One card's words as the engine gives them; undefined for one this app can't show. `links`: the
 * person's own, which say whether it came in their direct messages.
 */
export function serviceWaitCardOf(
  waiting: ServiceWaiting,
  links: ServiceLinksState["links"],
  hideOwn: (text: string) => string,
): ServiceWaitCard | undefined {
  const { cameAt: at, messageId, place, reply, sentAt, seq, service, stands, turnId } = waiting;
  const { read, readFirst } = waiting;
  if (!known(service) || !CARD_STANDS.includes(stands)) return undefined;
  const text = hideOwn(reply?.text ?? "");
  const hidden = reply !== undefined && text !== reply.text;
  return {
    seq,
    stands,
    service,
    place,
    at,
    messageId,
    turnId,
    sentAt,
    ...(links.find(({ id }) => id === waiting.linkId)?.direct && { direct: true as const }),
    ...(reply && {
      reply: {
        text,
        ...(hidden && { hidden: true as const }),
        files: reply.files.map(({ id, name }) => ({ id, name, stays: reply.stay.includes(id) })),
        digest: reply.digest,
        part: reply.part === true,
        why: reply.why ?? null,
        // Only what is shown whole can go from here.
        again: reply.again === true && !hidden,
      },
    }),
    ...(readFirst && {
      readFirst: { accounts: readFirst.accounts, canAllow: readFirst.canAllow === true },
    }),
    ...(read && { read }),
  };
}
