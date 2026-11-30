// Settings › OpenClaw's foot (docs/design/gateway-settings.md sections 5 and 7): the changes that
// restart OpenClaw wait here together, whichever part they were made in, with the version's words
// for running work, Discard and Save and restart. A waiting setting another device changed since
// shows both values until the person keeps one. While OpenClaw restarts, and after, one line says
// what happened.

import {
  restartingSentence,
  restartSentence,
  type ConnectionState,
  type HostInfo,
  type ReadValue,
  type SettingsSave,
  type SettingValue,
  type StagedSetting,
} from "@clawtrate/core";
import { useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";

/** A setting's value as a person reads it. */
export function settingValueWords(value: SettingValue, set = true): string {
  if (!set || value === null) return "Not set";
  if (value === true) return "On";
  if (value === false) return "Off";
  if (typeof value === "string") return value === "" ? "Empty" : value;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value) && value.every((each) => typeof each !== "object" || each === null))
    return value.length === 0 ? "None" : value.map((each) => settingValueWords(each)).join(", ");
  return JSON.stringify(value);
}

/** A value the foot kept: "something else" when it is neither a switch's nor a listed choice's. */
export function readValueWords(read: ReadValue): string {
  return read.other ? "something else" : settingValueWords(read.value, read.set);
}

/** Names joined as a person says them: "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The line a write leaves, by its outcome. */
export function saveLine(save: SettingsSave, version: string | null | undefined): string {
  const names = joinNames(save.written.map((each) => each.label));
  switch (save.status) {
    case "saving":
      return `Saving ${names}…`;
    case "restarting":
      return `OpenClaw is restarting to apply ${names}. ${restartingSentence(version)}`;
    case "saved":
      return save.written
        .map((each) => `${each.label} is now ${settingValueWords(each.value)}.`)
        .join(" ");
    case "savedUnconfirmed":
      return "Saved, but Clawtrate can't confirm OpenClaw applied it yet.";
    case "changedSince":
      return save.current
        .map(
          (each) =>
            `Saved, but ${each.label} is now ${readValueWords(each)}: it was changed on another device since.`,
        )
        .join(" ");
    case "notApplied":
      return "Saved, but OpenClaw hasn't applied it yet.";
    case "unconfirmed":
      return "Clawtrate couldn't confirm whether OpenClaw applied the change.";
    case "unreachable":
      return "Clawtrate can't reach OpenClaw yet, so it can't confirm the change applied.";
    case "failed":
      return save.error ?? "That change wasn't saved.";
  }
}

/** A waiting setting another device changed since: both values, one press keeps one. */
function SinceRow({
  label,
  mine,
  since,
  disabled,
  onKeep,
}: {
  label: string;
  mine: SettingValue;
  since: ReadValue;
  disabled: boolean;
  onKeep: (keep: "mine" | "theirs") => void;
}) {
  const theirs = readValueWords(since);
  return (
    <div className="b-settings-since" data-testid="settings-since">
      <span>
        Changed on another device since you started: {label} is now {theirs}.
      </span>
      <button
        type="button"
        className="button"
        data-size="sm"
        disabled={disabled}
        onClick={() => onKeep("mine")}
      >
        Use {settingValueWords(mine)}
      </button>
      <button
        type="button"
        className="button"
        data-variant="quiet"
        data-size="sm"
        disabled={disabled}
        onClick={() => onKeep("theirs")}
      >
        Keep {theirs}
      </button>
    </div>
  );
}

/**
 * The foot of Settings › OpenClaw, under every part: what waits for Save and restart, and the
 * last write's line. Null when nothing waits and nothing was written.
 */
export function useSettingsFoot({
  connection,
  info,
  announce,
}: {
  connection: ConnectionState;
  info: HostInfo;
  announce: (text: string) => void;
}): ReactNode {
  const bridge = useBridge();
  const settings = useClawtrateState().gatewaySettings;
  const admin = connection.canAdmin && !info.readOnly;
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const line = useRef<HTMLDivElement>(null);
  const staged = settings?.staged ?? [];
  const save = settings?.save ?? null;
  if (staged.length === 0 && !save && !refused) return null;
  const version = connection.serverVersion;
  const underWay = save?.status === "saving" || save?.status === "restarting";
  const unsettled = staged.some((each) => each.since);

  /** Sends one command; whether the host took it. */
  const run = async (
    command: () => Promise<Parameters<typeof bridge.invoke>[0]>,
  ): Promise<boolean> => {
    setBusy(true);
    setRefused(null);
    try {
      await bridge.invoke(await command());
      return true;
    } catch (error) {
      setRefused(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setBusy(false);
    }
  };
  // The buttons go with the save or the discard: focus goes to the line that says what happened,
  // or to the section's heading when nothing is left to say.
  const refocus = () =>
    requestAnimationFrame(() =>
      (line.current ?? document.getElementById("b-section-title"))?.focus(),
    );
  // The screen as it was drawn, on its connection (its hello count): a press from before a
  // reconnect is refused, not sent on the new one.
  const shown = shownStamp(connection);
  const hello = connection.hello;
  const saveAll = async () => {
    await run(async () => ({
      type: "saveGatewaySettings",
      stamp: { ...(await screenStamp(bridge, shown)), hello },
    }));
    refocus();
  };
  const discard = async () => {
    // Said only when the changes were set aside: a Discard refused while a Save runs says why.
    if (await run(async () => ({ type: "discardGatewaySettings" }))) announce("Not changed");
    refocus();
  };
  // Each press names the conflict its row showed, and its connection: a late one for another
  // changes nothing.
  const settle = (edit: StagedSetting, keep: "mine" | "theirs") =>
    edit.since &&
    void run(async () => ({
      type: "settleGatewaySetting",
      path: edit.path,
      keep,
      since: edit.since!,
      value: edit.value,
      stamp: { ...(await screenStamp(bridge, shown)), hello },
    }));

  const said = refused ?? (save ? saveLine(save, version) : null);
  return (
    <div className="b-settings-foot" data-testid="settings-foot">
      {said !== null && (
        <div
          ref={line}
          tabIndex={-1}
          className="b-settings-foot-line"
          role="status"
          data-status={refused ? "failed" : (save?.status ?? "idle")}
        >
          {said}
        </div>
      )}
      {staged.map(
        (each) =>
          each.since && (
            <SinceRow
              key={each.path}
              label={each.label}
              mine={each.value}
              since={each.since}
              disabled={!admin || busy || underWay}
              onKeep={(keep) => settle(each, keep)}
            />
          ),
      )}
      {staged.map(
        (each) =>
          each.issue && (
            <p key={`${each.path}:issue`} className="b-settings-issue">
              {each.label}: {each.issue}
            </p>
          ),
      )}
      {staged.length > 0 && (
        <div className="b-settings-foot-row">
          <span>
            <b>
              {staged.length} {staged.length === 1 ? "change" : "changes"}
            </b>{" "}
            · {restartSentence(version)}
          </span>
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-size="sm"
            disabled={busy || underWay}
            onClick={() => void discard()}
          >
            Discard
          </button>
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="sm"
            disabled={!admin || busy || underWay || unsettled}
            onClick={() => void saveAll()}
          >
            Save and restart
          </button>
        </div>
      )}
    </div>
  );
}
