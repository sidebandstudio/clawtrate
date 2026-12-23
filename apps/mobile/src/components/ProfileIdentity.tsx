import {
  AdminNeededError,
  avatarFor,
  choiceFromPicture,
  CONNECTION_CHANGED,
  defaultAvatar,
  encodeAvatarChoice,
  renamedElsewhere,
  MAX_BOT_NAME_CHARS,
  PictureSaveRefused,
  pictureDigest,
  plainName,
  type Bot,
} from "@clawtrate/core";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Modal, Pressable, ScrollView, TextInput, useWindowDimensions, View } from "react-native";
import { ClockRow, ScreenFrame } from "./ScreenFrame.tsx";
import { useSheetAnimation } from "./motion.ts";
import type Svg from "react-native-svg";
import { editStamp, sameShown, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { atStart, engineMachine } from "../../../../packages/ui/src/format.ts";
import { drawBotPicture, PICTURE_FAILED } from "../presentation/new-bot.ts";
import { useRuntime, type ProfilePictureSave } from "../runtime.ts";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { Avatar } from "./Avatar.tsx";
import { capturePicture, CreaturePicker, PictureForCapture } from "./CreaturePicker.tsx";
import { Button, SHEET_TURNS, Txt } from "./ui.tsx";

type Field = "name" | "picture";
type Opened = {
  field: Field;
  bot: Bot;
  avatarBefore: string | null;
  name: string;
  shown: ShownStamp;
};

export function ProfileIdentity({
  bot,
  name,
  label,
  shown,
}: {
  bot: Bot;
  name: string;
  label: string | null;
  shown: ShownStamp | null;
}) {
  const [opened, setOpened] = useState<Opened | null>(null);
  if (opened?.field === "name" && (!shown || !sameShown(opened.shown, shown))) setOpened(null);
  const { redact } = useRuntime();
  const canPicture = shown !== null;
  const safeBot =
    bot.avatarUrl && redact(bot.avatarUrl) !== bot.avatarUrl ? { ...bot, avatarUrl: null } : bot;
  const picture = <Avatar bot={safeBot} size={S["avatar-hero"]} primary={bot.isDefault} centred />;
  const open = (field: Field) => {
    if (shown) setOpened({ field, bot: safeBot, avatarBefore: bot.avatarUrl, name, shown });
  };
  return (
    <>
      <ClockRow
        clear={shown !== null}
        style={{
          flexDirection: "row",
          alignSelf: "stretch",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        {canPicture ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Change ${name}'s picture`}
            testID="profile-change-picture"
            onPress={() => open("picture")}
            // A lopsided creature on the centre line reaches up to 6.5 points past its box.
            hitSlop={{ left: 7, right: 7 }}
            style={{
              minWidth: TOUCH.roundButton,
              minHeight: TOUCH.roundButton,
              justifyContent: "center",
            }}
          >
            {picture}
          </Pressable>
        ) : (
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {picture}
          </View>
        )}
        {shown && <Button label="Edit" testID="profile-edit" onPress={() => open("name")} />}
      </ClockRow>
      <Txt testID="profile-name" accessibilityRole="header" weight="strong" size={S["text-lg"]}>
        {name}
      </Txt>
      {label && <Txt color="text-muted">{label}</Txt>}
      {opened && <Editor opened={opened} currentShown={shown} close={() => setOpened(null)} />}
    </>
  );
}

function Editor({
  opened,
  currentShown,
  close,
}: {
  opened: Opened;
  currentShown: ShownStamp | null;
  close: () => void;
}) {
  const { bot, field, name, shown } = opened;
  const { client, send, redact, profilePictures, engine } = useRuntime();
  const { c, scheme } = useTheme();
  const sheet = useSheetAnimation();
  const stackTitle = stacked(useWindowDimensions().fontScale);
  const [original] = useState(() => avatarFor(bot));
  const initialChoice = original.kind === "creature" ? original.choice : defaultAvatar(bot.id);
  const [choice, setChoice] = useState(initialChoice);
  const [picked, setPicked] = useState(false);
  const [draft, setDraft] = useState(name === bot.name ? name : "");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pictureForBot = (save: ProfilePictureSave) =>
    save.gatewayId === shown.gatewayId && save.botId === bot.id;
  const submitted = useSyncExternalStore(profilePictures.subscribe, profilePictures.get).find(
    pictureForBot,
  );
  const seen = useRef(bot.name);
  const pending = useRef(false);
  const active = useRef(false);
  const svg = useRef<Svg>(null);
  const isName = field === "name";
  const changedPicture =
    !!submitted ||
    (picked &&
      (original.kind === "image" ||
        encodeAvatarChoice(choice) !== encodeAvatarChoice(initialChoice)));
  const displayedChoice = (submitted && choiceFromPicture(submitted.avatar)) || choice;
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  // On the engine, its machine's name, said where the gateway was.
  const machine = () => engineMachine(client.store.get().connection);
  const who = () => atStart(machine() ?? "The gateway");
  const checkedProfile = () => {
    const state = client.store.get();
    if (!currentShown) throw new Error(CONNECTION_CHANGED);
    const stamp = editStamp(state, currentShown);
    if (!state.connection.canManage) throw new Error("Editing this profile needs admin access.");
    const listed = state.bots.find((each) => each.id === bot.id);
    if (!listed) throw new Error(`This bot is no longer on ${machine() ?? "the gateway"}.`);
    return { stamp, picture: listed.avatarUrl };
  };
  const savePicture = async () => {
    const avatar =
      submitted?.avatar ?? (await drawBotPicture(choice, () => capturePicture(svg.current)));
    if (!active.current) return;
    if (!avatar) throw new Error(PICTURE_FAILED);
    await client.refreshProfileBot(bot.id, checkedProfile().stamp, "edit");
    if (!active.current) return;
    const current = checkedProfile();
    if (profilePictures.get().find(pictureForBot) !== submitted)
      throw new Error("The picture save changed. Check the current picture again.");
    if (current.picture === avatar) {
      if (submitted)
        profilePictures.update((saves) => saves.filter((entry) => entry !== submitted));
      return;
    }
    if (current.picture !== (submitted ? submitted.before : opened.avatarBefore))
      throw new Error(
        submitted
          ? machine() === undefined
            ? "The picture changed. The gateway hasn't confirmed your picture."
            : `The picture changed. ${who()} hasn't confirmed yours.`
          : "The picture changed. Open it again to edit the current picture.",
      );
    if (submitted)
      throw new Error(`${who()} still shows the previous picture. You can check again.`);
    const attempt: ProfilePictureSave = {
      gatewayId: current.stamp.gatewayId!,
      botId: bot.id,
      avatar,
      before: current.picture,
      sending: true,
    };
    profilePictures.update((saves) => [...saves, attempt]);
    try {
      const result = await send({
        type: "setBotPicture",
        botId: bot.id,
        avatar,
        expected: pictureDigest(current.picture),
        stamp: current.stamp,
        // The engine saves only while its file is still the picture checked above.
        ...(engine ? { read: pictureDigest(current.picture) } : {}),
      });
      if (!result.confirmed) throw new Error(`${who()} hasn't confirmed this picture yet.`);
      profilePictures.update((saves) => saves.filter((entry) => entry !== attempt));
    } catch (error) {
      profilePictures.update((saves) =>
        error instanceof PictureSaveRefused || error instanceof AdminNeededError
          ? saves.filter((entry) => entry !== attempt)
          : saves.map((entry) => (entry === attempt ? { ...attempt, sending: false } : entry)),
      );
      throw error;
    }
  };
  const save = async () => {
    if (pending.current || !active.current || (!isName && submitted?.sending)) return;
    pending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const { stamp } = checkedProfile();
      if (isName) {
        const next = plainName(draft);
        if (!next) throw new Error("A bot needs a name.");
        if (next !== seen.current)
          await send({ type: "renameBot", botId: bot.id, name: next, seen: seen.current, stamp });
      } else {
        if (!changedPicture) return;
        await savePicture();
      }
      if (active.current) close();
    } catch (error) {
      if (!active.current) return;
      const current = client.store.get().bots.find((each) => each.id === bot.id);
      if (
        isName &&
        current &&
        error instanceof Error &&
        error.message === renamedElsewhere(seen.current, current.name)
      ) {
        seen.current = current.name;
        setProblem(`The bot is now called ${redact(current.name)}. Tap Done to use your name.`);
      } else {
        const message =
          error instanceof Error && error.message ? error.message : "Couldn't save the change.";
        setProblem(
          redact(
            isName ? message.replace(/ Press Enter to finish\.$/, " Tap Done to finish.") : message,
          ),
        );
      }
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };
  const title = (
    <Txt testID="profile-edit-title" weight="strong" accessibilityRole="header" size={S["text-lg"]}>
      {isName ? "Edit profile" : "Bot picture"}
    </Txt>
  );
  const saveLabel = isName ? "Done" : submitted ? "Check picture" : "Save";
  const busyLabel = !isName && submitted && !submitted.sending ? "Checking…" : "Saving…";
  const saving = busy || (!isName && !!submitted?.sending);
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      animationType={sheet}
      presentationStyle="pageSheet"
      onRequestClose={() => {
        if (!pending.current) close();
      }}
    >
      <ScreenFrame style={{ flex: 1, backgroundColor: c.bg }}>
        <ClockRow style={{ padding: S["space-3"], gap: S["space-2"] }}>
          {stackTitle && title}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: S["space-2"],
            }}
          >
            <Button
              label="Cancel"
              testID="profile-edit-cancel"
              variant="quiet"
              disabled={busy}
              onPress={close}
            />
            {!stackTitle && title}
            <Button
              label={saving ? busyLabel : saveLabel}
              testID="profile-edit-save"
              variant="primary"
              busy={saving}
              disabled={!currentShown || saving || (!isName && !changedPicture)}
              onPress={() => void save()}
            />
          </View>
        </ClockRow>
        {problem && (
          <ClockRow style={{ paddingHorizontal: S["space-4"] }}>
            <Txt accessibilityRole="alert" color="danger" testID="profile-edit-error">
              {problem}
            </Txt>
          </ClockRow>
        )}
        <ScrollView
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: S["space-4"], gap: S["space-3"] }}
        >
          {isName ? (
            <ClockRow style={{ gap: S["space-3"] }}>
              <Txt weight="medium">Name</Txt>
              <TextInput
                testID="profile-name-field"
                accessibilityLabel="Name"
                autoFocus
                selectTextOnFocus
                keyboardAppearance={scheme}
                returnKeyType="done"
                onSubmitEditing={() => void save()}
                maxLength={MAX_BOT_NAME_CHARS}
                editable={!busy}
                value={draft}
                onChangeText={(next) => {
                  setDraft(next);
                  setProblem(null);
                }}
                style={{
                  minHeight: TOUCH.roundButton,
                  borderRadius: S["radius-md"],
                  paddingHorizontal: S["space-3"],
                  color: c.text,
                  backgroundColor: c["bg-inset"],
                  fontFamily: FONTS.regular,
                  fontSize: S["text-base"],
                }}
              />
            </ClockRow>
          ) : (
            <>
              <View style={{ alignItems: "center" }}>
                {original.kind === "image" && !picked && !submitted ? (
                  <Avatar bot={bot} size={104} />
                ) : (
                  <PictureForCapture choice={displayedChoice} size={104} svg={svg} />
                )}
              </View>
              <View
                pointerEvents={busy || submitted ? "none" : "auto"}
                accessibilityElementsHidden={busy || !!submitted}
                style={{ gap: S["space-3"] }}
              >
                <CreaturePicker
                  choice={displayedChoice}
                  onChoose={(next) => {
                    if (!pending.current && !submitted) {
                      setPicked(true);
                      setChoice(next);
                      setProblem(null);
                    }
                  }}
                />
              </View>
            </>
          )}
        </ScrollView>
      </ScreenFrame>
    </Modal>
  );
}
