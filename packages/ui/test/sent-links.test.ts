// A thread link in a person's message, drawn as a chip: on the engine from the message's own links
// (`TranscriptItem.links`), as the engine served them; on a gateway from the list, as before.
import { THREAD_LINK_WORDS, type SentThreadLink } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  SentLinksContext,
  ThreadLinkChip,
  ThreadLinksContext,
  type ThreadLinks,
} from "../src/ThreadLink.tsx";

const ENGINE = "3f2a9c1e-8b7d-4e6f-a5c4-1b2d3e4f5a6b";
const KEY = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";

function drawn(
  shell: Partial<ThreadLinks>,
  sent: readonly SentThreadLink[] | null,
  title = "Beds",
): string {
  const links: ThreadLinks = {
    gatewayId: ENGINE,
    tasks: [],
    open: () => {},
    bot: () => null,
    ...shell,
  };
  const chip = createElement(ThreadLinkChip, { link: { gateway: ENGINE, key: KEY }, title });
  return renderToStaticMarkup(
    createElement(
      ThreadLinksContext.Provider,
      { value: links },
      createElement(SentLinksContext.Provider, { value: sent }, chip),
    ),
  );
}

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
    expect(listed).toMatch(/^<button/);
    expect(listed).toContain("Bed notes");
  });

  it("says what became of a thread no longer open in a few words, the title whole in its tooltip", () => {
    const archived = drawn({ engine: true }, [{ ...open, state: "archived" }]);
    expect(archived).toContain('data-state="archived"');
    expect(archived).toContain('<b title="Bed notes">Bed notes</b>');
    expect(archived).toContain('<span class="thread-link-state">Archived</span>');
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

describe("a sent message's link chip on a gateway", () => {
  it("is drawn from the list, as before", () => {
    expect(drawn({}, [])).toContain(THREAD_LINK_WORDS.gone);
  });
});
