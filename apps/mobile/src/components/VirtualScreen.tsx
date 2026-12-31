import { randomId, type HelloStamp, type MacInput } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  Image,
  Modal,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { atStart } from "../../../../packages/ui/src/format.ts";
import { useMachine } from "../machine.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { ChevronIcon } from "./icons.tsx";
import { KeyboardPadding } from "./KeyboardPadding.tsx";
import { MacPicture, MacTyping, type LoadedPicture, type Picture } from "./MacControls.tsx";
import { useInFront } from "./motion.ts";
import { NameValueRow } from "./NameValueRow.tsx";
import { ClockRow, ScreenFrame } from "./ScreenFrame.tsx";
import { Button, SHEET_TURNS, Txt } from "./ui.tsx";

type ScreenProps = {
  taskKey: string;
  stamp: HelloStamp;
  mode: "watch" | "paired" | "unavailable";
  needs: "recording" | "accessibility" | undefined;
  /** The open card that asks for it: its yes opens that page of System Settings on the Mac. */
  settingsCard: string | undefined;
};

// The engine releases an unrefreshed view after four seconds (computer-view.ts).
const leaseMs = 4000;

const recordingOff = (name: string) =>
  `Turn on Screen Recording for Clawtrate on ${name} in System Settings under Privacy & Security.`;
const accessibilityOff = (name: string) =>
  `Turn on Accessibility for Clawtrate on ${name} in System Settings under Privacy & Security.`;

function screenStatus(
  view: Picture | null | undefined,
  paired: boolean,
  needs: ScreenProps["needs"],
  name: string,
) {
  if (view === undefined) return "Connecting…";
  if (view?.status === "locked") return `${atStart(name)} is locked. Unlock it there to continue.`;
  if (view?.status === "display") return "No display. Wake or connect the display there.";
  if (view?.status === "recording" || needs === "recording") return recordingOff(name);
  if (view?.status !== "frame")
    return `Screen unavailable. Check the connection and open Clawtrate on ${name}.`;
  if (!paired) return "View only";
  if (view.taken)
    return view.control
      ? "Another device took control. Bot input is paused."
      : "Another device took control.";
  if (view.occupied) return "Someone else has control. Bot input is paused.";
  if (view.mine) return "You have control. Bot input is paused.";
  if (needs === "accessibility") return accessibilityOff(name);
  return "Watching";
}

function LivePicture({
  taskKey,
  stamp,
  mode,
  needs,
  settingsCard,
  name,
}: ScreenProps & { name: string }) {
  const { send, redact } = useRuntime();
  const [view, setView] = useState<Picture | null>();
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const loadedRef = useRef<LoadedPicture | null>(null);
  const [notice, setNotice] = useState("");
  const actions = useRef<{
    control(take: boolean): void;
    input(frame: Picture, input: MacInput): Promise<boolean>;
  } | null>(null);
  const { gatewayId, target, hello } = stamp;
  const paired = mode === "paired";
  const uncertain = `Couldn’t confirm the input. Check ${name} before trying again.`;
  useEffect(() => {
    const stamp = { gatewayId, target, hello };
    let remote = { key: taskKey, view: randomId() };
    let timer: ReturnType<typeof setTimeout>;
    let revision = 0;
    let latest = 0;
    let claimed = false;
    let leaseUntil = 0;
    let changing = false;
    let sending = false;
    let gone = false;
    const leave = () => {
      if (!claimed) return;
      claimed = false;
      void send({ type: "controlMac", remote, take: false, stamp }).catch(() => {});
      // If hand-back couldn't be confirmed, no future read may renew that lease.
      remote = { key: taskKey, view: randomId() };
    };
    function lost() {
      loadedRef.current = null;
      leave();
      if (sending) {
        sending = false;
        revision++;
        setNotice(uncertain);
      }
    }
    async function read() {
      clearTimeout(timer);
      const before = ++latest;
      const requested = Date.now();
      if (claimed) {
        timer = setTimeout(() => {
          latest++;
          lost();
          setView(null);
          timer = setTimeout(read, 1000);
        }, leaseUntil - requested);
      }
      const frame = await send({
        type: "viewMac",
        key: taskKey,
        full: true,
        ...(paired && { view: remote.view }),
        stamp,
      }).catch(() => null);
      if (gone || before !== latest) return;
      clearTimeout(timer);
      // Only a picture that takes input renewed the lease, at the earliest as it was asked for.
      if (frame?.frameId) leaseUntil = requested + leaseMs;
      if (!frame || !frame.control || frame.occupied || frame.taken) {
        // A positive report that this view lost control needs no release.
        if (frame) claimed = false;
        lost();
      }
      setView(
        frame && { ...frame, until: requested + (frame.validForMs ?? 0), revision, mine: claimed },
      );
      timer = setTimeout(read, frame?.status === "frame" ? 250 : 1000);
    }
    actions.current = {
      async control(take) {
        if (changing || claimed === take || AppState.currentState !== "active") return;
        // Neither a pending picture nor a late input result can speak for a new handoff.
        revision++;
        latest++;
        clearTimeout(timer);
        loadedRef.current = null;
        changing = true;
        setBusy(true);
        setNotice(sending ? uncertain : "");
        sending = false;
        claimed = true;
        const asked = Date.now();
        try {
          const held = await send({ type: "controlMac", take, remote, stamp });
          if (gone) return;
          claimed = held;
          leaseUntil = asked + leaseMs;
          // An answer this late no longer says who has control.
          if (Date.now() >= leaseUntil) leave();
          if (claimed !== take) setNotice(`Couldn’t change control. Check ${name} and try again.`);
        } catch {
          if (gone) return;
          if (take) leave();
          else {
            claimed = false;
            remote = { key: taskKey, view: randomId() };
          }
          setNotice(
            take
              ? `Couldn’t take control. Check Accessibility for Clawtrate in System Settings under Privacy & Security on ${name}.`
              : "Couldn’t confirm the handoff. Control expires when the view stops refreshing.",
          );
        }
        if (gone) return;
        changing = false;
        setBusy(false);
        const mine = claimed;
        setView((old) =>
          old?.status === "frame"
            ? {
                status: "frame",
                jpeg: old.jpeg,
                working: old.working,
                control: mine,
                mine,
                revision,
                until: 0,
              }
            : old,
        );
        void read();
      },
      async input(frame, input) {
        if (!claimed || changing || AppState.currentState !== "active") return false;
        if (
          sending ||
          !frame.frameId ||
          (input.action === "type" &&
            (frame.status !== "frame" ||
              loadedRef.current?.uri !== `data:image/jpeg;base64,${frame.jpeg}`)) ||
          frame.revision !== revision ||
          Date.now() >= frame.until
        ) {
          setNotice("Input wasn’t sent. Wait for a new picture and try again.");
          return false;
        }
        sending = true;
        const before = ++revision;
        setNotice("");
        const result = await send({
          type: "inputMac",
          remote,
          frameId: frame.frameId,
          input,
          stamp,
        }).catch(() => false);
        if (gone || before !== revision) return false;
        sending = false;
        revision++;
        if (result !== true)
          setNotice(
            result === "own-window"
              ? "Clawtrate can’t be used through the screen. Use it on this device."
              : uncertain,
          );
        void read();
        return result === true;
      },
    };
    void read();
    return () => {
      gone = true;
      actions.current = null;
      clearTimeout(timer);
      leave();
    };
  }, [send, taskKey, gatewayId, target, hello, paired, name, uncertain]);

  const mine = view?.mine === true;
  const status = busy ? "Changing control…" : screenStatus(view, paired, needs, name);
  useEffect(() => {
    AccessibilityInfo.announceForAccessibilityWithOptions(
      [status, notice].filter(Boolean).join(" "),
      { queue: false },
    );
  }, [status, notice]);

  // Nothing to press after: the picture is read again each second, and the card stays until it is on.
  const openSettings = (approvalId: string) => {
    setOpening(true);
    setNotice("");
    void send({
      type: "resolveApproval",
      key: taskKey,
      approvalId,
      decision: "allow-once",
      expiresInDays: null,
      shownDigest: null,
    })
      .catch((error: unknown) => setNotice(refusalWords(error, redact)))
      .finally(() => setOpening(false));
  };
  const input = (frame: Picture, action: MacInput) => actions.current?.input(frame, action);
  const uri = view?.status === "frame" ? `data:image/jpeg;base64,${view.jpeg}` : null;
  return (
    <KeyboardPadding style={{ flex: 1 }}>
      {uri && view ? (
        mine ? (
          <MacPicture name={name} uri={uri} frame={view} input={input} loadedRef={loadedRef} />
        ) : (
          <ScrollView contentContainerStyle={{ flex: 1 }} maximumZoomScale={4} centerContent>
            <Image
              testID="virtual-screen-picture"
              source={{ uri }}
              accessible
              accessibilityLabel={`Desktop of ${name}`}
              resizeMode="contain"
              style={{ flex: 1 }}
            />
          </ScrollView>
        )
      ) : null}
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={uri ? { flexGrow: 0, maxHeight: "65%" } : { flex: 1 }}
        contentContainerStyle={{
          flexGrow: 1,
          alignItems: "center",
          justifyContent: "center",
          padding: S["space-3"],
          gap: S["space-2"],
        }}
      >
        {status !== "Watching" && <Txt style={{ textAlign: "center" }}>{status}</Txt>}
        {settingsCard !== undefined &&
          (status === recordingOff(name) || status === accessibilityOff(name)) && (
            <Button
              testID="virtual-screen-settings"
              label={`Open Settings on ${name}`}
              style={{ minHeight: TOUCH.taskRow, maxWidth: "100%", alignSelf: "center" }}
              disabled={opening}
              busy={opening}
              onPress={() => openSettings(settingsCard)}
            />
          )}
        {!!notice && (
          <Txt color="text-muted" style={{ textAlign: "center" }}>
            {notice}
          </Txt>
        )}
        {paired && uri && (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              justifyContent: "center",
              gap: S["space-2"],
            }}
          >
            <Button
              label="Watching"
              style={{ maxWidth: "100%" }}
              checked={!mine}
              disabled={busy}
              hint="Give control back to the bot"
              onPress={() => actions.current?.control(false)}
            />
            <Button
              label="Take control"
              style={{ maxWidth: "100%" }}
              checked={mine}
              disabled={busy}
              hint={`Pause bot input on ${name}`}
              onPress={() => actions.current?.control(true)}
            />
          </View>
        )}
        {mine && view && <MacTyping name={name} frame={view} input={input} />}
      </ScrollView>
    </KeyboardPadding>
  );
}

export function VirtualScreen(props: ScreenProps) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const name = redact(useMachine() ?? "your computer");
  const [open, setOpen] = useState(false);
  const front = useInFront(open);
  const close = () => setOpen(false);
  if (props.mode === "unavailable")
    return (
      <Txt color="text-muted">
        Screen viewing is unavailable. Check your access and the Clawtrate version on {name}.
      </Txt>
    );
  return (
    <>
      <Pressable
        testID="virtual-screen-open"
        accessibilityRole="button"
        accessibilityLabel={`Watch screen, ${name}${props.mode === "watch" ? ", view only" : ""}`}
        onPress={() => setOpen(true)}
        style={{ minHeight: TOUCH.taskRow, justifyContent: "center" }}
      >
        <NameValueRow
          label="Watch screen"
          labelProps={{ weight: "medium" }}
          value={name}
          valueAccessory={<ChevronIcon color={c["text-muted"]} size={14} />}
        />
      </Pressable>
      {front && (
        <Modal supportedOrientations={SHEET_TURNS} animationType="fade" onRequestClose={close}>
          <ScreenFrame
            accessibilityViewIsModal
            onAccessibilityEscape={close}
            style={{ flex: 1, backgroundColor: c.bg }}
          >
            <ClockRow
              style={{
                flexDirection: "row",
                alignItems: "center",
                padding: S["space-3"],
                gap: S["space-3"],
              }}
            >
              <Txt style={{ flex: 1 }} weight="medium" numberOfLines={1}>
                {name}
              </Txt>
              <Button
                style={{ maxWidth: "60%" }}
                label="Close"
                testID="virtual-screen-close"
                onPress={close}
              />
            </ClockRow>
            <LivePicture {...props} name={name} />
          </ScreenFrame>
        </Modal>
      )}
    </>
  );
}
