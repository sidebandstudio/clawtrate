// Slack and Discord from the engine's shell, as Settings shows them (#4187): as the engine says,
// within what the state holds, for who may link a bot. A service this app doesn't know, as a newer
// engine may offer, is left out with everything of it.
import {
  CHAT_SERVICES,
  MAX_SERVICE_LINKS,
  serviceChannel,
  type ServiceLink,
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
  const { addToServer, cannotLink, linking, linkingId, links, offered, outdated, reachable } =
    shell.serviceLinks;
  const said = {
    offered: offered.filter(known),
    reachable,
    ...(outdated === true && { outdated }),
    // It is opened as a link, so nothing but a page.
    ...(addToServer && /^https?:\/\//.test(addToServer) && { addToServer }),
    links: links.filter(({ service }) => known(service)).slice(0, MAX_SERVICE_LINKS),
    // Every one: a bot left out would be offered as one that can be linked.
    cannotLink,
    linking: linking && known(linking.service) ? linking : null,
    ...(linking && linkingId !== undefined && { linkingId }),
  };
  const { reviewed: _, ...held } = state.serviceLinks ?? { reviewed: 0 };
  return JSON.stringify(held) === JSON.stringify(said)
    ? state.serviceLinks
    : { reviewed: shell.sequence, ...said };
}

/** What this device could link once it is marked as the owner's; undefined when nothing. */
export function onceMarkedOf({ servicesOnceMarked = [] }: Shell): ChatServiceName[] | undefined {
  const all = servicesOnceMarked.filter(known);
  return all.length > 0 ? all : undefined;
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

/** The workspace of a Slack channel, where the engine gave its name. */
const workspaceOf = (link: ServiceLinksState["links"][number] | undefined) =>
  link?.service === "slack" && !link.direct && link.workspace ? { workspace: link.workspace } : {};

/** The person's own channel a reply waits to be posted in, as Settings tells it from the others. */
function openChannel(
  link: ServiceLink,
  stands: ServiceWaitCard["stands"],
  links: readonly ServiceLink[],
) {
  // After a post that lacked a permission the link still stands, and so does what waits for it.
  const there = link.trouble === null || link.trouble === "permission-missing";
  if (stands !== "post" || link.by !== null || !there || link.direct) return undefined;
  // Settings groups Slack by workspace, and Discord across all servers and bots.
  return serviceChannel(
    link,
    link.service === "slack"
      ? links.filter((each) => each.workspaceId === link.workspaceId)
      : links,
  );
}

/**
 * What waits for this device's person from Slack and Discord, by the task it is in, oldest first.
 * What a newer engine tells of and this app can't show is left out: it would lead to no card.
 */
export function serviceWaitsIn(
  { serviceLinks }: Shell,
  showsWorkspaces = false,
): Map<string, TaskServiceWait[]> {
  const all = serviceLinks?.links ?? [];
  const links = new Map(all.map((link) => [link.id, link]));
  const byTask = new Map<string, TaskServiceWait[]>();
  for (const { at, botId, linkId, seq, stands, taskId } of serviceLinks?.waiting ?? []) {
    const link = links.get(linkId);
    if (
      link === undefined ||
      link.botId !== botId ||
      !known(link.service) ||
      !STANDS.includes(stands)
    )
      continue;
    const { place, service } = link;
    const wait: TaskServiceWait = {
      ...{ seq, stands, service, place, at },
      ...(showsWorkspaces && workspaceOf(link)),
    };
    const channel = openChannel(link, stands, all);
    if (channel) wait.channel = channel;
    byTask.set(taskId, [...(byTask.get(taskId) ?? []), wait]);
  }
  return byTask;
}

/**
 * One card's words as the engine gives them; undefined for one this app can't show. `links`: the
 * person's own, which say whether it came in their direct messages, and a channel's workspace.
 */
export function serviceWaitCardOf(
  waiting: ServiceWaiting,
  links: readonly ServiceLinksState["links"][number][],
  hideOwn: (text: string) => string,
): ServiceWaitCard | undefined {
  const { cameAt: at, messageId, place, reply, sentAt, seq, service, stands, turnId } = waiting;
  const { read, readFirst } = waiting;
  if (!known(service) || !CARD_STANDS.includes(stands)) return undefined;
  const link = links.find(
    (each) =>
      each.id === waiting.linkId && each.service === service && each.botId === waiting.botId,
  );
  const channel = link && openChannel(link, stands, links);
  const text = hideOwn(reply?.text ?? "");
  const hidden = reply !== undefined && text !== reply.text;
  return {
    seq,
    stands,
    service,
    place,
    ...workspaceOf(link),
    at,
    messageId,
    turnId,
    sentAt,
    ...(link?.direct && { direct: true as const }),
    ...(link && channel && { link, channel }),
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
        ...(reply.againMs !== undefined && !hidden && { againMs: reply.againMs }),
      },
    }),
    ...(readFirst && {
      readFirst: { accounts: readFirst.accounts, canAllow: readFirst.canAllow === true },
    }),
    ...(read && { read }),
  };
}
