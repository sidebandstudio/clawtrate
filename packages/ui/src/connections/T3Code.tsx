// Settings › Connections, T3 Code: one switch for every bot on the engine's computer. The engine
// says whether T3 Code is there (`t3code.look`) and keeps the switch (`settings.t3Code`); the row
// shows both as the engine has them, and says why where this device may not turn it.

import { noDeviceMarkWords, type ClawtrateState, type T3CodeLook } from "@clawtrate/core";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { AgentMark } from "../cards/parts.tsx";
import { hereOf, machineName } from "../format.ts";
import { OpenSettings } from "../settings-close.ts";
import { RowState, SettingsRow, SettingsSwitchRow } from "../settings/parts.tsx";
import { useMarkOffered } from "../setup/mark-offered.ts";
import { OWN_MARK_FROM_CONNECTIONS, OWN_MARK_WORDS } from "../setup/own-mark-words.ts";
import { changeFailed, T3_WORDS } from "./words.ts";

export function GetT3Code({ onGet }: { onGet?: () => void }) {
  return (
    <a
      className="button"
      data-size="sm"
      onClick={onGet}
      href="https://t3.codes/"
      target="_blank"
      rel="noreferrer noopener"
    >
      {T3_WORDS.get}
    </a>
  );
}

export type T3CodeSetting = {
  /** Its row: T3 Code is on the engine's computer, or the switch is on. */
  row: {
    on: boolean;
    /** The switch is still on, but T3 Code could not be found. */
    missingOn?: string;
    /** The engine's reason this device may not turn it; none where it may. */
    why?: string;
    /** That computer, when the app knows more than one. */
    computer?: string;
  } | null;
  /** The computer T3 Code would be installed on: it isn't there, and the switch is off. */
  missingOn: string | null;
};

/** Whether its row is enough to list Connections: not where only the owner of the engine turns it. */
export const t3CodeListed = (
  { row }: T3CodeSetting,
  { ownersAlone }: Pick<ClawtrateState["connection"], "ownersAlone">,
): boolean => row !== null && (row.why === undefined || ownersAlone !== true);

/**
 * What the engine says of T3 Code, read once on each connection and again when this device is marked
 * as the owner's or no longer is. When missing, check again on return. A device that may only read asks
 * nothing and has no row: there is nothing it could turn.
 */
export function useT3Code({
  connection,
  t3Code,
  botHomes,
  workMachines,
}: ClawtrateState): T3CodeSetting {
  const bridge = useBridge();
  const { engine, status, gatewayId, target, hello, ownersDevice, canOperate } = connection;
  const [look, setLook] = useState<{ of: string; said: T3CodeLook } | null>(null);
  const connected = status === "connected";
  const asks = engine === true && connected && canOperate;
  const of = JSON.stringify([gatewayId, target]);
  useEffect(() => {
    if (!asks) return;
    let open = true;
    // When the person returns from getting T3 Code, look again without changing the switch.
    let missing = false;
    let pending = false;
    const read = async () => {
      if (pending) return;
      pending = true;
      try {
        const said = await bridge.invoke({
          type: "lookT3Code",
          stamp: { gatewayId, target, hello },
        });
        missing = said?.found === false;
        if (open) setLook({ of, said });
      } catch {
        // An older engine may have no answer. Keep the last one for this connection.
      } finally {
        pending = false;
      }
    };
    const back = () => {
      if (missing) void read();
    };
    void read();
    const app = globalThis.window;
    app?.addEventListener("focus", back);
    return () => {
      open = false;
      app?.removeEventListener("focus", back);
    };
  }, [bridge, asks, of, gatewayId, target, hello, ownersDevice]);
  // Kept while a connection is made again, never for another engine.
  const said = look?.of === of && (asks || !connected) ? look.said : null;
  const on = t3Code === true;
  if (!said) return { row: null, missingOn: null };
  if (!said.found && !on) return { row: null, missingOn: machineName(connection) };
  const several = (botHomes?.length ?? 0) > 1 || (workMachines?.length ?? 0) > 0;
  return {
    row: {
      on,
      ...(!said.found && { missingOn: machineName(connection) }),
      ...(said.why !== undefined && { why: said.why }),
      ...(several && { computer: machineName(connection) }),
    },
    missingOn: null,
  };
}

/**
 * T3 Code's row on the list: its switch, or on a device that may not turn it, how it stands, with
 * the way to mark this device as the owner's where it can be. And what a press was refused with, for
 * under the list.
 */
export function useT3CodeRow(
  { row }: T3CodeSetting,
  announce: (text: string) => void,
): { row: ReactNode; refused: ReactNode } {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const { gatewayId, target, hello } = connection;
  const openSettings = useContext(OpenSettings);
  const marks = useMarkOffered(row?.why !== undefined, connection) && openSettings !== null;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (!row) return { row: null, refused: null };
  const { on, why, computer } = row;
  const title = computer === undefined ? T3_WORDS.name : T3_WORDS.nameOn(computer);
  if (why !== undefined) {
    const here = hereOf(connection, bridge.info.setup?.platform);
    return {
      row: (
        <SettingsRow
          icon={<AgentMark />}
          tile
          title={title}
          line={
            marks
              ? T3_WORDS.markFirst(why, here)
              : connection.noDeviceMark
                ? `${why} ${noDeviceMarkWords(connection.computer)}`
                : why
          }
          testId="t3-code"
          beside={
            marks && (
              <button
                type="button"
                className="button"
                data-size="sm"
                aria-label={OWN_MARK_WORDS.title(here)}
                onClick={() => openSettings("gateway", false, OWN_MARK_FROM_CONNECTIONS)}
              >
                {OWN_MARK_WORDS.makeCode}
              </button>
            )
          }
        >
          <RowState tone={on ? "ok" : "off"}>{on ? T3_WORDS.on : T3_WORDS.off}</RowState>
        </SettingsRow>
      ),
      refused: null,
    };
  }
  const turn = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await bridge.invoke({ type: "setT3Code", on: !on, stamp: { gatewayId, target, hello } });
      announce(T3_WORDS.turned(!on));
      // Turned off where T3 Code is gone, the row goes: a keyboard left nowhere goes to the title.
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now === null || now === document.body)
          document.querySelector<HTMLElement>("#b-section-title")?.focus();
      });
    } catch (failure) {
      setFailed(changeFailed(failure));
    } finally {
      setBusy(false);
    }
  };
  return {
    row: (
      <SettingsSwitchRow
        icon={<AgentMark />}
        tile
        title={title}
        line={row.missingOn ? T3_WORDS.install(row.missingOn) : T3_WORDS.line}
        beside={row.missingOn && <GetT3Code />}
        testId="t3-code-switch"
        on={on}
        busy={busy}
        onToggle={() => void turn()}
      />
    ),
    refused: failed && (
      <p className="cx-line cx-answer" role="alert">
        {failed}
      </p>
    ),
  };
}
