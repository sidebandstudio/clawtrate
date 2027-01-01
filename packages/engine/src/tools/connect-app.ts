// What a bot does when the person asks it to connect an app or an account of theirs (#9120): one
// look at what this build of Clawtrate connects, and one answer. It changes nothing. Where Clawtrate
// connects the app, the person does that from one link. Where it doesn't yet, the bot says so and
// stops: without this a bot adds another company's tool server to its agent program by itself, or
// opens a sign-in nobody expected.
import { z } from "zod";
import type { ChatServiceName } from "@clawtrate/core/chat-service";
import type { GoogleGroup } from "../wire/frames.ts";
import { settingLink } from "./setting-link.ts";
import { defineTool, type Tool } from "./tool.ts";

const NAME_CHARS = 80;

/** Every sentence of this tool that a person or a bot reads. */
export const CONNECT_WORDS = {
  notYet: (app: string) =>
    `This version of Clawtrate can't connect ${app} yet. Nothing was added or opened.`,
  /** What the bot does after it. */
  stop:
    "Tell the person the first sentence. If they said what they want it for, add one sentence on " +
    "how you can help without it, such as with a file they attach. Then stop: don't look for " +
    "another way to connect it, add anything to your agent program or open a page for it, unless " +
    "they ask for that way themselves.",
  /** Where the person links it: a bot can't. */
  theirs: (app: string) => `Clawtrate can connect ${app}. The person does it under Connections.`,
  google: "Call connect_google for this: it shows the person the card.",
  googleElsewhere: (computer: string) =>
    `This bot works on another computer, and only bots on ${computer} can use a Google account.`,
} as const;

/** The names people give what Google sign-in connects, by the group that has it. */
const GOOGLE: Readonly<Record<string, GoogleGroup | "any">> = {
  ...{ google: "any", "google account": "any" },
  ...{ calendar: "calendar", "google calendar": "calendar" },
  ...{ mail: "mail", email: "mail", "e-mail": "mail", gmail: "mail", "google mail": "mail" },
};
const CHAT: Readonly<Record<string, ChatServiceName>> = { slack: "slack", discord: "discord" };
/** How a sentence calls one of these; any other app goes by the name the bot gave. */
const SHOWN: Readonly<Record<string, string>> = {
  ...{ slack: "Slack", discord: "Discord", gmail: "Gmail" },
  ...{ calendar: "a calendar", mail: "a mail account", email: "a mail account" },
  ...{ "e-mail": "a mail account", google: "a Google account" },
};

/** The name as the person gave it, on one line, without "my" or "the" ahead of it. */
const named = (app: string): string =>
  app
    .replaceAll(/[\s\p{Cc}]+/gu, " ")
    .trim()
    .replace(/^(?:my|the|your)\s+/iu, "")
    .trim();

/**
 * The tool for what this build connects: `google`, the groups its `connect_google` has a card for,
 * and `chat`, which of Slack and Discord it offers. A build given neither connects none of them.
 */
export const connectApp = (build: {
  google: readonly GoogleGroup[];
  chat: readonly ChatServiceName[];
}): Tool => {
  const calendar = build.google.includes("calendar");
  const mail = build.google.includes("mail");
  const googles = [...(calendar ? ["a calendar"] : []), ...(mail ? ["mail"] : [])].join(" or ");
  const said = [
    '"connect Slack"',
    ...(calendar ? [] : ['"connect my calendar"']),
    ...(mail ? [] : ['"link my email"']),
  ].join(", ");
  return defineTool({
    name: "connect_app",
    description:
      "Says whether Clawtrate can connect an app or an account of the person's, and how. Call it " +
      `first, before anything else, when they say something like ${said} or "add Notion". ` +
      (googles === ""
        ? ""
        : `If you have connect_google, this isn't for ${googles}: call connect_google at once, unless ` +
          "they name one that isn't Google's. ") +
      "If you already have tools for that app, use those instead. It is not for a phone, a " +
      "computer, T3 Code or a subscription. It changes and opens nothing. Do no more than it " +
      "answers: never add a tool server, a plugin or a connector to your agent program, and never " +
      "open a sign-in or a settings page for an app, unless the person asks for that way themselves.",
    input: {
      app: z
        .string()
        .min(1)
        .max(NAME_CHARS)
        .describe('The app by its English name, such as "Slack", "calendar", "email" or "Notion".'),
    },
    run({ app }, context) {
      const given = named(app) || "that app";
      const key = given.toLowerCase();
      const name = Object.hasOwn(SHOWN, key) ? SHOWN[key]! : given;
      const service = Object.hasOwn(CHAT, key) ? CHAT[key] : undefined;
      if (service !== undefined && build.chat.includes(service)) {
        const link = settingLink(context.record.engineId, context.botId, { place: "connections" });
        return `${CONNECT_WORDS.theirs(name)} ${link}`;
      }
      const group = Object.hasOwn(GOOGLE, key) ? GOOGLE[key] : undefined;
      const has =
        group === "any"
          ? build.google.length > 0
          : group !== undefined && build.google.includes(group);
      if (has)
        return context.elsewhere
          ? CONNECT_WORDS.googleElsewhere(context.computerName?.()?.trim() || "its own computer")
          : CONNECT_WORDS.google;
      return `${CONNECT_WORDS.notYet(name)}\n${CONNECT_WORDS.stop}`;
    },
  });
};
