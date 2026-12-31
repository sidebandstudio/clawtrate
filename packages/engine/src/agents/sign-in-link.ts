// The link a sign-in on this computer prints beside opening its page (#8994), taken from one line
// of its output. Codex's leads back to its own server here, so it is good in a browser on this
// computer alone (`print_login_server_start` in codex-rs/cli/src/login.rs, `build_authorize_url` in
// codex-rs/login/src/server.rs; rust-v0.180.0). Claude Code's isn't the one it opens: its page ends
// on a code to paste into the same sign-in. Anything else is no link.
import { stripVTControlCharacters } from "node:util";
import { claudeSignInAddress, SIGN_IN_ADDRESS_MAX_CHARS } from "@clawtrate/agents";
import type { KnownAgent } from "../wire/frames.ts";

export interface SignInLink {
  /** The link in this line of the output, or none. */
  readonly pick: (line: string) => string | undefined;
  /** Its page can end on a code, which the program takes on its standard input. */
  readonly takesCode: boolean;
}

/** What Claude Code 2.1.92 printed on the link's own line; later ones print it on the one before. */
const VISIT = /^If the browser didn['’]t open, visit:\s*/u;

function claudeLink(line: string): string | undefined {
  const link = claudeSignInAddress(stripVTControlCharacters(line).trim().replace(VISIT, ""));
  return link !== undefined && new URL(link).pathname.endsWith("/oauth/authorize")
    ? link
    : undefined;
}

function codexLink(line: string): string | undefined {
  const text = stripVTControlCharacters(line).trim();
  if (!text.startsWith("https://auth.openai.com/oauth/authorize?")) return undefined;
  if (text.length > SIGN_IN_ADDRESS_MAX_CHARS || /[\s\p{Cc}]/u.test(text)) return undefined;
  const url = URL.parse(text);
  const ways = url?.searchParams.getAll("redirect_uri") ?? [];
  const back = URL.parse(ways[0] ?? "");
  return url !== null &&
    url.href.length <= SIGN_IN_ADDRESS_MAX_CHARS &&
    ways.length === 1 &&
    back?.protocol === "http:" &&
    ["127.0.0.1", "localhost"].includes(back.hostname) &&
    back.pathname === "/auth/callback"
    ? url.href
    : undefined;
}

export const SIGN_IN_LINKS: Partial<Record<KnownAgent, SignInLink>> = {
  claude: { pick: claudeLink, takesCode: true },
  codex: { pick: codexLink, takesCode: false },
};
