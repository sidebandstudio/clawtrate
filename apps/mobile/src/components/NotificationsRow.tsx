import { OFF_FOR_A_WHILE as W, offUntil, stillOff, untilFirst, type OffFor } from "@clawtrate/core";
import { Button, DatePicker, HStack, Menu, Section, Text } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  buttonStyle,
  listRowBackground,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import type { Push } from "../push.ts";
import { useTheme } from "../theme/index.ts";
import { FormSwitch } from "./FormWords.tsx";

export function useDeviceNotifications(push: Push, supported: boolean, botUntil?: number) {
  const device = useSyncExternalStore(push.device.subscribe, push.device.get);
  const [at, setAt] = useState(Date.now);
  const active = (end: boolean | number | undefined) =>
    supported && typeof end === "number" && stillOff(end, at) ? end : null;
  const phoneEnd = active(device);
  const botEnd = active(botUntil);
  useEffect(() => {
    if (!supported) return;
    // Midnight and 4 AM change the words even when no pause ends.
    let minute: ReturnType<typeof setTimeout>;
    const update = () => {
      const now = Date.now();
      setAt(now);
      clearTimeout(minute);
      minute = setTimeout(update, 60_000 - (now % 60_000));
    };
    update();
    const next = phoneEnd ?? botEnd;
    const timer = next === null ? undefined : setTimeout(update, next - Date.now());
    const subscription = AppState.addEventListener("change", update);
    return () => {
      clearTimeout(minute);
      clearTimeout(timer);
      subscription.remove();
    };
  }, [supported, phoneEnd, botEnd]);
  return { device: phoneEnd ?? device !== false, botEnd, now: new Date(at) };
}

export function NotificationsRow({
  push,
  supported,
  botId,
  update,
  updates = [],
  waiting,
}: {
  push: Push;
  supported: boolean;
  botId?: string;
  update?: string;
  /** Update for each computer `update` names that this phone may update. */
  updates?: { id: string; label: string; spoken: string; open: () => void }[];
  waiting?: string;
}) {
  const { c } = useTheme();
  const permission = useSyncExternalStore(push.permission.subscribe, push.permission.get);
  const { quiet, off, bots } = useSyncExternalStore(push.choices.subscribe, push.choices.get);
  const { device, botEnd, now } = useDeviceNotifications(
    push,
    supported,
    bots?.find(({ id }) => id === botId)?.until,
  );
  const [picking, setPicking] = useState(false);
  if (permission !== "granted") return null;
  const bot = botId !== undefined;
  const held = bot && device !== true;
  const choice = bot ? (botEnd ?? !off.includes(botId)) : device;
  const end = typeof choice === "number" ? choice : null;
  const id = bot ? "bot-notifications" : "device-notifications";
  const change = (value: boolean | number) => {
    if (typeof value === "boolean") setPicking(false);
    if (bot) push.setBot(botId, value);
    else push.setDevice(value);
  };
  const pause = (how: OffFor) => {
    change(offUntil(how, how === "morning" ? now : new Date(), quiet));
    setPicking(typeof how === "object");
  };
  const canPause = supported && !update && !held;
  const line = held
    ? "Notifications are off on this iPhone."
    : end !== null
      ? [W.off(end, now), update, waiting].filter(Boolean).join("\n")
      : bot
        ? "On this iPhone."
        : update || "Get an alert when a bot needs you or finishes.";
  const buttons = [buttonStyle("bordered"), tint(c.text)];
  return (
    <Section modifiers={[listRowBackground(c["bg-bubble"])]}>
      <FormSwitch
        id={id}
        label={bot ? "Notifications" : "Notifications on this iPhone"}
        line={line}
        on={choice === true}
        held={held}
        onSwitch={change}
      />
      {updates.map(({ id, label, spoken, open }) => (
        <Button
          key={id}
          testID={id}
          label={label}
          modifiers={[...buttons, accessibilityLabel(spoken)]}
          onPress={open}
        />
      ))}
      {(canPause || (!held && end !== null)) && (
        <HStack>
          {canPause && (
            <Menu testID={`${id}-pause`} label={W.title} modifiers={buttons}>
              <Button testID={`${id}-hour`} label={W.hour} onPress={() => pause("hour")} />
              <Button testID={`${id}-morning`} onPress={() => pause("morning")}>
                <Text>{W.morning(now)}</Text>
                <Text>{W.morningNote(now, quiet)}</Text>
              </Button>
              <Button
                testID={`${id}-until`}
                label={W.until}
                onPress={() => pause(untilFirst(new Date()))}
              />
            </Menu>
          )}
          {end !== null && (
            <Button
              testID={`${id}-on`}
              label={W.turnOn}
              modifiers={buttons}
              onPress={() => change(true)}
            />
          )}
        </HStack>
      )}
      {canPause && picking && end !== null && (
        <DatePicker
          testID={`${id}-time`}
          title={W.until}
          displayedComponents={["hourAndMinute"]}
          selection={new Date(end)}
          onDateChange={(at) => pause({ hour: at.getHours(), minute: at.getMinutes() })}
        />
      )}
    </Section>
  );
}
