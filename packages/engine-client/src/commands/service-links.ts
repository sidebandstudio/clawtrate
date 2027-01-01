// Linking a bot to Slack or Discord (#4187), from Settings, and answering what waits from there, in
// its chat. Each step is the engine's to allow: it goes by whose device this is. Nothing here is
// asked twice: a call whose answer is lost shows in what the engine says next.
import type {
  ChatServiceName,
  HelloStamp,
  ServiceLinksState,
  ServicePage,
  ServiceWaitDecision,
} from "@clawtrate/core";
import type { ServiceWaiting } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import { serviceWaitCardOf } from "../fold/service-links.ts";
import type { Handlers, Viewer } from "../session.ts";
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
 * Asks the engine for an address at the service, and opens it. Only where the host can open a
 * browser, and is there when it comes back. `now` says how what was asked for stands.
 */
async function begin(
  { client, policy }: Pick<Viewer, "client" | "policy">,
  kind: "start" | "channel" | "read",
  service: ChatServiceName,
  payload: Record<string, unknown>,
  now: (links: ServiceLinksState, request: string) => ReturnType<ServicePage["stands"]>,
): Promise<void> {
  if (!policy.openService) throw new NotAvailable();
  const engine = client.state.connection.gatewayId ?? "";
  const { request, url } = ((await client.call(`serviceLinks.${kind}`, payload)) ?? {}) as {
    request?: string;
    url?: string;
  };
  if (request === undefined || url === undefined) return;
  const stands = () => {
    // Shown another engine since: what this one asked for isn't that one's to have.
    if ((client.state.connection.gatewayId ?? "") !== engine) return "over";
    const { serviceLinks } = client.state;
    return serviceLinks === undefined ? "waiting" : now(serviceLinks, request);
  };
  const finish = (code: string) => call(client, "finish", { request, code });
  await policy.openService({ url, request, service, engine, stands, finish });
}

/** How a linking of `service` stands. */
const linkingOf =
  (service: ChatServiceName) =>
  ({ linking }: ServiceLinksState, request: string) => {
    if (linking?.service !== service || linking.step === "ended") return "over";
    if (linking.step === "confirm" && linking.request !== request) return "over";
    return linking.step === "browser" ? "waiting" : "on";
  };

/** The engine's own name for each choice. */
const DECISIONS: Record<ServiceWaitDecision, string> = {
  answer: "run",
  post: "post",
  again: "again",
  dismiss: "dismiss",
};

export const SERVICE_LINK_COMMANDS = {
  async startServiceLink({ service, stamp }, session) {
    if (!offered(session.client, stamp).offered.includes(service)) throw new NotAvailable();
    await begin(session, "start", service, { service }, linkingOf(service));
  },
  async linkServiceChannel({ linkId, stamp }, session) {
    const { links } = offered(session.client, stamp);
    const service = links.find(({ by, id }) => id === linkId && by === null)?.service;
    if (service === undefined) throw new Error(LINK_CHANGED);
    try {
      await begin(session, "channel", service, { linkId }, linkingOf(service));
    } catch (error) {
      if (!(error instanceof NotAvailable)) throw error;
      // An engine from before that call: over the service's page once more, then the channel.
      await begin(session, "start", service, { service }, linkingOf(service));
    }
  },
  async cancelServiceLink({ linkingId, stamp }, { client }) {
    offered(client, stamp);
    await call(client, "cancel", { linkingId });
  },
  async confirmServiceLink({ replaces, reviewed, stamp, type: _, ...confirm }, { client }) {
    const { links, reviewed: now } = offered(client, stamp);
    if (now > reviewed) throw new Error(LINK_CHANGED);
    const was = links.find(({ id }) => id === replaces)?.botId ?? null;
    await call(client, "confirm", { ...confirm, replaces, was });
  },
  async changeServiceLinkBot({ botId, linkId, reviewed, stamp }, { client }) {
    const { botId: was } = own(client, stamp, linkId, reviewed);
    await call(client, "bot", { linkId, botId, was });
  },
  async setServiceLinkUse({ linkId, on, reviewed, stamp }, { client }) {
    own(client, stamp, linkId, reviewed);
    await call(client, "use", { linkId, on });
  },
  async setServiceLinkRead({ linkId, on, reviewed, stamp }, session) {
    const { client } = session;
    own(client, stamp, linkId, reviewed);
    if (!on) return call(client, "read", { linkId, on });
    await begin(session, "read", "slack", { linkId, on }, ({ links }) => {
      const read = links.find(({ by, id }) => id === linkId && by === null)?.read;
      return read === "asking" ? "waiting" : read === "on" ? "on" : "over";
    });
  },
  /** No engine lets a person choose another channel for a link yet. */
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
  async readServiceWaits({ key, stamp }, { client }) {
    offered(client, stamp);
    const waiting = (await client.call("serviceLinks.waiting", {
      taskId: key,
    })) as ServiceWaiting[];
    // As the chat's row finds them: among all the engine sent, and as they are now.
    const links = client.serviceLinks();
    // An engine from before `taskId` gives those of every task.
    return waiting
      .filter(({ taskId }) => taskId === key)
      .flatMap((each) => serviceWaitCardOf(each, links, client.hideOwn) ?? []);
  },
  async decideServiceWait({ decision, digest, seq, stamp }, { client }) {
    offered(client, stamp);
    // What came of it shows in what the engine says next.
    await call(client, DECISIONS[decision], { seq, ...(digest !== null && { digest }) });
  },
} satisfies Handlers;
