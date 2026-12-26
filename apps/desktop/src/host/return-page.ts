// The page a person's browser comes back to from a sign-in, served by this Mac for that one sign-in.
// It takes what came with it out of the address, and loads nothing.
import { createHash } from "node:crypto";
import { RETURN_LOGO } from "./return-logo.ts";

const STYLE =
  "body{display:grid;place-content:center;justify-items:center;gap:16px;min-height:100vh;margin:0;" +
  "background:#fff;color:#111213;font:500 17px system-ui,sans-serif}img{width:56px}p{margin:0}" +
  "@media(prefers-color-scheme:dark){body{background:#101112;color:#f3f3f2}}";
const SCRIPT = 'history.replaceState(null,"","/")';

const hashed = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const LOGO = `data:image/png;base64,${RETURN_LOGO}`;

export const RETURN_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    `default-src 'none'; img-src data:; style-src ${hashed(STYLE)}; script-src ${hashed(SCRIPT)}; ` +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export const RETURN_PAGE =
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><script>${SCRIPT}</script>` +
  '<meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark">' +
  `<title>Clawtrate</title><link rel="icon" href="${LOGO}"><style>${STYLE}</style></head>` +
  `<body><img src="${LOGO}" alt=""><p>Return to Clawtrate.</p></body></html>`;
