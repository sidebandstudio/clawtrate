import type { HelloStamp, MacView } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { Image, Modal, Pressable, ScrollView, View } from "react-native";
import { useMachine } from "../machine.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { ChevronIcon } from "./icons.tsx";
import { useInFront } from "./motion.ts";
import { NameValueRow } from "./NameValueRow.tsx";
import { ClockRow, ScreenFrame } from "./ScreenFrame.tsx";
import { Button, SHEET_TURNS, Txt } from "./ui.tsx";

type ScreenProps = { taskKey: string; stamp: HelloStamp };

function LivePicture({ taskKey, stamp, name }: ScreenProps & { name: string }) {
  const { send } = useRuntime();
  const [view, setView] = useState<MacView | null>();
  const { gatewayId, target, hello } = stamp;
  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      const frame = await send({
        type: "viewMac",
        key: taskKey,
        full: true,
        stamp: { gatewayId, target, hello },
      }).catch(() => null);
      if (gone) return;
      setView(frame);
      timer = setTimeout(read, frame?.status === "frame" ? 250 : 1000);
    }
    void read();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [send, taskKey, gatewayId, target, hello]);

  if (view?.status !== "frame")
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Txt color="text-muted">
          {view === undefined
            ? "Connecting…"
            : view?.status === "display"
              ? "No display"
              : "Screen unavailable"}
        </Txt>
      </View>
    );
  return (
    <ScrollView contentContainerStyle={{ flex: 1 }} maximumZoomScale={4} centerContent>
      <Image
        testID="virtual-screen-picture"
        source={{ uri: `data:image/jpeg;base64,${view.jpeg}` }}
        accessible
        accessibilityLabel={`Desktop of ${name}`}
        resizeMode="contain"
        style={{ flex: 1 }}
      />
    </ScrollView>
  );
}

export function VirtualScreen(props: ScreenProps) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const name = redact(useMachine() ?? "your computer");
  const [open, setOpen] = useState(false);
  const front = useInFront(open);
  const close = () => setOpen(false);
  return (
    <>
      <Pressable
        testID="virtual-screen-open"
        accessibilityRole="button"
        accessibilityLabel={`Watch screen, ${name}, view only`}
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
              <View style={{ flex: 1 }}>
                <Txt weight="medium" numberOfLines={1}>
                  {name}
                </Txt>
                <Txt color="text-muted" size={S["text-sm"]}>
                  View only
                </Txt>
              </View>
              <Button label="Close" testID="virtual-screen-close" onPress={close} />
            </ClockRow>
            <LivePicture {...props} name={name} />
          </ScreenFrame>
        </Modal>
      )}
    </>
  );
}
