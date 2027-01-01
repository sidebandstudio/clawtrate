// "+" in the composer and the files chosen with it (conversation.md, section 15; F-284, F-285):
// "+" opens the system's menu of Photos, Camera and Files (#3417), and what is chosen goes to the
// draft the menu was chosen in, whatever has changed since. The files sit above the bar, each with
// its name and size, a small preview for a picture, and its Remove button; one over the
// gateway's limit stays, on the danger fill, with the limit it is over, and the message's own
// limit is a line under them (`presentation/attachments.ts`). Many of them scroll, a fifth of the
// window at most, so Remove and Send stay in reach. A chosen file is never dropped without a
// word: files past the message's limit, the camera off for the app, a device with no camera, or a
// pick that failed, says so in one line. A pick that Forget overtook keeps nothing. Send waits
// for a pick under way, or its files would miss the message and go with the next one.
// While the field is focused, images pasted into it, Paste or Command+V, are added the same way
// to the draft shown (`Pickers.pasted`), with a line for any that couldn't be read. Beside words
// typed for a secret, none is added, and the line says why (#5923).

import {
  botMainConversation,
  type Bot,
  type ClawtrateState,
  type SendLimits,
} from "@clawtrate/core";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { botListStamp, sameShown } from "../../../../packages/ui/src/stamp.ts";
import { draftKey } from "../drafts.ts";
import { machineInside, sharedMachineLabel } from "../machine.ts";
import { shortcutId, tappedRoute, type Route } from "../navigation.ts";
import { chatHere } from "../presentation/composer.ts";
import type { MenuActions } from "../presentation/chat-menu.ts";
import type { Picked, PickedFile } from "../host/pickers.ts";
import {
  ATTACH_WORDS as W,
  attachedView,
  chipsMaxHeight,
  fileCountLimit,
  notAdded,
  nothingAdded,
  notKeptNote,
  pastedLine,
  removeName,
  type AttachedView,
  type ChipRow,
} from "../presentation/attachments.ts";
import { SECRET_IN_BOX } from "../question-drafts.ts";
import { useRuntime, type Runtime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { Avatar } from "./Avatar.tsx";
import { ChatMenuButton } from "./ChatMenuButton.tsx";
import { CloseIcon, FileIcon } from "./icons.tsx";
import { useSheetAnimation } from "./motion.ts";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "./ScreenFrame.tsx";
import { Button, PhoneSettings, SHEET_TURNS, Txt } from "./ui.tsx";

const MENU = [
  { what: "photos", title: W.photos, symbol: "photo.on.rectangle" },
  { what: "camera", title: W.camera, symbol: "camera" },
  { what: "files", title: W.files, symbol: "folder" },
] as const;
const CAMERA = MENU[1];
const PREVIEW = 32;

/** A draft's chosen files against the gateway's limits, "+" for more, and images pasted. */
export function useAttach(
  draft: string,
  message: { taskKey: string | null; text: string; steer: boolean; replyToId: string | null },
  limits: SendLimits | null,
  /** The field is focused, so a paste of images is the draft's. */
  pasting: boolean,
) {
  const { attached, drafts, pickers, redact } = useRuntime();
  const chips = useSyncExternalStore(attached.subscribe, () => attached.get(draft));
  // The line a pick left, for the draft it was made for.
  const [said, setSaid] = useState<{ draft: string; line: string } | null>(null);
  const picking = useSyncExternalStore(attached.subscribe, () => attached.picking(draft));
  const adding = picking ? W.adding : null;
  const view = attachedView(chips, { ...message, taskKey: message.taskKey ?? "" }, limits);
  const gone = chips.filter((chip) => chip.gone === true);
  // The file limit as it is now, for a pick that comes back to this draft.
  const latest = useRef({ draft, most: view.most });
  useLayoutEffect(() => {
    latest.current = { draft, most: view.most };
  });
  useEffect(() => {
    if (!pasting) return;
    return pickers.pasted(({ files, unread }) => {
      const { draft: to, most } = latest.current;
      if (drafts.secret(to)) {
        for (const file of files) pickers.remove(file.uri);
        return setSaid({ draft: to, line: SECRET_IN_BOX });
      }
      const cut = attached.add(to, files, { generation: attached.generation(), most });
      const line = pastedLine(unread, cut, most);
      setSaid(line === null ? null : { draft: to, line });
    });
  }, [pasting, pickers, attached, drafts]);

  const choose = async (
    item: (typeof MENU)[number],
    from: string,
    room: number,
    since: { generation: number; most: number },
  ) => {
    const pick: Record<(typeof MENU)[number]["what"], () => Promise<Picked>> = {
      photos: () => pickers.photos(room),
      camera: () => pickers.camera(),
      files: () => pickers.files(),
    };
    setSaid(null);
    await attached.pick(from, async (at) => {
      try {
        const picked = await pick[item.what]();
        const to = at();
        if (picked.status === "camera-off") setSaid({ draft: to, line: W.cameraOff });
        if (picked.status === "no-camera") setSaid({ draft: to, line: W.noCamera });
        const now = latest.current.draft === to ? { ...since, most: latest.current.most } : since;
        const cut = picked.status === "picked" ? attached.add(to, picked.files, now) : 0;
        if (cut > 0) setSaid({ draft: to, line: notAdded(cut, now.most) });
      } catch {
        setSaid({ draft: at(), line: nothingAdded(item.title) });
      }
    });
  };

  // Chosen files go to the draft shown now, even if another is shown by the time they come.
  const open = (item: (typeof MENU)[number]) =>
    void choose(item, draft, view.room, { generation: attached.generation(), most: view.most });
  return {
    view: {
      ...view,
      sendReason: view.sendReason ?? adding,
      rows: view.rows.map((row) => ({ ...row, name: redact(row.name) })),
    } satisfies AttachedView,
    chips,
    /** The files that go with the message: not those gone (`notKept`). */
    count: chips.filter((chip) => !chip.gone).length,
    notKept: gone.length === 0 ? null : notKeptNote(gone.map((chip) => redact(chip.name))),
    line: adding ?? (said?.draft === draft ? said.line : null),
    /** "+"'s menu; `chosen` hears a choice before its picker opens. */
    menu: (chosen: () => void): MenuActions => ({
      menu: {
        offer: 0,
        rows: MENU.map((item) => ({
          id: `attach:${item.what}`,
          title: item.title,
          symbol: item.symbol,
        })),
      },
      choose: ({ id }) => {
        const item = MENU.find((each) => id === `attach:${each.what}`);
        if (!item) return;
        chosen();
        open(item);
      },
    }),
    remove: (key: string) => attached.remove(draft, key),
    /** The message was sent: a pick's line was about it, not the next one. */
    sent: () => setSaid(null),
    /** Camera once more, back from iPhone Settings: it opens, or the line says it is still off. */
    cameraAgain: () => open(CAMERA),
  };
}

/** "+": the system's menu button at the left of the bar, 40 points drawn, its hit area 44. */
export function AttachButton({ menu }: { menu: MenuActions }) {
  const { c } = useTheme();
  const slop = (TOUCH.taskRow - TOUCH.roundButton) / 2;
  return (
    <ChatMenuButton
      symbol="plus"
      buttonId="attach"
      buttonLabel={W.attach}
      menu={menu.menu}
      tint={c["text-muted"]}
      focus={false}
      onChoose={({ nativeEvent }) => menu.choose(nativeEvent)}
      style={{ width: TOUCH.taskRow, height: TOUCH.taskRow, margin: -slop }}
    />
  );
}

function Chip({ row, onRemove }: { row: ChipRow; onRemove: () => void }) {
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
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
          <Txt
            size={S["text-sm"]}
            weight="medium"
            numberOfLines={stacked(fontScale) ? undefined : 1}
          >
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
  onCameraAgain,
  onHeight,
  reply,
  tasks = [],
}: {
  view: AttachedView;
  line: string | null;
  onRemove: (key: string) => void;
  onCameraAgain: () => void;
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
      {line === W.cameraOff && <PhoneSettings onReturn={onCameraAgain} />}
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

function writable(state: ClawtrateState, bot: Bot) {
  if (bot.cantChat || !canOperate(state.connection)) return false;
  const task = botMainConversation(bot.id, state.tasksByBot[bot.id]);
  return chatHere(task, state.connection, false).writes;
}

type ChooseChat = (machine: Runtime, route: Extract<Route, { name: "task" }>) => void;

function FileBots({ machine, choose }: { machine: Runtime; choose: ChooseChat }) {
  const { c } = useTheme();
  const { client, drafts, engineSession, redact } = machine;
  const state = useSyncExternalStore(client.store.subscribe, client.store.get);
  const restored = useSyncExternalStore(drafts.subscribe, () => drafts.files() !== null);
  const { connection, bots, discovery } = state;
  const listed = botListStamp(connection, discovery);
  const engineId = engineSession?.engineId ?? connection.gatewayId;
  const computer = engineSession ? machineInside(machine) : connection.computer;
  // A cached list can belong to an earlier connection, with different permissions or chat keys.
  if (
    !restored ||
    !engineId ||
    listed?.gatewayId !== engineId ||
    !discovery.tasksRead ||
    !sameShown(listed, discovery.tasksRead)
  )
    return <Txt color="text-muted">Waiting for {computer ?? "your computer"}…</Txt>;
  const choices = bots.filter((bot) => writable(state, bot));
  if (!choices.length)
    return <Txt color="text-muted">No bots you can message on {computer ?? "this computer"}.</Txt>;
  const subtitle = sharedMachineLabel(machine);
  return choices.map((bot) => {
    const id = shortcutId(bot);
    const name = redact(bot.name);
    return (
      <Pressable
        key={id}
        testID="file-bot"
        accessibilityRole="button"
        accessibilityLabel={`Open chat with ${name}${subtitle ? ` · ${subtitle}` : ""}`}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-3"],
          padding: S["space-3"],
          borderRadius: S["radius-md"],
          backgroundColor: pressed ? c["bg-selected"] : c["bg-bubble"],
        })}
        onPress={() => {
          const now = client.store.get();
          if (machine.machines && !machine.machines.get().includes(machine)) return;
          const current = now.bots.find((each) => each.id === bot.id);
          if (!current || !writable(now, current) || !botListStamp(now.connection, now.discovery))
            return;
          const route = tappedRoute({ engineId, botId: id, write: true }, now);
          if (route?.name === "task") choose(machine, route);
        }}
      >
        <Avatar bot={bot} size={TOUCH.avatarRow} primary={bot.isDefault} animate={false} />
        <View style={{ flex: 1 }}>
          <Txt weight="strong" size={TOUCH.bodyText}>
            {name}
          </Txt>
          {subtitle && <Txt color="text-muted">{subtitle}</Txt>}
        </View>
      </Pressable>
    );
  });
}

export function FileBotSheet({
  file,
  machines,
  onClose,
  onOpen,
}: {
  file: PickedFile;
  machines: readonly Runtime[];
  onClose: () => void;
  onOpen: ChooseChat;
}) {
  const { pickers, redact } = useRuntime();
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  // A new sheet, an alert or a change of computer must wait until UIKit releases this one.
  const after = useRef<(() => void) | null>(null);
  const [visible, setVisible] = useState(true);
  const cancel = () => {
    if (after.current) return;
    after.current = onClose;
    pickers.remove(file.uri);
    setVisible(false);
  };
  const choose: ChooseChat = (machine, route) => {
    if (after.current) return;
    const { attached, drafts, client } = machine;
    const { connection } = client.store.get();
    const key = draftKey(connection, route.key);
    if (drafts.secret(key)) return Alert.alert(SECRET_IN_BOX);
    const most = fileCountLimit(connection.sendLimits);
    const cut = attached.add(key, [file], { generation: attached.generation(), most });
    after.current = () => {
      if (cut) Alert.alert(notAdded(cut, most));
      onClose();
      if (!machine.machines || machine.machines.get().includes(machine)) onOpen(machine, route);
    };
    setVisible(false);
  };
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible={visible}
      onDismiss={() => after.current?.()}
      animationType={sheet}
      presentationStyle="pageSheet"
      onRequestClose={cancel}
    >
      <ScreenFrame top={false} accessibilityViewIsModal style={{ flex: 1, backgroundColor: c.bg }}>
        <ScreenScrollHeader bodyID="file-bots">
          <ClockRow
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              justifyContent: "space-between",
              padding: S["space-4"],
            }}
          >
            <Txt
              accessibilityRole="header"
              weight="strong"
              size={TOUCH.bodyText}
              style={{ flexShrink: 1 }}
            >
              Which bot is this for?
            </Txt>
            <Button label="Cancel" testID="file-cancel" variant="quiet" onPress={cancel} />
          </ClockRow>
        </ScreenScrollHeader>
        <ScrollView
          testID="file-bots"
          onAccessibilityEscape={cancel}
          contentContainerStyle={{
            paddingHorizontal: S["space-4"],
            paddingBottom: S["space-6"],
            gap: S["space-3"],
          }}
        >
          <Txt color="text-muted">{redact(file.name)}</Txt>
          {machines.map((machine) => (
            <FileBots key={machine.generation} machine={machine} choose={choose} />
          ))}
        </ScrollView>
      </ScreenFrame>
    </Modal>
  );
}
