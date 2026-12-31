// A thread link in a person's message, drawn as a chip: on the engine from the message's own links
// (`TranscriptItem.links`), as the engine served them, with Unlink beside it for a viewer that can
// write; on a gateway from the list, as before.
import {
  noDesktopUpdates,
  THREAD_LINK_WORDS,
  type ClawtrateBridge,
  type OutgoingMessage,
  type SentThreadLink,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ShelfRow } from "../src/Composer.tsx";
import {
  SentLinkActionsContext,
  SentLinksContext,
  ThreadLinkChip,
  ThreadLinksContext,
  type ThreadLinks,
} from "../src/ThreadLink.tsx";

const ENGINE = "3f2a9c1e-8b7d-4e6f-a5c4-1b2d3e4f5a6b";
const KEY = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";

const refuse = () => Promise.reject(new Error("not in this test"));
const bridge: ClawtrateBridge = {
  desktopUpdates: noDesktopUpdates,
  info: { kind: "desktop", version: "test" },
  getState: () => {
    throw new Error("not in this test");
  },
  subscribe: () => () => {},
  send: refuse,
  invoke: refuse,
  attach: refuse,
};

/** Drawn as the conversation draws it, for a viewer that can write unless `canOperate` is false. */
const inConversation = (node: ReactNode, canOperate = true) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(
        SentLinkActionsContext.Provider,
        {
          value: { canOperate, stamp: { gatewayId: ENGINE, target: 1 }, notice: () => {} },
        },
        node,
      ),
    }),
  );

function drawn(
  shell: Partial<ThreadLinks>,
  sent: readonly SentThreadLink[] | null,
  title = "Beds",
  canOperate = true,
): string {
  const links: ThreadLinks = {
    gatewayId: ENGINE,
    tasks: [],
    open: () => {},
    bot: () => null,
    ...shell,
  };
  const chip = createElement(ThreadLinkChip, { link: { gateway: ENGINE, key: KEY }, title });
  const message = sent === null ? null : { links: sent, messageId: "m1", taskKey: "plan" };
  return inConversation(
    createElement(
      ThreadLinksContext.Provider,
      { value: links },
      createElement(SentLinksContext.Provider, { value: message }, chip),
    ),
    canOperate,
  );
}

const UNLINK = 'aria-label="Unlink Bed notes"';

const open: SentThreadLink = { key: KEY, title: "Bed notes", state: "open" };

describe("a sent message's link chip on the engine", () => {
  it("is the record's open thread, never 'No longer available', whatever the list holds", () => {
    const unlisted = drawn({ engine: true }, [open]);
    expect(unlisted).toContain("Bed notes");
    expect(unlisted).not.toContain(THREAD_LINK_WORDS.gone);
    const listed = drawn(
      {
        engine: true,
        tasks: [{ key: KEY, botId: "pip", title: "Beds, renamed", updatedAt: null }],
      },
      [open],
    );
    expect(listed).toMatch(
      /^<span class="thread-link"><button type="button" class="thread-link-open"/,
    );
    expect(listed).toContain("Bed notes");
  });

  it("says what became of a thread no longer open in a few words, the title whole in its tooltip", () => {
    const archived = drawn({ engine: true }, [{ ...open, state: "archived" }]);
    expect(archived).toContain('data-state="archived"');
    expect(archived).toContain('<b title="Bed notes">Bed notes</b>');
    expect(archived).toContain('<span class="thread-link-state">Settled</span>');
    expect(drawn({ engine: true }, [{ ...open, state: "gone" }])).toContain(">No longer there<");
    expect(archived).not.toContain("That thread");
    const unlinked = drawn({ engine: true }, [{ ...open, state: "unlinked" }]);
    expect(unlinked).toContain('data-state="unlinked"');
    expect(unlinked).toContain('<span class="thread-link-state">No longer linked</span>');
  });

  it("is the words alone for a link only in the text", () => {
    expect(drawn({ engine: true }, [], "Pasted")).toBe("Pasted");
  });
});

describe("Unlink on a sent message's link chip, on the engine", () => {
  const listed = {
    engine: true,
    tasks: [{ key: KEY, botId: "pip", title: "Bed notes", updatedAt: null }],
  };

  it("is the chip's own ✕ at its end, never inside the button that opens its thread", () => {
    const open = drawn(listed, [{ key: KEY, title: "Bed notes", state: "open" }]);
    // One chip: the press that opens the thread, closed before Unlink begins, then Unlink.
    expect(open).toMatch(/^<span class="thread-link"><button[^>]*class="thread-link-open"/);
    expect(open.indexOf("</button>")).toBeLessThan(open.indexOf(UNLINK));
    expect(open).toMatch(
      new RegExp(`<button[^>]*class="chip-remove"[^>]*${UNLINK}.*</button></span>$`),
    );
    const archived = drawn(listed, [{ key: KEY, title: "Bed notes", state: "archived" }]);
    expect(archived).toMatch(/^<span class="thread-link" data-state="archived"/);
    expect(archived).toMatch(new RegExp(`${UNLINK}.*</button></span>$`));
  });

  it("is not on a thread no longer there or no longer linked", () => {
    for (const state of ["gone", "unlinked"] as const) {
      expect(drawn(listed, [{ key: KEY, title: "Bed notes", state }])).not.toContain("Unlink");
    }
  });

  it("is offered only to a viewer that can write", () => {
    const sent = [{ key: KEY, title: "Bed notes", state: "open" as const }];
    expect(drawn(listed, sent, "Beds", false)).not.toContain("Unlink");
  });

  it("is not on a queued message's row, which draws no chip", () => {
    const queued: OutgoingMessage = {
      id: "m2",
      text: "Then check the beds",
      mode: "queue",
      status: "queued",
      runId: "t2",
      messageSeq: null,
      leftAt: 1,
      createdAt: 1,
      error: null,
      attachments: [],
    } as OutgoingMessage;
    const row = inConversation(
      createElement(ShelfRow, {
        message: queued,
        taskKey: "plan",
        stopping: false,
        asking: false,
        steers: true,
        act: () => {},
        onTakenBack: () => {},
        onNotice: () => {},
        engine: true,
      }),
    );
    expect(row).toContain(">Edit<");
    expect(row).not.toContain("Unlink");
    expect(row).not.toContain("thread-link");
  });
});

describe("a sent message's link chip on a gateway", () => {
  it("is drawn from the list, as before", () => {
    expect(drawn({}, [])).toContain(THREAD_LINK_WORDS.gone);
  });

  it("offers no Unlink", () => {
    const listed = { tasks: [{ key: KEY, botId: "pip", title: "Bed notes", updatedAt: null }] };
    expect(drawn(listed, [])).not.toContain("Unlink");
  });
});
