import {
  isDeviceName,
  type ConnectionState,
  type ListedDevice,
  type PairedDevicesRead,
} from "@clawtrate/core";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { unmarkedListWords } from "../../../packages/ui/src/others-chat-words.ts";
import { DONE, outcomeNote, type Note } from "../../../packages/ui/src/setup/paired-devices.ts";
import { PAIRED_WORDS as W } from "../../../packages/ui/src/setup/paired-device-words.ts";
import type { Runtime } from "./runtime.ts";

type Action = "rename" | "remove";

export function usePairedDevices(
  host: Runtime["pairedDevices"],
  connection: ConnectionState,
  machine: string,
  redact: Runtime["redact"],
) {
  const { status, gatewayId, target, hello, canManage, cantRunComputer, onlyReads } = connection;
  const [read, setRead] = useState<PairedDevicesRead | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  /** This iPhone as the engine last named it there, kept while the list is read again. */
  const [ownName, setOwnName] = useState<string>();
  const held = useRef({ host, page: 0, request: 0, writing: false }).current;
  const connected = status === "connected";

  // A system alert can outlive the page that opened it, even across two visits to one computer.
  useLayoutEffect(() => {
    held.host = host;
    setNote(null);
    setBusy(false);
    setOwnName(undefined);
    held.writing = false;
    return () => {
      held.page++;
    };
  }, [held, host]);

  const load = useCallback(async () => {
    if (!host) return;
    const mine = ++held.request;
    const current = () => mine === held.request;
    const answer = await host.list(current);
    if (!current()) return;
    if (answer.kind === "listed") {
      answer.devices = answer.devices.map((device) => ({
        ...device,
        name: redact(device.name),
        ...(device.person && { person: redact(device.person) }),
      }));
      setOwnName(answer.devices.find((device) => device.id === answer.self)?.name);
    }
    setRead(answer);
  }, [held, host, redact]);

  useLayoutEffect(() => {
    setRead(null);
    if (connected) void load();
    return () => {
      held.request++;
    };
  }, [held, load, connected, gatewayId, target, hello, canManage, cantRunComputer]);

  if (!host || host !== held.host || (!connected && !note && !busy)) return null;

  const visit = held.page;
  const list = held.request;
  const here = () => visit === held.page;
  const ask = (action: Action, device: ListedDevice, which: string) => {
    if (!here() || held.writing || read?.kind !== "listed") return;
    const change = async (draft = "") => {
      if (!here() || held.writing) return;
      if (list !== held.request) {
        setNote({ text: W.stale, alert: false });
        return;
      }
      const name = draft.trim();
      if (action === "rename") {
        if (name === device.name) return;
        if (!isDeviceName(name)) {
          setNote({ text: W.refused("name", device.name, action, machine), alert: true });
          return;
        }
      }
      held.writing = true;
      setBusy(true);
      setNote(null);
      const answer = await (action === "rename"
        ? host.rename(read.stamp, device.id, name, here)
        : host.remove(read.stamp, device.id, here));
      if (!here()) return;
      // A drop ends the list, but the person still needs to know the outcome of the call.
      const refresh =
        answer.kind !== "failed" || answer.reason === "gone" || answer.reason === "not-allowed";
      setNote(
        answer.kind === "unknown"
          ? { text: W.unknown(device.name, action), alert: true }
          : (outcomeNote(answer, action, device.name, machine) ?? {
              text: DONE[action](action === "rename" ? redact(name) : device.name),
              alert: false,
            }),
      );
      if (answer.kind === "done" && action === "rename" && device.id === read.self)
        setOwnName(redact(name));
      if (list === held.request && refresh) {
        setRead(null);
        void load();
      }
      held.writing = false;
      setBusy(false);
    };

    const cancel = { text: W.cancel, style: "cancel" as const };
    if (action === "rename") {
      Alert.prompt(
        W.nameField(which),
        undefined,
        [cancel, { text: W.save, isPreferred: true, onPress: change }],
        "plain-text",
        device.name,
      );
    } else {
      Alert.alert(W.removeTitle(device.name), W.removeLine(which, device.name, machine), [
        cancel,
        { text: W.remove, style: "destructive", onPress: () => change() },
      ]);
    }
  };

  const failed =
    read?.kind !== "failed"
      ? null
      : !read.notAllowed
        ? W.readFailed
        : onlyReads
          ? unmarkedListWords({
              computer: machine,
              ...(connection.noDeviceMark && { noDeviceMark: true }),
            })
          : W.notAllowed(machine);
  const retry = () => {
    if (here() && list === held.request) return load();
  };
  return { read, note, busy, ownName, ask, retry, failed };
}
