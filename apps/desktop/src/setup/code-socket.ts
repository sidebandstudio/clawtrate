// The socket a pasted setup code's connect opens (docs/design/setup.md §13, F-508): only to a
// `wss://` address, through a dispatcher of its own that checks the gateway's certificate for the
// address's name against the trusted roots whatever the process says (`rejectUnauthorized`
// pinned on) and goes through no proxy, and with a WebSocket that fails the handshake on a
// redirect instead of following it. So a code's credential goes only to the address it names,
// over TLS the system trusts. In a process told to skip certificate checks
// (`NODE_TLS_REJECT_UNAUTHORIZED=0`) no socket opens at all. `apps/desktop/test/code-socket.test.ts`
// proves these against loopback fakes.

import type { WebSocketFactory, WebSocketLike } from "@clawtrate/core";
import { Agent, WebSocket } from "undici";

/** The code's socket, for a process whose environment is `env`, read as each socket opens. */
export function codeSocketFor(env: Readonly<Record<string, string | undefined>>): WebSocketFactory {
  return (url) => {
    if (!/^wss:\/\//i.test(url))
      throw new Error("A setup code connects only to an encrypted address.");
    if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
      throw new Error("This process doesn't check certificates, so no setup code is sent.");
    // Its own dispatcher: no proxy from the environment, and the certificate always checked.
    const dispatcher = new Agent({ connections: 1, connect: { rejectUnauthorized: true } });
    return new WebSocket(url, { dispatcher }) as unknown as WebSocketLike;
  };
}

export const codeSocket: WebSocketFactory = codeSocketFor(process.env);
