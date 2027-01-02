// Clawtrate links from the operating system (`chat-link.ts`). macOS sends
// them as `open-url`, also the one that launches the app; Windows starts the
// app, or a second copy that hands over, with the command the scheme is
// registered with, `"<app>" -- "%1"`. Each link is validated here, and only the
// latest is held until the window takes it. The renderer gets its values, never
// the raw link, which only the copy in Applications may get
// (`move-to-applications.ts`). `clawtrate://open` has none: the renderer gets only
// that it came.

import { CHAT_LINK_SCHEME, deliverChatLink, type ChatLinkDelivery } from "@clawtrate/core";
import { givenSetupLink } from "./other-computer-commands.ts";
import type { ServiceBack, ServicePages } from "./service-pages.ts";

/**
 * The link a launch was given, or null: what follows the first `--`, when it starts
 * with Clawtrate's scheme in any case. After `--` Chromium reads no switches
 * (base/command_line.cc), so a link Windows splits at a quote or a space cannot pass
 * one. One argument is the link; several are a link Windows split, which the parser
 * refuses, since a link holds no space.
 */
export function linkArgument(argv: readonly string[]): string | null {
  const end = argv.indexOf("--");
  if (end === -1) return null;
  const given = argv.slice(end + 1);
  const scheme = `${CHAT_LINK_SCHEME}:`;
  if (given[0]?.slice(0, scheme.length).toLowerCase() !== scheme) return null;
  return given.join(" ");
}

/**
 * Whether a launch's arguments give the switch `--<name>`, read as Chromium and
 * Electron's Node read them: only before the first `--`. A switch after it opens no
 * debugging port or inspector (checked with Electron 45.3.2), so a piece of a link
 * Windows split does not count as one either.
 */
export function givesSwitch(argv: readonly string[], name: string): boolean {
  const end = argv.indexOf("--");
  return (end === -1 ? argv : argv.slice(0, end)).some(
    (arg) => arg === `--${name}` || arg.startsWith(`--${name}=`),
  );
}

/**
 * The arguments that open this app again: its own switches, which can name its data folder, and
 * `link` where Windows puts one. The link this launch was started with has been opened already.
 */
export function argumentsToOpenAgain(argv: readonly string[], link: string | null): string[] {
  const end = argv.indexOf("--");
  const own = argv.slice(1, end === -1 ? undefined : end);
  return link === null ? own : [...own, "--", link];
}

/** The one link waiting for the window: a later link replaces it. */
export class LinkInbox {
  private next = 1;
  private held: ChatLinkDelivery | null = null;
  private raw: string | null = null;
  private readonly arrived: () => void;

  /** `arrived` tells the window a link is waiting. */
  constructor(arrived: () => void) {
    this.arrived = arrived;
  }

  receive(raw: string): void {
    // The setup code's sheet gets the same of a link that was opened as of one that was pasted.
    const link = givenSetupLink(raw);
    const id = this.next++;
    this.held = link === null ? deliverChatLink(id, raw) : { id, status: "pair", link };
    this.raw = raw;
    this.arrived();
  }

  /** The person is back from Slack or Discord: the window shows that service's page. */
  back({ engine, service }: ServiceBack): void {
    this.held = { id: this.next++, status: "connections", service, engine };
    this.raw = null;
    this.arrived();
  }

  /** The waiting link as the system gave it, for a Clawtrate that opens in this one's place. */
  waiting(): string | null {
    return this.raw;
  }

  /** The waiting link, once. */
  take(): ChatLinkDelivery | null {
    const held = this.held;
    this.held = null;
    this.raw = null;
    return held;
  }
}

/** A link from the system: the way back a linking waits for is `pages`', any other the inbox's. */
export function receiveLink(raw: string, pages: Pick<ServicePages, "receive">, inbox: LinkInbox) {
  const back = pages.receive(raw);
  if (back) inbox.back(back);
  else inbox.receive(raw);
}
