import { createServer } from "node:https";
import { createT3CodeHttp } from "../../../tools/dev-gateway/src/t3-code-http.ts";
import type { protectedCertificate } from "./harness.ts";

/** Serve the same stand-in as the dev gateway, over HTTPS on the Mac's network address. */
export async function serveT3Approval(tls: ReturnType<typeof protectedCertificate>) {
  const t3 = createT3CodeHttp();
  let approvalPages = 0;
  const server = createServer(tls.server, (request, response) => {
    if (request.socket.remoteAddress !== tls.address) {
      response.writeHead(403).end();
      return;
    }
    const path = request.url?.split("?", 1)[0];
    if (request.method === "GET" && path === "/stand-in/approval-pages") {
      response.writeHead(200, { "content-type": "application/json" }).end(String(approvalPages));
      return;
    }
    if (request.method === "GET" && path === "/connect-agent") {
      response.once("finish", () => {
        if (response.statusCode === 200) approvalPages += 1;
      });
    }
    t3.handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(400);
      response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, tls.address, resolve);
  });
  const listening = server.address();
  if (!listening || typeof listening === "string") throw new Error("No T3 Code fixture port");
  const origin = `https://${tls.address}:${listening.port}`;
  t3.setOrigin(origin);
  return {
    url: `${origin}/mcp`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
