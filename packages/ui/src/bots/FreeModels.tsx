// OpenCode's free models before a bot starts on one: whether that waits for an Owner's yes, and the
// button that gives it, in New bot, first setup and the Runs on sheet.

import {
  gatewayStamp,
  type CatalogModel,
  type ClawtrateState,
  type ConnectionState,
} from "@clawtrate/core";
import { useState } from "react";
import { useBridge } from "../bridge.tsx";

/** Whether a bot can't start on this model yet: a free one of OpenCode's that nobody said yes to. */
export const waitsForFreeModels = (
  { connection, freeModelChoice }: Pick<ClawtrateState, "connection" | "freeModelChoice">,
  row: CatalogModel | undefined,
): boolean =>
  connection.engine === true &&
  row?.provider === "opencode" &&
  row.note !== undefined &&
  freeModelChoice === undefined;

/** Consent belongs to this computer. It never doubles as a press on Create. */
export function EnableFreeModels({
  connection,
  owner,
  disabled,
  onEnable,
}: {
  connection: ConnectionState;
  owner: boolean;
  disabled: boolean;
  /** Called with the press, before OpenCode is read again: its pick can change with that read. */
  onEnable?: () => void;
}) {
  const bridge = useBridge();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const enable = async () => {
    if (!owner || disabled || pending) return;
    onEnable?.();
    setFailed(false);
    setPending(true);
    try {
      await bridge.invoke({ type: "useFreeModels", stamp: gatewayStamp(connection) });
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="b-free-choice" data-testid="free-model-permission">
      <p className="b-hint" role="status">
        {owner
          ? `This enables free models for any bot on ${connection.computer ?? "this computer"}. Don’t send anything private.`
          : "Only the owner can enable free models. Choose another model or ask the owner."}
      </p>
      {owner && (
        <button
          type="button"
          className="button"
          onClick={() => void enable()}
          disabled={disabled || pending}
        >
          {pending ? "Enabling…" : "Enable free models"}
        </button>
      )}
      {failed && (
        <p className="b-field-error" role="alert">
          Couldn’t enable free models. Check the connection and try again.
        </p>
      )}
    </div>
  );
}
