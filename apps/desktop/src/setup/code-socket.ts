// The socket a pasted setup code's connect opens (docs/design/setup.md §13, F-508): only to a
// `wss://` address, with the platform's WebSocket, which checks the gateway's certificate for the
// address's name against the system's trusted roots and fails the handshake on a redirect
// instead of following it. So a code's credential goes only to the address it names, over TLS
// the system trusts. `apps/desktop/test/code-socket.test.ts` proves both against a loopback fake.

import type { WebSocketFactory, WebSocketLike } from "@clawtrate/core";

export const codeSocket: WebSocketFactory = (url) => {
  if (!/^wss:\/\//i.test(url))
    throw new Error("A setup code connects only to an encrypted address.");
  return new WebSocket(url) as unknown as WebSocketLike;
};
