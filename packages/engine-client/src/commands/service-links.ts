// Linking a bot to Slack or Discord (#4187), from Settings. Each step is the engine's to allow: it
// goes by whose device this is. Nothing here is asked twice: a call whose answer is lost shows in
// what the engine says next.
import type { HelloStamp } from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import type { Handlers } from "../session.ts";
import { heldToHello } from "./bots.ts";

/** Said when a link a window drew is not in the list any more, or says something else now. */
export const LINK_CHANGED = "That link has changed. Look at it again.";

/** What the engine says of the services now, on the connection the window drew. */
function offered(client: EngineClient, stamp: HelloStamp) {
  heldToHello(client, stamp);
  const { serviceLinks } = client.state;
  if (serviceLinks === undefined) throw new NotAvailable();
  return serviceLinks;
}

/** One of the person's own links, unchanged since the window drew it at `reviewed`. */
function own(client: EngineClient, stamp: HelloStamp, linkId: string, reviewed: number) {
  const { links, reviewed: now } = offered(client, stamp);
  const link = links.find(({ by, id }) => id === linkId && by === null);
  if (now > reviewed || link === undefined) throw new Error(LINK_CHANGED);
  return link;
}

const call = async (client: EngineClient, kind: string, payload = {}): Promise<void> => {
  await client.call(`serviceLinks.${kind}`, payload);
};

const notYet = () => Promise.reject(new NotAvailable());

/**
 * The code the service gave the browser, which brought it back to the app. The engine takes it
 * only from the device that began this linking, once.
 */
export const finishServiceLink = (
  client: EngineClient,
  { code, request }: { request: string; code: string },
): Promise<void> => call(client, "finish", { request, code });

export const SERVICE_LINK_COMMANDS = {
  async startServiceLink({ service, stamp }, { client, policy }) {
    // Only where the host can open a browser, and is there when it comes back.
    if (!offered(client, stamp).offered.includes(service) || !policy.openService)
      throw new NotAvailable();
    const { url } = (await client.call("serviceLinks.start", { service })) as { url: string };
    await policy.openService(url);
  },
  async cancelServiceLink({ stamp }, { client }) {
    offered(client, stamp);
    await call(client, "cancel");
  },
  async confirmServiceLink({ botId, placeId, replaces, request, reviewed, stamp }, { client }) {
    if (offered(client, stamp).reviewed > reviewed) throw new Error(LINK_CHANGED);
    await call(client, "confirm", { request, placeId, botId, replaces });
  },
  async changeServiceLinkBot({ botId, linkId, reviewed, stamp }, { client }) {
    const { botId: was } = own(client, stamp, linkId, reviewed);
    await call(client, "bot", { linkId, botId, was });
  },
  /** No engine lets a linked bot do more than answer yet, read a channel or move to another. */
  setServiceLinkUse: notYet,
  setServiceLinkRead: notYet,
  readServiceChannels: notYet,
  changeServiceLinkPlace: notYet,
  async retryServiceLinks({ stamp }, { client }) {
    offered(client, stamp);
    await call(client, "retry");
  },
  async unlinkService({ linkId, reviewed, stamp }, { client }) {
    own(client, stamp, linkId, reviewed);
    await call(client, "unlink", { linkId });
  },
} satisfies Handlers;
