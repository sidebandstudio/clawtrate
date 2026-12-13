// What is left of where a bot runs on a gateway (controls.md section 14) once its page went: the
// connection key and the mark Settings › Computer uses, and the provider Shell still wraps Work in.

import type { ConnectionState } from "@clawtrate/core";
import type { ReactNode } from "react";
import { EyeIcon, LockIcon } from "../icons.tsx";
import "./machines.css";

/** The connection and the access a read or a form belongs to. */
export const connectionKey = (connection: ConnectionState) =>
  [
    connection.status,
    connection.gatewayUrl ?? "",
    connection.deviceId ?? "",
    connection.connectedAt ?? "",
    connection.scopes.join(" "),
  ].join("\n");

/**
 * Held for Shell.tsx, which still wraps Work in it: the placement saves it tracked were for the
 * "Where <Bot> runs" page, which is gone.
 */
export function PlacementSavesProvider({
  children,
}: {
  connection: ConnectionState;
  children: ReactNode;
}) {
  return <>{children}</>;
}

/** A mark of section 2: an icon and its words, never colour alone. */
export function Mark({ kind }: { kind: "set" | "shown" }) {
  const [icon, words] =
    kind === "set"
      ? [<LockIcon key="i" />, "Set on the gateway"]
      : [<EyeIcon key="i" />, "Shown only"];
  return (
    <span className="m-mark">
      {icon}
      {words}
    </span>
  );
}
