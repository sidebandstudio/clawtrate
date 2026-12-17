// "+" in the composer and the files chosen with it (conversation.md, section 15; F-284, F-285):
// "+" opens the system's menu of Photos, Camera and Files, and what is chosen goes to the draft
// the menu was opened for, whatever has changed since. The files sit above the bar, each with
// its name and size, a small preview for a picture, and its Remove button; one over the
// gateway's limit stays, on the danger fill, with the limit it is over, and the message's own
// limit is a line under them (`presentation/attachments.ts`). Many of them scroll, a fifth of the
// window at most, so Remove and Send stay in reach. A chosen file is never dropped without a
// word: files past the message's limit, the camera off for the app, a device with no camera, or a
// picker that didn't open, says so in one line. A pick that Forget overtook keeps nothing.
// While the field is focused, images pasted into it, Paste or Command+V, are added the same way
// to the draft shown (`Pickers.pasted`), with a line for any that couldn't be read.

import type { SendLimits } from "@clawtrate/core";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Image, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import type { Picked } from "../host/pickers.ts";
import {
  ATTACH_WORDS as W,
  attachedView,
  chipsMaxHeight,
  couldNotOpen,
  notAdded,
  pastedLine,
  removeName,
  type AttachedView,
  type ChipRow,
} from "../presentation/attachments.ts";
import { useRuntime } from "../runtime.ts";
import { dismissSheet, showSheet } from "../system-sheet.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { CloseIcon, FileIcon, PlusIcon } from "./icons.tsx";
import { Txt } from "./ui.tsx";

const MENU = [W.photos, W.camera, W.files, W.cancel] as const;
const PREVIEW = 32;

/** A draft's chosen files against the gateway's limits, "+" for more, and images pasted. */
export function useAttach(
  draft: string,
  message: { taskKey: string | null; text: string; steer: boolean; replyToId: string | null },
  limits: SendLimits | null,
  /** The field is focused, so a paste of images is the draft's. */
  pasting: boolean,
) {
  const { attached, pickers, redact } = useRuntime();
  const chips = useSyncExternalStore(attached.subscribe, () => attached.get(draft));
  // The line a pick left, for the draft it was made for.
  const [said, setSaid] = useState<{ draft: string; line: string } | null>(null);
  const view = attachedView(chips, { ...message, taskKey: message.taskKey ?? "" }, limits);
  // The owner of "+"'s sheet, one of the app's (`system-sheet.ts`): leaving the chat puts it away,
  // and no other screen's sheet closes it.
  const owner = useRef({});
  useEffect(() => {
    const mine = owner.current;
    return () => dismissSheet(mine);
  }, []);
  // The file limit as it is now, for a pick that comes back to this draft.
  const latest = useRef({ draft, most: view.most });
  useLayoutEffect(() => {
    latest.current = { draft, most: view.most };
  });
  useEffect(() => {
    if (!pasting) return;
    return pickers.pasted(({ files, unread }) => {
      const { draft: to, most } = latest.current;
      const cut = attached.add(to, files, { generation: attached.generation(), most });
      const line = pastedLine(unread, cut, most);
      setSaid(line === null ? null : { draft: to, line });
    });
  }, [pasting, pickers, attached]);

  const choose = async (
    index: number,
    to: string,
    room: number,
    since: { generation: number; most: number },
  ) => {
    const pick: Record<number, () => Promise<Picked>> = {
      0: () => pickers.photos(room),
      1: () => pickers.camera(),
      2: () => pickers.files(),
    };
    if (!pick[index]) return;
    setSaid(null);
    try {
      const picked = await pick[index]();
      if (picked.status === "camera-off") setSaid({ draft: to, line: W.cameraOff });
      if (picked.status === "no-camera") setSaid({ draft: to, line: W.noCamera });
      const now = latest.current.draft === to ? { ...since, most: latest.current.most } : since;
      const cut = picked.status === "picked" ? attached.add(to, picked.files, now) : 0;
      if (cut > 0) setSaid({ draft: to, line: notAdded(cut, now.most) });
    } catch {
      setSaid({ draft: to, line: couldNotOpen(MENU[index]!) });
    }
  };

  return {
    view: {
      ...view,
      rows: view.rows.map((row) => ({ ...row, name: redact(row.name) })),
    } satisfies AttachedView,
    chips,
    count: chips.length,
    line: said?.draft === draft ? said.line : null,
    open: () => {
      // Chosen files go to the draft shown now, even if another is shown by the time they come.
      const to = draft;
      const room = view.room;
      const since = { generation: attached.generation(), most: view.most };
      showSheet(
        owner.current,
        { options: [...MENU], cancelButtonIndex: MENU.indexOf(W.cancel) },
        (index) => void choose(index, to, room, since),
      );
    },
    remove: (key: string) => attached.remove(draft, key),
  };
}

/** "+": the round button at the left of the bar, 40 points, its hit area 44. */
export function AttachButton({ onPress }: { onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      testID="attach"
      accessibilityRole="button"
      accessibilityLabel={W.attach}
      hitSlop={(TOUCH.taskRow - TOUCH.roundButton) / 2}
      onPress={() => onPress()}
      style={({ pressed }) => ({
        width: TOUCH.roundButton,
        height: TOUCH.roundButton,
        borderRadius: TOUCH.roundButton / 2,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed ? c["bg-selected"] : "transparent",
      })}
    >
      <PlusIcon color={c["text-muted"]} size={18} />
    </Pressable>
  );
}

function Chip({ row, onRemove }: { row: ChipRow; onRemove: () => void }) {
  const { c } = useTheme();
  return (
    <View
      testID={row.refused ? "attached-refused" : "attached-file"}
      style={{
        flexDirection: "row",
        alignItems: "center",
        maxWidth: "100%",
        gap: S["space-2"],
        paddingLeft: row.picture ? 4 : 10,
        borderRadius: S["radius-md"],
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: row.refused ? c["danger-soft"] : c["bg-inset"],
      }}
    >
      <View
        accessible
        accessibilityLabel={`${row.name}, ${row.line}`}
        style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"], flexShrink: 1 }}
      >
        {row.picture ? (
          <Image
            source={{ uri: row.uri }}
            resizeMode="cover"
            style={{ width: PREVIEW, height: PREVIEW, borderRadius: 8 }}
          />
        ) : (
          <FileIcon color={c["text-muted"]} />
        )}
        <View style={{ flexShrink: 1, paddingVertical: 6 }}>
          <Txt size={S["text-sm"]} weight="medium" numberOfLines={1}>
            {row.name}
          </Txt>
          <Txt size={S["text-sm"]} color={row.refused ? "danger" : "text-muted"}>
            {row.line}
          </Txt>
        </View>
      </View>
      <Pressable
        testID="attached-remove"
        accessibilityRole="button"
        accessibilityLabel={removeName(row.name)}
        onPress={() => onRemove()}
        style={{
          width: TOUCH.taskRow,
          minHeight: TOUCH.taskRow,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <CloseIcon color={c["text-muted"]} />
      </Pressable>
    </View>
  );
}

/** The chosen files above the bar, the message's own limit under them, and a pick's line. */
export function AttachedFiles({
  view,
  line,
  onRemove,
  onHeight,
  reply,
  tasks = [],
}: {
  view: AttachedView;
  line: string | null;
  onRemove: (key: string) => void;
  /** How tall they are drawn. */
  onHeight?: (height: number) => void;
  reply?: ReactNode;
  tasks?: ReactNode[];
}) {
  const { c } = useTheme();
  const { height } = useWindowDimensions();
  if (!reply && view.rows.length === 0 && tasks.length === 0 && line === null) return null;
  return (
    <View
      testID="attached"
      style={{ gap: S["space-2"] }}
      onLayout={({ nativeEvent }) => onHeight?.(nativeEvent.layout.height)}
    >
      {reply}
      {line !== null && (
        <Txt testID="attach-line" size={S["text-sm"]} color="text-muted">
          {line}
        </Txt>
      )}
      {(view.rows.length > 0 || tasks.length > 0) && (
        <ScrollView
          testID="attached-list"
          style={{ maxHeight: chipsMaxHeight(height) }}
          contentContainerStyle={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: S["space-2"],
          }}
          keyboardShouldPersistTaps="handled"
        >
          {tasks}
          {view.rows.map((row) => (
            <Chip key={row.key} row={row} onRemove={() => onRemove(row.key)} />
          ))}
        </ScrollView>
      )}
      {view.note !== null && (
        <View
          testID="attached-note"
          style={{
            backgroundColor: c["danger-soft"],
            borderRadius: S["radius-md"],
            padding: S["space-3"],
          }}
        >
          <Txt size={S["text-sm"]}>{view.note}</Txt>
        </View>
      )}
    </View>
  );
}
