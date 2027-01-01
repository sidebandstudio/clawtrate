// Duplicate, Share and Import a bot on iPhone (F-048, F-049, F-265), on an engine, in the desktop's
// words (packages/ui/src/bots/copy-words.ts and file-words.ts). Duplicate asks only for the copy's
// name and opens the copy; a refused name says why under the field and keeps what was typed.
// Share first shows what the bot's Clawtrate file holds, its instruction files left out as Export
// leaves them unless chosen, and Share there hands exactly that to the system's share sheet: it
// goes only where the person sends it.
// Import reads a chosen file in core's order and shows what Add Bot would make; nothing is made
// before Add Bot, and then the engine reads the file again itself.

import {
  botFileName,
  cleanJob,
  jobProblem,
  selectedForCopy,
  copyName,
  fromBase64,
  gatewayStamp,
  MAX_BOT_FILE_BYTES,
  nameTaken,
  readBotFile,
  writeBotFile,
  type Bot,
  type BotCopyOutcome,
  type BotFile,
  type BridgeCommand,
  type BridgeResultFor,
  type ClawtrateState,
  type ConnectionState,
  type ImportModelCheck,
  type ReadStamp,
} from "@clawtrate/core";
import { HStack, Host, List, RNHostView, Section, Spacer, Toggle, VStack } from "@expo/ui/swift-ui";
import {
  background,
  listRowBackground,
  listStyle,
  scrollContentBackground,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Image, Modal, Pressable, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import {
  addNotYetLine,
  asksNotYetFact,
  botNotYet,
  notYetOn,
} from "../../../../packages/ui/src/bots/asks-not-yet.ts";
import {
  copyOffer,
  defaultCopyName,
  duplicateReason,
  NAME_LABEL,
  unconfirmedLine,
} from "../../../../packages/ui/src/bots/copy-words.ts";
import {
  ENGINE_DROP_LIMIT,
  engineNoAccountLine,
  fileRows,
  IMPORT_INTRO,
  IMPORT_TITLE,
  importUnavailable,
  LABEL_CUT,
  labelCut,
  NEVER_LINES,
  NOT_CREATED_TITLE,
  REFUSED_LEAD,
  refusedRest,
  REVIEW_NOTE,
  reviewLine,
  reviewTitle,
  settingsRow,
  sizeRefusal,
} from "../../../../packages/ui/src/bots/file-words.ts";
import { JOB_PROMPT, JOB_ROW } from "../../../../packages/ui/src/bots/setup-ask.ts";
import { levelWord } from "../../../../packages/ui/src/bots/words.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";
import type { PickedFile } from "../host/pickers.ts";
import { createViewer } from "../host/share.ts";
import { refusalWords } from "../presentation/composer.ts";
import { modelName } from "../presentation/task-model.ts";
import { confirmDiscard } from "../profile-drafts.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { AskFirstChoice } from "./AskFirstChoice.tsx";
import { BotJobInput } from "./BotJobInput.tsx";
import { Words } from "./FormWords.tsx";
import { ChevronIcon } from "./icons.tsx";
import { useSheetAnimation } from "./motion.ts";
import { ScreenFrame } from "./ScreenFrame.tsx";
import { HoldStackBack } from "./SwipeBack.tsx";
import { SheetHeader } from "./SheetHeader.tsx";
import { Button, SHEET_TURNS, Txt, useSpoken, foldState } from "./ui.tsx";

type Send = <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** Where a sheet opened: a command carries it, and the engine refuses one from another connection. */
const openedOn = (connection: ConnectionState): ReadStamp => ({
  ...gatewayStamp(connection),
  connectedAt: connection.connectedAt,
});

/**
 * What Share… offers: the bot's Clawtrate file, as Export writes it with no instruction file
 * chosen, its picture drawn again by `draw` (PictureAgain.tsx). `personalityLeftOut`: the bot's
 * Personality is longer than a job, so the file holds none of it (#5908). Throws with the words to
 * show.
 */
export async function readShare(
  send: Send,
  botId: string,
  draw: (url: string) => Promise<string | null>,
) {
  // Loaded only now: the host module starts Expo's runtime, which screens drawn alone don't have.
  const { APP_VERSION } = await import("../host/index.ts");
  const read = await send({ type: "readBotExport", botId });
  const { picture } = read;
  const soul = read.files["SOUL.md"];
  const file: BotFile = {
    writtenBy: `Clawtrate ${APP_VERSION}`,
    name: read.name,
    label: read.label,
    picture:
      picture?.kind === "inline" || picture?.kind === "large" ? await draw(picture.url) : null,
    model: read.model,
    effort: read.effort,
    job: read.job,
    instructions: {},
  };
  return {
    file,
    personalityLeftOut:
      read.job === null &&
      soul.state !== "missing" &&
      !(soul.state === "present" && soul.text.trim() === ""),
    defaultModel: read.defaultModel ?? null,
  };
}

/** The file Share hands on: what the sheet shows, its job left out when the switch is off. */
export const sharedFile = (file: BotFile, withJob: boolean): BotFile =>
  withJob ? file : { ...file, job: null };

/**
 * Share <Bot>: one sheet before the system's share sheet, with exactly what the file will hold:
 * the bot's picture, name and model, and its whole job, which a switch leaves out. A longer
 * Personality is never in it, and the sheet says so. The share sheet closed without sending comes
 * back here; sent or saved, this closes too.
 */
export function ShareSheet({
  bot,
  draw,
  onClose,
}: {
  bot: Pick<Bot, "id" | "name">;
  draw: (url: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const { send, shareFile, redact, client } = useRuntime();
  const { c, scheme } = useTheme();
  const animation = useSheetAnimation();
  const [read, setRead] = useState<Awaited<ReturnType<typeof readShare>> | null>(null);
  const [withJob, setWithJob] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The share sheet is presented over this one: once this has gone, none is.
  const [viewer] = useState(createViewer);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
      viewer.leave();
    },
    [viewer],
  );
  const failed = (failure: unknown) => {
    if (live.current) setError(`Couldn't share ${bot.name}. ${refusalWords(failure, redact)}`);
  };
  useEffect(() => {
    readShare(send, bot.id, draw).then((each) => live.current && setRead(each), failed);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const share = async () => {
    if (read === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      const bytes = writeBotFile(sharedFile(read.file, withJob));
      if ((await shareFile(botFileName(read.file.name), bytes, viewer)) !== "dismissed")
        return onClose();
    } catch (failure) {
      failed(failure);
    }
    if (live.current) setBusy(false);
  };
  const file = read?.file;
  const model =
    file?.model == null
      ? read?.defaultModel
      : modelName(client.store.get().accounts.models, file.model);
  const line = [file?.label, model, file?.effort && levelWord(file.effort)]
    .filter(Boolean)
    .join(" · ");
  const rows = [listRowBackground(c["bg-bubble"])];
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      presentationStyle="pageSheet"
      animationType={animation}
      allowSwipeDismissal
      onRequestClose={onClose}
    >
      <ScreenFrame
        testID="share-bot"
        top={false}
        accessibilityViewIsModal
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        <SheetHeader
          id="share-bot"
          bodyID="share-bot-body"
          title={redact(`Share ${bot.name}`)}
          // The name is whole in the first row: at large text sizes the title gives the body room.
          titleLines={2}
          cancel={{ testID: "share-bot-cancel", label: "Cancel", onPress: onClose }}
          action={{
            testID: "share-bot-send",
            label: "Share",
            disabled: file === undefined,
            busy,
            onPress: () => void share(),
          }}
        />
        <Host testID="share-bot-body" style={{ flex: 1 }} colorScheme={scheme}>
          <List
            modifiers={[
              listStyle("insetGrouped"),
              scrollContentBackground("hidden"),
              background(c.bg),
              tint(c.accent),
            ]}
          >
            {file && (
              <Section
                modifiers={rows}
                {...(read?.personalityLeftOut && {
                  footer: (
                    <Words color="text-muted" sub testID="share-bot-personality">
                      Personality isn't included.
                    </Words>
                  ),
                })}
              >
                <HStack spacing={12}>
                  {file.picture !== null && (
                    <RNHostView matchContents>
                      <Image
                        testID="share-bot-picture"
                        source={{ uri: file.picture }}
                        accessibilityIgnoresInvertColors
                        style={{
                          width: TOUCH.avatarRow,
                          height: TOUCH.avatarRow,
                          borderRadius: TOUCH.avatarRow / 2,
                        }}
                      />
                    </RNHostView>
                  )}
                  <VStack alignment="leading" spacing={2}>
                    <Words testID="share-bot-name">{redact(file.name)}</Words>
                    {line !== "" && (
                      <Words color="text-muted" sub testID="share-bot-model">
                        {redact(line)}
                      </Words>
                    )}
                  </VStack>
                  <Spacer />
                </HStack>
              </Section>
            )}
            {file?.job != null && (
              <Section modifiers={rows}>
                <Toggle
                  testID="share-bot-job"
                  label={JOB_ROW}
                  isOn={withJob}
                  onIsOnChange={setWithJob}
                />
                {withJob && <Words testID="share-bot-job-text">{redact(file.job)}</Words>}
              </Section>
            )}
            {error !== null && (
              <Section modifiers={rows}>
                <Words color="danger" testID="share-bot-error">
                  {error}
                </Words>
              </Section>
            )}
          </List>
        </Host>
      </ScreenFrame>
    </Modal>
  );
}

/** A pageSheet with Cancel, a title and the sheet's one filled button, and the body below. */
function Sheet({
  id,
  title,
  busy,
  done = false,
  action,
  onCancel,
  onStack = false,
  typed = false,
  children,
}: {
  id: string;
  title: string;
  /** Working: Cancel waits, and the filled button says so. */
  busy: boolean;
  /** Nothing more to do here but close: Cancel says Close. */
  done?: boolean;
  /** The filled button, disabled until there is something to do. */
  action: { label: string; disabled: boolean; onPress: () => void };
  onCancel: () => void;
  /** A sheet screen on the app's stack, not a modal of its own. */
  onStack?: boolean;
  /** It has words of the person's that closing it ends: it asks first. */
  typed?: boolean;
  children: ReactNode;
}) {
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  const holdSwipe = useContext(HoldStackBack);
  // Working, or with words in it, it can't be swiped away either.
  const holds = busy || typed;
  useLayoutEffect(() => (holds && holdSwipe ? holdSwipe() : undefined), [holds, holdSwipe]);
  const cancel = () => {
    if (busy) return;
    if (typed) confirmDiscard("Your changes to this bot haven't been added.", onCancel);
    else onCancel();
  };
  const body = (
    <ScreenFrame top={false} testID={id} style={{ flex: 1, backgroundColor: c.bg }}>
      <SheetHeader
        id={id}
        bodyID={`${id}-body`}
        title={title}
        cancel={{
          testID: `${id}-cancel`,
          label: done ? "Close" : "Cancel",
          disabled: busy,
          onPress: cancel,
        }}
        action={{ testID: `${id}-send`, busy, ...action }}
      />
      <KeyboardAwareScrollView
        enabled={id === "import"}
        bottomOffset={S["space-3"]}
        testID={`${id}-body`}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: S["space-4"],
          paddingBottom: S["space-6"],
          gap: S["space-3"],
        }}
      >
        {children}
      </KeyboardAwareScrollView>
    </ScreenFrame>
  );
  if (onStack) return body;
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      animationType={sheet}
      presentationStyle="pageSheet"
      onRequestClose={cancel}
    >
      {body}
    </Modal>
  );
}

function NameField({
  id,
  label,
  value,
  error,
  editable,
  onChange,
  onSubmit,
}: {
  id: string;
  label: string;
  value: string;
  error: string | null;
  editable: boolean;
  onChange: (value: string) => void;
  onSubmit?: () => void;
}) {
  const { c } = useTheme();
  useSpoken(error);
  return (
    <View style={{ gap: S["space-2"] }}>
      <Txt size={S["text-sm"]} color="text-faint">
        {label}
      </Txt>
      <TextInput
        testID={`${id}-name`}
        value={value}
        onChangeText={onChange}
        editable={editable}
        maxLength={256}
        accessibilityLabel={label}
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="done"
        submitBehavior="blurAndSubmit"
        {...(onSubmit && { onSubmitEditing: onSubmit })}
        style={{
          minHeight: TOUCH.large,
          paddingHorizontal: S["space-3"],
          paddingVertical: S["space-2"],
          borderRadius: S["radius-lg"],
          borderWidth: 1,
          borderColor: error ? c.danger : c["border-strong"],
          backgroundColor: c["bg-raised"],
          color: c.text,
          fontFamily: FONTS.regular,
          fontSize: TOUCH.bodyText,
        }}
      />
      {error && (
        <Txt testID={`${id}-error`} size={S["text-sm"]} color="danger" accessibilityRole="alert">
          {error}
        </Txt>
      )}
    </View>
  );
}

/** Duplicate <Bot>: the copy's name, then the copy, opened once it is made. */
export function DuplicateSheet({
  state,
  bot,
  onClose,
  onMaking,
}: {
  state: ClawtrateState;
  bot: Bot;
  /** `open`: the copy, once it is made. */
  onClose: (open: string | null) => void;
  /** The copy is being made, or what came of it is known. */
  onMaking?: (making: boolean) => void;
}) {
  const { send, redact, client } = useRuntime();
  const [stamp] = useState(() => openedOn(state.connection));
  const [name, setName] = useState(() => defaultCopyName(bot.name, state.bots));
  // Why the copy wasn't made, under the name; a refusal of the name holds Duplicate until it changes.
  const [error, setError] = useState<{ text: string; name: boolean } | null>(null);
  const [phase, setPhase] = useState<"form" | "making" | "unconfirmed">("form");
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  // The copy can be made after a fold: open it with the posture of the render it ends in.
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  const named = copyName(name);
  const machine = state.workMachines?.find((each) => each.id === bot.worksOn);
  const here = state.bots.find((each) => each.id === bot.id);
  const notYet =
    !here || here.worksOn !== bot.worksOn || here.botSequence !== bot.botSequence
      ? `${bot.name} changed. Close this sheet and open Duplicate again.`
      : (duplicateReason(here, state.connection, state.workMachines) ??
        (here.permissions === "ask" || machine?.asksNotYet?.limited
          ? botNotYet(state, here)
          : null));
  const [selection] = useState(() => selectedForCopy(bot, state.connection.gatewayId));
  const ended = (outcome: BotCopyOutcome) => {
    onMaking?.(false);
    if (!live.current) return;
    if (outcome.kind === "made") return close.current(outcome.plan.botId);
    if (outcome.kind === "unconfirmed") {
      setPhase("unconfirmed");
      return setError({
        text: unconfirmedLine(outcome.name, outcome.listed, engineMachine(state.connection)),
        name: false,
      });
    }
    setPhase("form");
    const why = "message" in outcome ? outcome.message : "";
    // A name another bot has is said as the engine says it; anything else names what failed.
    // Read the list now: another device may have taken the name since Duplicate was pressed.
    const taken = nameTaken(client.store.get().bots, "", name);
    setError({ text: taken ? why : `Couldn't duplicate ${bot.name}. ${why}`, name: taken });
  };
  const refusedName = error?.name === true;
  const duplicate = () => {
    if (named === null || phase !== "form" || refusedName || notYet !== null) return;
    setPhase("making");
    onMaking?.(true);
    send({
      type: "duplicateBot",
      botId: bot.id,
      ...(selection.source && { source: selection.source }),
      ...(bot.worksOn && { worksOn: bot.worksOn }),
      stamp,
      name: named,
      copy: [],
      job: "",
    }).then(
      ended,
      // No outcome came back: nothing says the copy wasn't made, so nothing is sent again.
      () => ended({ kind: "unconfirmed", name: named, listed: null, botId: null }),
    );
  };
  return (
    <Sheet
      id="duplicate"
      title={redact(`Duplicate ${bot.name}`)}
      busy={phase === "making"}
      done={phase === "unconfirmed"}
      action={{
        label: phase === "making" ? "Duplicating…" : "Duplicate",
        disabled: phase !== "form" || named === null || refusedName || notYet !== null,
        onPress: duplicate,
      }}
      onCancel={() => onClose(null)}
    >
      <NameField
        id="duplicate"
        label={NAME_LABEL}
        value={name}
        error={error ? redact(error.text) : notYet && redact(notYet)}
        editable={phase === "form"}
        onChange={(text) => {
          setName(text);
          setError(null);
        }}
        onSubmit={duplicate}
      />
      {machine && !notYet && (
        <Txt color="text-muted">{redact(`The copy will also work on ${machine.name}.`)}</Txt>
      )}
    </Sheet>
  );
}

/** A file read and taken: its base64 as the picker read it goes to core's store on Add Bot. */
type Chosen = { fileName: string; content: string; size: number; file: BotFile };
type ImportPhase =
  | { at: "choose"; refused: string | null; reading?: true }
  | { at: "review"; chosen: Chosen; check: ImportModelCheck | null; note: string | null }
  | { at: "adding"; chosen: Chosen; check: ImportModelCheck | null }
  | { at: "unconfirmed"; chosen: Chosen; line: string };

/** On the engine a bot's job is its `SOUL.md`: the file's, when it has one, becomes it. */
const soulOf = (file: BotFile): string | null => {
  const soul = file.instructions["SOUL.md"];
  return soul !== undefined && soul.trim() !== "" ? soul : null;
};

/** A row of the review that unfolds in place to list exactly what it holds. */
function Unfold({ id, title, lines }: { id: string; title: string; lines: readonly string[] }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const frame = { borderTopWidth: 1, borderColor: c.border, paddingTop: S["space-2"], gap: 6 };
  if (lines.length === 0)
    return (
      <View testID={id} style={frame}>
        <Txt>{title}</Txt>
      </View>
    );
  return (
    <View testID={id} style={frame}>
      <Pressable
        testID={`${id}-toggle`}
        accessibilityRole="button"
        {...foldState(open)}
        onPress={() => setOpen((was) => !was)}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: TOUCH.taskRow }}
      >
        <Txt style={{ flexShrink: 1 }}>{title}</Txt>
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={c["text-faint"]} size={13} />
        </View>
      </Pressable>
      {open &&
        lines.map((line, index) => (
          <Txt key={index} testID={`${id}-line`} size={S["text-sm"]} color="text-muted">
            {line}
          </Txt>
        ))}
    </View>
  );
}

/** Import a bot file: choose a file, review what Add Bot would make, then Add Bot. */
export function ImportSheet({
  state,
  opened,
  onClose,
  onStack = false,
}: {
  state: ClawtrateState;
  /** A file opened in Clawtrate from another app, read as one chosen here. */
  opened?: PickedFile;
  onStack?: boolean;
  /** `open`: the new bot, once it is made. */
  onClose: (open: string | null) => void;
}) {
  const { send, redact, pickers, attachments } = useRuntime();
  const [stamp] = useState(() => openedOn(state.connection));
  const [phase, setPhase] = useState<ImportPhase>({ at: "choose", refused: null });
  const [name, setName] = useState("");
  const [job, setJob] = useState("");
  // Full access, chosen by the person where the file's agent can't ask before changes yet.
  const [free, setFree] = useState(false);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const offer = copyOffer(state.connection);
  const failed =
    phase.at === "choose"
      ? phase.refused && `${REFUSED_LEAD} ${refusedRest(phase.refused)}`
      : phase.at === "review"
        ? phase.note
        : phase.at === "unconfirmed"
          ? phase.line
          : null;
  useSpoken(failed && redact(failed));

  // The file read in core's order; nothing of a refused file is used or shown but its reason.
  const choose = async (given?: PickedFile) => {
    setPhase({ at: "choose", refused: null, reading: true });
    const refuse = (reason: string) => live.current && setPhase({ at: "choose", refused: reason });
    let picked;
    try {
      picked = given ? ({ status: "picked", files: [given] } as const) : await pickers.files();
    } catch (error) {
      return refuse(message(error));
    }
    if (!live.current) return;
    const first = picked.status === "picked" ? picked.files[0] : undefined;
    if (!first) return setPhase({ at: "choose", refused: null });
    let content: string;
    try {
      if (first.bytes > MAX_BOT_FILE_BYTES) return refuse(sizeRefusal(first.bytes));
      content = await pickers.read(first.uri);
    } catch (error) {
      return refuse(message(error));
    } finally {
      // The bytes are held here from now on; the picker's copy goes.
      if (picked.status === "picked") for (const each of picked.files) pickers.remove(each.uri);
    }
    const bytes = fromBase64(content);
    if (bytes === null) return refuse("The file couldn't be read.");
    const read = readBotFile(bytes);
    if (!read.ok) return refuse(read.reason);
    const chosen = { fileName: first.name, content, size: bytes.length, file: read.file };
    setName(read.file.name);
    setJob(read.file.job ?? "");
    setFree(false);
    setPhase({ at: "review", chosen, check: null, note: null });
    const settled = (check: ImportModelCheck) =>
      live.current &&
      setPhase((was) => (was.at === "review" && was.chosen === chosen ? { ...was, check } : was));
    send({ type: "checkBotImport", model: read.file.model, effort: read.file.effort }).then(
      settled,
      // Unchecked, the engine still leaves out what it doesn't list when it makes the bot.
      () =>
        settled({
          model: read.file.model === null ? "none" : "unknown",
          effort: read.file.effort ? "unknown" : "none",
          defaultModel: null,
        }),
    );
  };

  // A file opened in Clawtrate is read once, as the sheet opens.
  useEffect(() => void (opened && choose(opened)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const ended = (chosen: Chosen, check: ImportModelCheck | null, outcome: BotCopyOutcome) => {
    if (!live.current) return;
    if (outcome.kind === "made") return onClose(outcome.plan.botId);
    if (outcome.kind === "unconfirmed")
      return setPhase({
        at: "unconfirmed",
        chosen,
        line: unconfirmedLine(outcome.name, outcome.listed, engineMachine(state.connection)),
      });
    setPhase({ at: "review", chosen, check, note: "message" in outcome ? outcome.message : "" });
  };

  // Add Bot: the file handed to core's store, which the engine's command reads again; sent once.
  const add = (chosen: Chosen, check: ImportModelCheck | null, permissions?: "full") => {
    const named = copyName(name);
    const soul = soulOf(chosen.file);
    if (named === null || (soul === null && jobProblem(job) !== null)) return;
    setPhase({ at: "adding", chosen, check });
    const lost = () =>
      ended(chosen, check, { kind: "unconfirmed", name: named, listed: null, botId: null });
    let id: string;
    try {
      id = attachments.add(
        { fileName: "bot.json", mimeType: "application/json" },
        chosen.size,
        () => chosen.content,
      ).id;
    } catch (error) {
      return ended(chosen, check, { kind: "not-sent", message: message(error) });
    }
    send({
      type: "importBot",
      attachmentId: id,
      stamp,
      name: named,
      job: soul === null ? cleanJob(job) : "",
      ...(permissions !== undefined && { permissions }),
      // As the review showed it: the choice of full access is for that agent.
      ...(permissions !== undefined && check?.runsOn && { runsOn: check.runsOn }),
    }).then((outcome) => ended(chosen, check, outcome), lost);
  };

  let title = IMPORT_TITLE;
  // Add Bot waits for a file that reads: until then it is shown, and not offered.
  let action: Parameters<typeof Sheet>[0]["action"] = {
    label: "Add Bot",
    disabled: true,
    onPress: () => {},
  };
  let body: ReactNode;
  if (phase.at === "choose") {
    body = (
      <>
        <Txt color="text-muted">{IMPORT_INTRO}</Txt>
        {failed && (
          <Txt testID="import-refused" color="danger" accessibilityRole="alert">
            {redact(failed)}
          </Txt>
        )}
        <Button
          testID="import-choose"
          label={phase.refused ? "Choose another file…" : "Choose file…"}
          busy={phase.reading === true}
          onPress={() => void choose()}
        />
        <Txt size={S["text-sm"]} color="text-faint">
          {ENGINE_DROP_LIMIT}
        </Txt>
      </>
    );
  } else if (phase.at === "unconfirmed") {
    body = (
      <Txt testID="import-unconfirmed" color="text-muted" accessibilityRole="alert">
        {redact(phase.line)}
      </Txt>
    );
  } else {
    const { chosen } = phase;
    const { file } = chosen;
    const adding = phase.at === "adding";
    const { check } = phase;
    const soul = soulOf(file);
    const settings = settingsRow(file, check, true);
    const unavailable = importUnavailable(offer, state.connection);
    // The agent it would run on, where its bots can't ask before changes yet: the person chooses.
    const notYet = notYetOn(state, check?.runsOn?.agent, null);
    title = reviewTitle(file.name);
    action = {
      label: adding ? "Adding…" : "Add Bot",
      disabled:
        adding ||
        offer !== "ready" ||
        check === null ||
        copyName(name) === null ||
        (soul === null && jobProblem(job) !== null) ||
        (notYet !== null && !free),
      onPress: () => add(chosen, check, notYet === null ? undefined : "full"),
    };
    body = (
      <>
        {file.picture && (
          <Image
            testID="import-picture"
            source={{ uri: file.picture }}
            accessibilityIgnoresInvertColors
            style={{ width: 64, height: 64, borderRadius: S["radius-lg"], alignSelf: "center" }}
          />
        )}
        <NameField
          id="import"
          label="Name"
          value={name}
          error={null}
          editable={!adding}
          onChange={setName}
        />
        <View style={{ gap: S["space-2"] }}>
          <Txt size={S["text-sm"]} color="text-faint">
            {JOB_PROMPT}
          </Txt>
          {soul === null ? (
            <BotJobInput
              id="import-job"
              label={JOB_PROMPT}
              value={job}
              editable={!adding}
              onChange={setJob}
            />
          ) : (
            <Txt testID="import-job">{soul}</Txt>
          )}
        </View>
        {notYet !== null && (
          <AskFirstChoice
            id="import"
            value={free ? "full" : "ask"}
            why={
              free
                ? asksNotYetFact(notYet)
                : addNotYetLine(notYet, redact(name.trim()) || undefined)
            }
            disabled={adding}
            onChoose={(value) => setFree(value === "full")}
          />
        )}
        {phase.at === "review" && phase.note !== null && (
          <Txt testID="import-note" color="danger" accessibilityRole="alert">
            {redact(phase.note)}
          </Txt>
        )}
        {unavailable && <Txt color="text-muted">{unavailable}</Txt>}
        <Txt testID="import-line" size={S["text-sm"]} color="text-faint">
          {reviewLine(file, chosen.fileName)}
        </Txt>
        {labelCut(file.label) && (
          <Txt size={S["text-sm"]} color="text-faint">
            {LABEL_CUT}
          </Txt>
        )}
        <Txt size={S["text-sm"]} color="text-muted">
          {REVIEW_NOTE}
        </Txt>
        {fileRows(file)
          // The file's `SOUL.md` shown as the job is not shown again among its files.
          .filter((row) => soul === null || row.name !== "SOUL.md")
          .map((row) => (
            <Unfold
              key={row.name}
              id={`import-file-${row.name}`}
              title={row.title}
              lines={row.text === null ? [] : [row.text]}
            />
          ))}
        <Unfold
          id="import-settings"
          title={settings.title}
          lines={[
            ...settings.lines.map((line) => `${line.what} · ${line.word}`),
            ...(settings.after ? [settings.after] : []),
          ]}
        />
        <Unfold
          id="import-never"
          title={NOT_CREATED_TITLE}
          lines={[...NEVER_LINES, engineNoAccountLine(file.name)]}
        />
      </>
    );
  }
  return (
    <Sheet
      id="import"
      title={redact(title)}
      busy={phase.at === "adding"}
      done={phase.at === "unconfirmed"}
      action={action}
      onCancel={() => onClose(null)}
      onStack={onStack}
      typed={
        phase.at === "review" &&
        (name !== phase.chosen.file.name || job !== (phase.chosen.file.job ?? ""))
      }
    >
      {body}
    </Sheet>
  );
}
