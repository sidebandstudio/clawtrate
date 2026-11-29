// The links the host hands over (docs/design/links.md, F-248): the one waiting, what it leads to,
// and the "Can't open link" card. Opening a chat is the shell's; the text goes into its composer.

import type { ChatLinkDelivery, ClawtrateState, HostInfo } from "@clawtrate/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { LINK_REFUSALS, linkOutcome, type LinkRefusal } from "./chat-links.ts";

/** A link that opens a bot's chat, for the shell: the host's number for it, the bot and the text. */
export type OpeningLink = { id: number; botId: string; text: string };

/**
 * The one link waiting, a later one replacing it, and where it leads on the state there is now. A
 * valid link waits while startup loads, and for a closing card to hand focus back; one that can't
 * open gives the card and is let go. Nothing is tried again on its own. `shellShown`: the shell
 * is the screen, so a chat can open.
 */
export function useChatLinks(state: ClawtrateState, info: HostInfo, shellShown: boolean) {
  const bridge = useBridge();
  const [pending, setPending] = useState<ChatLinkDelivery | null>(null);
  const [refused, setRefused] = useState<{ id: number; refusal: LinkRefusal } | null>(null);
  /** Set while a closed card's focus is on its way back. */
  const [settling, setSettling] = useState(false);
  const cardOpen = useRef(false);
  useEffect(() => {
    cardOpen.current = refused !== null;
  }, [refused]);
  useEffect(
    () =>
      bridge.onChatLink?.((delivery) => {
        // A later link replaces the one waiting, and the card a refused one left: it is judged
        // once that card has given focus back.
        if (cardOpen.current) {
          cardOpen.current = false;
          setRefused(null);
          setSettling(true);
        }
        setPending(delivery);
      }),
    [bridge],
  );
  const outcome =
    pending && !settling && !refused
      ? linkOutcome(pending.status === "valid" ? pending.link : null, state, info)
      : null;
  if (pending && outcome?.kind === "refuse") {
    setPending(null);
    setRefused({ id: pending.id, refusal: outcome.refusal });
  }
  const opening: OpeningLink | null =
    pending?.status === "valid" && outcome?.kind === "open" && shellShown
      ? { id: pending.id, botId: outcome.botId, text: pending.link.text }
      : null;
  /** The composer put the link's text in, or the person kept their draft: it is let go. */
  const opened = useCallback(
    (id: number) => setPending((now) => (now?.id === id ? null : now)),
    [],
  );
  const card = refused && (
    <LinkRefused
      key={refused.id}
      refusal={refused.refusal}
      onClose={() => {
        setRefused(null);
        setSettling(true);
      }}
      onFocusReturned={() => setSettling(false)}
    />
  );
  return { opening, opened, card };
}

/**
 * "Can't open link": the existing card, its title and reason its name and description, Close
 * focused. Enter or Escape closes it and focus goes back to where it was, or, when the app has
 * just opened, to the screen's heading or title.
 */
function LinkRefused({
  refusal,
  onClose,
  onFocusReturned,
}: {
  refusal: LinkRefusal;
  onClose: () => void;
  onFocusReturned: () => void;
}) {
  const fallback = useRef<HTMLElement | null>(null);
  // Before the dialog's own effect reads it: the heading, or the title pill, on screen now.
  useLayoutEffect(() => {
    fallback.current = screenHeading();
  }, []);
  return (
    <Dialog
      kind="confirm"
      labelledBy="link-refused-title"
      describedBy="link-refused-text"
      onClose={onClose}
      role="alertdialog"
      testId="link-refused"
      fallbackFocus={fallback}
      onFocusReturned={() => {
        // Opened over nothing focused, the card's focus had nowhere to go back to.
        if (document.activeElement === document.body) screenHeading()?.focus();
        onFocusReturned();
      }}
    >
      <div className="b-confirm" data-refusal={refusal}>
        <h2 id="link-refused-title">Can't open link</h2>
        <p id="link-refused-text">{LINK_REFUSALS[refusal]}</p>
        <div className="b-actions">
          <button type="button" className="button" onClick={onClose} data-b-focus="">
            Close
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** The current screen's heading, made focusable when it isn't, or else the conversation's title. */
function screenHeading(): HTMLElement | null {
  const shown = (element: HTMLElement) =>
    element.getClientRects().length > 0 && !element.closest("[inert], dialog");
  const heading = [...document.querySelectorAll<HTMLElement>(".app h1")].find(shown);
  if (heading) {
    if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
    return heading;
  }
  return [...document.querySelectorAll<HTMLElement>(".app .title-pill")].find(shown) ?? null;
}
