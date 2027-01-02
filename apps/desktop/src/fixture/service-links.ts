// Slack and Discord in Settings › Connections (#4187): `services=<scene>` gives the fixture's
// engine both services on offer, with links to made-up places, and answers the link commands as an
// engine would, one step at a time and with no service behind them. No workspace, server or
// person here is real, and nothing goes anywhere.
//   offered    both offered, nothing linked
//   linked     Otto answers your Slack messages in Harbour Press; Pip answers in Discord's #rota
//   others     as linked, and another Owner, Rae, has Quartermaster answering Rae's Slack messages
//   use        as linked, with Otto let to use what it can use in Clawtrate
//   nouse      as linked, with a bot on Codex in Slack, which can't be let to
//   update     as linked, with Claude Code too old to let Otto use its tools
//   channel    as linked, and Quartermaster answers in Slack's #desk too
//   read       as channel, with Read channel on
//   unread     as channel, with the last try to turn that on out of time
//   asking     as channel, and Slack open in the browser for Read channel's permission
//   mention    as linked, and Clawtrate mentioned in Slack's #desk: to choose a bot and link
//   unnamed    the same, in a channel Slack gave no name for
//   mentioning  as linked, and waiting for the person to mention Clawtrate in Slack
//   channels   as linked, and two more channels in Slack, which gave no name for either
//   removed    as linked, with Clawtrate removed in Slack
//   ended      as linked, with the sign-in to Slack ended
//   permission as linked, with a permission missing in Slack
//   gone       as linked, with #rota gone in Discord
//   moved      as linked, with Otto's place in Slack linked from another computer since
//   over       as linked, with Otto's link in Slack ended and no reason given
//   unrevoked  Discord as linked; Slack unlinked, and Slack never confirmed that its sign-in ended
//   newer      as linked, with Otto not answering in Slack for a reason this app doesn't know
//   unreachable  as linked, and Slack and Discord can't reach the bots
//   outdated   as unreachable, as the engine is too old for the channel service
//   cleanup    Discord as linked; Slack unlinked, and Slack hasn't confirmed the app is gone
//   browser    offered, and Slack open in the browser
//   confirm    offered, and back from Slack with Harbour Press, to choose a bot and link
//   move       as linked, and back from Slack in Harbour Press again: linking moves Otto's link
//   direct     offered, and back from Discord, to choose a bot for the direct messages there
//   place      offered, and /clawtrate link used in #rota, to confirm
//   made       Otto linked to your Slack messages, before this window opened
//   admin      offered, and Slack said before then that its admin has to approve the app first
//   codex      offered, and every bot runs on Codex
//   servers    as linked, and Pip answers your Discord messages, and Otto in another #rota, of
//              another server
//   answers    your own messages linked in Slack and Discord, where the engine lets a bot answer and
//              nothing more, as an engine does today
//   rooms      as answers, with a channel in each instead of Discord's messages, with no name given
//   elsewhere  offered, and the person linking Slack on another device: nothing of it comes here
// `servicesay=` says how it answers: `refuse`, every command is refused; `wait`, the service stays
// open in the browser when a channel is linked, and Slack also at a first link; `late`, a place's
// time runs out just before it is confirmed; `not`, linking it ends with nothing linked; `held`,
// another computer has the place until the person says to link it here instead.
// `clawtrateServices(step)` in the page has it take the next step: the person
// comes `back` from Slack, or `mentioned` Clawtrate in a channel there, which in Discord is its
// command used in #rota; the wait `expired`, was `refused` or needs the `admin`; a link was `made`
// on another device; or, from now on, it does `answer` or `refuse`.

import type {
  BridgeCommand,
  ChatLinkDelivery,
  ClawtrateState,
  ServiceLink,
  ServiceLinkChannel,
  ServiceLinking,
  ServiceLinkPlace,
  ServiceLinksState,
} from "@clawtrate/core";
import { OTHER_HOST, OTHER_NAME } from "./other-computer.ts";

const SCENES = [
  "offered",
  "linked",
  "others",
  "use",
  "nouse",
  "update",
  "channel",
  "read",
  "unread",
  "asking",
  "mention",
  "unnamed",
  "mentioning",
  "channels",
  "removed",
  "ended",
  "permission",
  "gone",
  "moved",
  "over",
  "unrevoked",
  "newer",
  "unreachable",
  "outdated",
  "cleanup",
  "browser",
  "confirm",
  "move",
  "direct",
  "place",
  "made",
  "admin",
  "codex",
  "servers",
  "answers",
  "rooms",
  "elsewhere",
  "unmarked",
] as const;
export type ServicesScene = (typeof SCENES)[number];

export const isServicesScene = (value: string | null): value is ServicesScene =>
  SCENES.some((scene) => scene === value);

/** A fixed time on 22 December 2026, so the pictures don't change with the clock. */
const LINKED_AT = Date.UTC(2026, 11, 22, 14, 2);

/** The person's own link, which names its place. */
type OwnLink = ServiceLink & ServiceLinkPlace;
const SLACK: OwnLink = {
  id: "link-slack",
  service: "slack",
  workspaceId: "T0HARBOUR",
  workspace: "Harbour Press",
  placeId: "D0HARBOUR",
  place: null,
  direct: true,
  audience: "private",
  botId: "otto",
  by: null,
  linkedAt: LINKED_AT,
  offers: ["use"],
  use: "off",
  read: null,
  trouble: null,
};
const DISCORD: OwnLink = {
  id: "link-discord",
  service: "discord",
  workspaceId: "880000000000000001",
  // Known only where the app was added to the server.
  workspace: null,
  placeId: "880000000000000002",
  place: "#rota",
  direct: false,
  audience: "private",
  botId: "pip",
  by: null,
  linkedAt: LINKED_AT,
  offers: [],
  use: null,
  read: null,
  trouble: null,
};
/** Another person's says no place: it would be that person's own id there. */
const { placeId: _own, ...PRIVATE } = SLACK;
const RAES: ServiceLink = {
  ...PRIVATE,
  id: "link-slack-rae",
  botId: "quartermaster",
  by: "Rae",
};
export const DESK: OwnLink = {
  ...SLACK,
  id: "link-desk",
  placeId: "C0DESK",
  place: "#desk",
  direct: false,
  audience: "shared",
  botId: "quartermaster",
  offers: ["read", "place"],
  use: null,
  read: "off",
};
/** As an engine says them that offers nothing beyond the bot: it reads no channel, named or not. */
export const ANSWERS: { slack: OwnLink; discord: OwnLink; desk: OwnLink; rota: OwnLink } = {
  slack: { ...SLACK, offers: [] },
  discord: {
    ...DISCORD,
    workspaceId: "@me",
    placeId: "880000000000000003",
    place: null,
    direct: true,
    use: "off",
  },
  desk: { ...DESK, place: null, offers: [], read: null },
  rota: { ...DISCORD, place: null, audience: "shared" },
};
/** Two channels Slack gave no name for, as while Read channel is off. */
const UNNAMED: OwnLink[] = [
  { ...DESK, place: null },
  {
    ...DESK,
    id: "link-proofs",
    placeId: "C0PROOF",
    place: null,
    botId: "pip",
    linkedAt: LINKED_AT + 68 * 60_000,
  },
];
/** The public channels Clawtrate was added to there. */
const CHANNELS: ServiceLinkChannel[] = [
  { placeId: DESK.placeId, place: "#desk" },
  { placeId: "C0PRESS", place: "#press-day" },
  { placeId: "C0PROOF", place: "#proofs" },
];

const placeOf = ({
  service,
  workspaceId,
  workspace,
  placeId,
  place,
  direct,
  audience,
}: ServiceLinkPlace): ServiceLinkPlace => ({
  service,
  workspaceId,
  workspace,
  placeId,
  place,
  direct,
  audience,
});

/** The step that asks for a bot, once a place is known. */
type Confirming = Extract<ServiceLinking, { step: "confirm" }>;

const BACK_FROM_SLACK: Confirming = {
  step: "confirm",
  request: "request-slack",
  ...placeOf(SLACK),
  chosenAt: null,
  laterIgnored: false,
};
/** Who the person is there is all Discord says: that alone gives their direct messages. */
const BACK_FROM_DISCORD: Confirming = {
  step: "confirm",
  request: "request-discord",
  person: "Sky",
  ...placeOf(ANSWERS.discord),
  chosenAt: null,
  laterIgnored: false,
};
const MENTIONED: Confirming = {
  step: "confirm",
  request: "request-desk",
  ...placeOf(DESK),
  chosenAt: LINKED_AT,
  laterIgnored: false,
};
const USED_IN_ROTA: Confirming = {
  step: "confirm",
  request: "request-rota",
  ...placeOf(DISCORD),
  chosenAt: LINKED_AT,
  laterIgnored: false,
};

function sceneState(
  scene: Exclude<ServicesScene, "unmarked">,
  bots: readonly { id: string }[],
): ServiceLinksState {
  const base: ServiceLinksState = {
    reviewed: 1,
    offered: ["slack", "discord"],
    reachable: true,
    addToServer: "https://chat.example.com/discord/server",
    links: [],
    cannotLink: [{ botId: "marlow", why: "codex" }],
    linking: null,
  };
  switch (scene) {
    case "offered":
    case "elsewhere":
      return base;
    case "linked":
      return { ...base, links: [SLACK, DISCORD] };
    case "others":
      return { ...base, links: [SLACK, RAES, DISCORD] };
    case "removed":
      return { ...base, links: [{ ...SLACK, trouble: "app-removed" }, DISCORD] };
    case "ended":
      return { ...base, links: [{ ...SLACK, trouble: "sign-in-ended" }, DISCORD] };
    case "permission":
      return { ...base, links: [{ ...SLACK, trouble: "permission-missing" }, DISCORD] };
    case "gone":
      return { ...base, links: [SLACK, { ...DISCORD, trouble: "place-gone" }] };
    case "moved":
      return { ...base, links: [{ ...SLACK, trouble: "moved" }, DISCORD] };
    case "over":
      return { ...base, links: [{ ...SLACK, trouble: "ended" }, DISCORD] };
    case "unrevoked":
      return { ...base, links: [{ ...SLACK, trouble: "unrevoked" }, DISCORD] };
    case "unreachable":
      return { ...base, reachable: false, links: [SLACK, DISCORD] };
    case "outdated":
      return { ...base, reachable: false, outdated: true, links: [SLACK, DISCORD] };
    case "use":
      return { ...base, links: [{ ...SLACK, use: "on" }, DISCORD] };
    case "nouse":
      return { ...base, links: [{ ...SLACK, botId: "marlow", use: "codex" }, DISCORD] };
    case "update":
      return { ...base, links: [{ ...SLACK, needsUpdate: true }, DISCORD] };
    case "channel":
      return { ...base, links: [SLACK, DESK, DISCORD] };
    case "read":
      return { ...base, links: [SLACK, { ...DESK, read: "on" }, DISCORD] };
    case "unread":
      return {
        ...base,
        links: [SLACK, { ...DESK, readEnded: "expired" }, DISCORD],
      };
    case "asking":
      return { ...base, links: [SLACK, { ...DESK, read: "asking" }, DISCORD] };
    case "mention":
      return { ...base, links: [SLACK, DISCORD], linking: MENTIONED };
    case "servers":
      return {
        ...base,
        links: [
          SLACK,
          { ...ANSWERS.discord, id: "link-discord-direct", offers: ["use"] },
          { ...DISCORD, workspace: "Harbour Press" },
          {
            ...DISCORD,
            id: "link-discord-other",
            workspaceId: "880000000000000011",
            workspace: "Night crew",
            placeId: "880000000000000012",
            botId: "otto",
            linkedAt: LINKED_AT + 68 * 60_000,
          },
        ],
      };
    case "answers":
      return { ...base, links: [ANSWERS.slack, ANSWERS.discord] };
    case "rooms":
      return { ...base, links: [ANSWERS.slack, ANSWERS.desk, ANSWERS.rota] };
    case "unnamed":
      return {
        ...base,
        links: [SLACK, DISCORD],
        linking: { ...MENTIONED, place: null, laterIgnored: true },
      };
    case "mentioning":
      return {
        ...base,
        links: [SLACK, DISCORD],
        linking: { step: "command", service: "slack", person: null },
      };
    case "channels":
      return { ...base, links: [SLACK, ...UNNAMED, DISCORD] };
    case "newer":
      return {
        ...base,
        links: [{ ...SLACK, trouble: "resting" as ServiceLink["trouble"] }, DISCORD],
      };
    case "cleanup":
      return { ...base, links: [{ ...SLACK, trouble: "cleanup" }, DISCORD] };
    case "browser":
      return { ...base, linking: { step: "browser", service: "slack" } };
    case "confirm":
      return { ...base, linking: BACK_FROM_SLACK };
    case "move":
      return { ...base, links: [SLACK, DISCORD], linking: BACK_FROM_SLACK };
    case "direct":
      return { ...base, linking: BACK_FROM_DISCORD };
    case "place":
      return {
        ...base,
        linking: USED_IN_ROTA,
      };
    case "made":
      return {
        ...base,
        links: [SLACK],
        linking: { step: "linked", service: "slack", linkId: SLACK.id },
      };
    case "admin":
      return { ...base, linking: { step: "ended", service: "slack", why: "admin" } };
    case "codex":
      return {
        ...base,
        cannotLink: bots.map((bot) => ({ botId: bot.id, why: "codex" as const })),
      };
  }
}

/** With the id of the linking under way, as an engine sends it: each has its own. */
function identified(state: ServiceLinksState, begins = false): ServiceLinksState {
  const { linkingId = `linking-${state.reviewed}`, ...rest } = state;
  const { step } = rest.linking ?? {};
  if (step === undefined || step === "linked" || step === "ended") return rest;
  return { ...rest, linkingId: begins ? `linking-${state.reviewed}` : linkingId };
}

/** Whether the engine lets a link's person change more than its bot, as it says of each link. */
let offersMore = true;
export function servicesScene(scene: ServicesScene, state: ClawtrateState): ClawtrateState {
  offersMore = scene !== "answers" && scene !== "rooms";
  // A paired device that isn't marked as the owner's: the engine shows it no accounts and no links.
  if (scene === "unmarked") {
    const { connections: _accounts, serviceLinks: _links, ...rest } = state;
    const { google: _google, ...connection } = state.connection;
    const servicesOnceMarked = ["slack", "discord"] as const;
    const otherComputer = { name: OTHER_NAME, host: OTHER_HOST, current: true, here: "this Mac" };
    return {
      ...rest,
      connection: { ...connection, computer: OTHER_NAME, otherComputer, servicesOnceMarked },
    };
  }
  return { ...state, serviceLinks: identified(sceneState(scene, state.bots)) };
}

const SAYS = ["refuse", "wait", "late", "not", "held"] as const;
let says: (typeof SAYS)[number] | null = null;
/** How the engine answers link commands from now on (`servicesay=`): at once, unless named. */
export const servicesSay = (value: string | null) => {
  says = SAYS.find((each) => each === value) ?? null;
};

/**
 * The browser's way back while Slack is being linked, as the desktop host hands it to the window:
 * `clawtrate://chat-link?request=request-slack&code=…`. What the engine says next is `servicesStep`'s.
 */
export function servicesBack(
  id: number,
  raw: string,
  { connection, serviceLinks }: ClawtrateState,
): ChatLinkDelivery | null {
  const { request, service } = BACK_FROM_SLACK;
  if (!raw.startsWith(`clawtrate://chat-link?request=${request}&code=`)) return null;
  if (serviceLinks?.linking?.service !== service) return null;
  return { id, status: "connections", service, engine: connection.gatewayId ?? "" };
}

/** The engine's next step by itself, with no command from this device (`clawtrateServices`). */
export function servicesStep(
  step: "back" | "mentioned" | "expired" | "refused" | "admin" | "made" | "answer" | "refuse",
  state: ClawtrateState,
): ClawtrateState {
  const links = state.serviceLinks;
  if (step === "answer" || step === "refuse") servicesSay(step);
  if (!links || step === "answer" || step === "refuse") return state;
  const next: Partial<ServiceLinksState> =
    step === "back"
      ? { linking: BACK_FROM_SLACK }
      : step === "mentioned"
        ? {
            linking:
              links.linking?.service === "discord" ? USED_IN_ROTA : { ...MENTIONED, place: null },
          }
        : step === "made"
          ? { links: [...links.links, SLACK] }
          : {
              linking: links.linking && {
                step: "ended",
                service: links.linking.service,
                why: step,
              },
            };
  const serviceLinks = identified({ ...links, ...next, reviewed: links.reviewed + 1 });
  return { ...state, serviceLinks };
}

/**
 * The link commands, answered as an engine would: the person comes back from Slack with its
 * workspace, and from Discord with their direct messages there; a link is made, moved or ended at
 * once.
 */
export function servicesCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
): Promise<unknown> | undefined {
  const links = get().serviceLinks;
  if (!links) return undefined;
  if (says === "refuse" && /ServiceLink|ServiceChannel|unlinkService/.test(command.type))
    return Promise.reject(new Error("The engine refused that. Nothing changed."));
  const put = (next: Partial<ServiceLinksState>, begins = false) => {
    const serviceLinks = identified({ ...links, ...next, reviewed: links.reviewed + 1 }, begins);
    set({ ...get(), serviceLinks });
  };
  switch (command.type) {
    case "startServiceLink": {
      const linking: ServiceLinking =
        command.service === "slack"
          ? says === "wait"
            ? { step: "browser", service: "slack" }
            : BACK_FROM_SLACK
          : BACK_FROM_DISCORD;
      put({ linking }, true);
      return Promise.resolve();
    }
    case "linkServiceChannel": {
      const service = links.links.find((each) => each.id === command.linkId)?.service ?? "slack";
      const linking: ServiceLinking =
        says === "wait" ? { step: "browser", service } : { step: "command", service, person: null };
      put({ linking }, true);
      return Promise.resolve();
    }
    case "cancelServiceLink":
      if (!links.linking || command.linkingId !== links.linkingId)
        return Promise.reject(new Error("This can't be finished any more. Start again."));
      put({ linking: { step: "ended", service: links.linking.service, why: "cancelled" } });
      return Promise.resolve();
    case "confirmServiceLink": {
      const { linking } = links;
      if (linking?.step !== "confirm") return Promise.reject(new Error("That request ended."));
      if (says === "late" || says === "not") {
        const late = says === "late";
        put({
          linking: { step: "ended", service: linking.service, why: late ? "expired" : "refused" },
        });
        // The refusal comes once the page has drawn that end.
        return new Promise((_, refuse) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              refuse(
                new Error(
                  late ? "This can't be finished any more. Start again." : "Nothing was linked.",
                ),
              ),
            ),
          ),
        );
      }
      const there = links.links.find(
        (each) =>
          each.by === null &&
          each.placeId === linking.placeId &&
          (each.trouble === null || each.trouble === "permission-missing"),
      );
      if ((there?.id ?? null) !== command.replaces)
        return Promise.reject(new Error("That link has changed. Look at it again."));
      if (says === "held" && !command.instead) {
        put({ linking: { ...linking, elsewhere: true } });
        return Promise.resolve();
      }
      const made: ServiceLink = {
        id: there?.id ?? `link-${linking.service}-${links.reviewed}`,
        ...placeOf(linking),
        botId: command.botId,
        by: null,
        linkedAt: LINKED_AT,
        offers: !offersMore
          ? []
          : linking.direct
            ? ["use"]
            : linking.service === "slack"
              ? ["read", "place"]
              : [],
        use: linking.direct ? "off" : null,
        read: offersMore && linking.service === "slack" && !linking.direct ? "off" : null,
        trouble: null,
      };
      put({
        // What ended in that place goes with it, as on an engine.
        links: [
          ...links.links.filter((each) => each.by !== null || each.placeId !== made.placeId),
          made,
        ],
        linking: {
          step: "linked",
          service: linking.service,
          linkId: made.id,
          ...(linking.direct && {
            appId: linking.service === "slack" ? "A0CLAWTRATE" : "900000000000000001",
          }),
        },
      });
      return Promise.resolve();
    }
    case "changeServiceLinkBot":
      put({
        links: links.links.map((each) =>
          each.id === command.linkId
            ? { ...each, botId: command.botId, use: each.use && "off", read: each.read && "off" }
            : each,
        ),
      });
      return Promise.resolve();
    case "setServiceLinkUse":
      put({
        links: links.links.map((each) =>
          each.id === command.linkId ? { ...each, use: command.on ? "on" : "off" } : each,
        ),
      });
      return Promise.resolve();
    case "setServiceLinkRead":
      put({
        links: links.links.map((each) => {
          if (each.id !== command.linkId) return each;
          const { readEnded: _why, ...link } = each;
          return { ...link, read: command.on ? "on" : "off" };
        }),
      });
      return Promise.resolve();
    case "readServiceChannels":
      return Promise.resolve(CHANNELS);
    case "changeServiceLinkPlace": {
      const to = CHANNELS.find((each) => each.placeId === command.placeId);
      if (!to) return Promise.reject(new Error("That channel is gone."));
      put({
        links: links.links.map((each) =>
          each.id === command.linkId ? { ...each, ...to, read: "off" } : each,
        ),
      });
      return Promise.resolve();
    }
    case "retryServiceLinks":
      put({ reachable: true });
      return Promise.resolve();
    case "unlinkService":
      put({
        links: links.links.filter((each) => each.id !== command.linkId),
        // How one ended stays until another starts, as in the engine.
        linking: links.linking?.step === "ended" ? links.linking : null,
      });
      return Promise.resolve();
    default:
      return undefined;
  }
}
