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
} from "@clawtrate/core";
import type { Shell } from "@clawtrate/engine/wire";

const known = (service: ChatServiceName) => CHAT_SERVICES.includes(service);

/**
 * Undefined from an engine that offers neither, or to someone who can't link. The same ones keep
 * their object, so `reviewed` is the sequence at which this last changed.
 */
export function serviceLinksOf(state: ClawtrateState, shell: Shell): ServiceLinksState | undefined {
  if (shell.serviceLinks === undefined) return undefined;
  const { cannotLink, linking, links, offered, reachable } = shell.serviceLinks;
  const said = {
    offered: offered.filter(known),
    reachable,
    links: links.filter(({ service }) => known(service)).slice(0, MAX_SERVICE_LINKS),
    cannotLink: cannotLink.slice(0, MAX_BOTS),
    linking: linking && known(linking.service) ? linking : null,
  };
  const { reviewed: _, ...held } = state.serviceLinks ?? { reviewed: 0 };
  return JSON.stringify(held) === JSON.stringify(said)
    ? state.serviceLinks
    : { reviewed: shell.sequence, ...said };
}
