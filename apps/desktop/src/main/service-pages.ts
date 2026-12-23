// The way to Slack or Discord and back (#4187). The page where the app is allowed opens in the
// person's browser, which comes back with `clawtrate://chat-link?request=…&code=…`. The code goes
// to the engine that asked for the page and is never logged, and no window gets it.
import type { ServicePage } from "@clawtrate/core";

const LINK_MAX = 2_000;

/** What such a link holds, or null when it isn't exactly one. */
function answerOf(raw: string): { request: string; code: string } | null {
  if (raw.length > LINK_MAX || !URL.canParse(raw)) return null;
  const { hash, host, pathname, protocol, searchParams } = new URL(raw);
  if (protocol !== "clawtrate:" || host !== "chat-link" || hash !== "") return null;
  const [request, code] = [searchParams.get("request"), searchParams.get("code")];
  if (!/^\/?$/.test(pathname) || searchParams.size !== 2 || !request || !code) return null;
  return { request, code };
}

export class ServicePages {
  readonly #open: (url: string) => Promise<void>;
  /** The page opened last: linking goes one at a time. */
  #page: ServicePage | undefined;
  #answered = false;

  constructor(open: (url: string) => Promise<void>) {
    this.#open = open;
  }

  readonly open = async (page: ServicePage): Promise<void> => {
    if (new URL(page.url).protocol !== "https:") throw new Error("That page can't be opened.");
    this.#page = page;
    this.#answered = false;
    await this.#open(page.url);
  };

  /** Whether the link is the answer to the page opened last. It is passed on once. */
  receive(raw: string): boolean {
    const answer = answerOf(raw);
    const page = this.#page;
    if (answer === null || page === undefined || answer.request !== page.request) return false;
    if (this.#answered) return true;
    this.#answered = true;
    // The engine says what became of it. One that didn't reach it can be opened again.
    page.finish(answer.code).catch(() => {
      if (this.#page === page) this.#answered = false;
    });
    return true;
  }
}
