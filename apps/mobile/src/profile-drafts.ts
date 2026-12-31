import type { Bot, GatewayStamp } from "@clawtrate/core";
import { Alert } from "react-native";
import type { PhoneClient } from "./engine.ts";

// A new bot can have a deleted bot's ID.
export const profileDraftKey = (stamp: GatewayStamp, bot: Bot) =>
  JSON.stringify([stamp.gatewayId, stamp.target, bot.id, bot.createdAt]);

// A notification can replace the whole stack mid-edit. Each computer keeps its client.
export function profileDrafts<T>() {
  const clients = new WeakMap<PhoneClient, Map<string, T>>();
  return (client: PhoneClient) => {
    let kept = clients.get(client);
    if (!kept) clients.set(client, (kept = new Map()));
    return kept;
  };
}

export function confirmDiscard(message: string, discard: () => void) {
  Alert.alert("Discard changes?", message, [
    { text: "Keep editing", style: "cancel" },
    { text: "Discard", style: "destructive", onPress: discard },
  ]);
}
