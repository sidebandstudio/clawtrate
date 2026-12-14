// Duplicate, Share and Import a bot on iPhone (F-048, F-049, F-265), on an engine, in the desktop's
// words (packages/ui/src/bots/copy-words.ts and file-words.ts). Duplicate asks only for the copy's
// name and opens the copy; a refused name says why under the field and keeps what was typed.
// Share writes the bot's Clawtrate file, its instruction files left out as Export leaves them
// unless chosen, and hands it to the system's share sheet: it goes only where the person sends it.
// Import reads a chosen file in core's order and shows what Add Bot would make; nothing is made
// before Add Bot, and then the engine reads the file again itself.

import {
  botFileName,
  cleanJob,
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
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Image, Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import {
  copyOffer,
  defaultCopyName,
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
import { JOB_PROMPT, jobGiven } from "../../../../packages/ui/src/bots/setup-ask.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";
import type { ShareFile, Viewer } from "../host/share.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { BotJobInput } from "./BotJobInput.tsx";
import { ChevronIcon } from "./icons.tsx";
import { useSheetAnimation } from "./motion.ts";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "./ScreenFrame.tsx";
import { Button, SHEET_TURNS, Txt } from "./ui.tsx";

type Send = <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** Where a sheet opened: a command carries it, and the engine refuses one from another connection. */
const openedOn = (connection: ConnectionState): ReadStamp => ({
  ...gatewayStamp(connection),
  connectedAt: connection.connectedAt,
});

/**
 * Share…: the bot's Clawtrate file, as Export writes it with no instruction file chosen, offered
 * in the share sheet. Throws with the words to show.
 */
export async function shareBot(send: Send, share: ShareFile, botId: string, viewer: Viewer) {
  // Loaded only now: the host module starts Expo's runtime, which screens drawn alone don't have.
  const { APP_VERSION } = await import("../host/index.ts");
  const read = await send({ type: "readBotExport", botId });
  const bytes = writeBotFile({
    writtenBy: `Clawtrate ${APP_VERSION}`,
    name: read.name,
    label: read.label,
    picture: read.picture?.kind === "inline" ? read.picture.url : null,
    model: read.model,
    effort: read.effort,
    job: read.job,
    instructions: {},
  });
  return share(botFileName(read.name), bytes, viewer);
}

/**
 * A pageSheet with Cancel, a title and the sheet's one filled button, as Edit order is: the title
 * between the two, or under them beside the folded Duo's clock, and the body below the clock.
 */
function Sheet({
  id,
  title,
  busy,
  done = false,
  action,
  onCancel,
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
  children: ReactNode;
}) {
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  const cancel = () => {
    if (!busy) onCancel();
  };
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      animationType={sheet}
      presentationStyle="pageSheet"
      onRequestClose={cancel}
    >
      <ScreenFrame top={false} testID={id} style={{ flex: 1, backgroundColor: c.bg }}>
        {(sideIndicators) => {
          // Never cut short: between the buttons it wraps; beside the folded Duo's clock there is
          // no room between them, so it takes its own row below, as a profile page's title does.
          const heading = (
            <Txt
              size={TOUCH.bodyText}
              weight="strong"
              accessibilityRole="header"
              style={sideIndicators ? undefined : { flex: 1, textAlign: "center" }}
            >
              {title}
            </Txt>
          );
          return (
            <>
              <ScreenScrollHeader bodyID={`${id}-body`}>
                <ClockRow
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: S["space-2"],
                    paddingHorizontal: S["space-3"],
                    paddingVertical: S["space-2"],
                  }}
                >
                  <Button
                    testID={`${id}-cancel`}
                    label={done ? "Close" : "Cancel"}
                    variant="quiet"
                    disabled={busy}
                    style={{ minHeight: TOUCH.taskRow }}
                    onPress={cancel}
                  />
                  {!sideIndicators && heading}
                  <Button
                    testID={`${id}-send`}
                    label={action.label}
                    variant="primary"
                    busy={busy}
                    disabled={action.disabled}
                    style={{ minHeight: TOUCH.taskRow }}
                    onPress={action.onPress}
                  />
                </ClockRow>
                {sideIndicators && (
                  <ClockRow
                    style={{ paddingHorizontal: S["space-4"], paddingBottom: S["space-3"] }}
                  >
                    {heading}
                  </ClockRow>
                )}
              </ScreenScrollHeader>
              <ScrollView
                testID={`${id}-body`}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{
                  paddingHorizontal: S["space-4"],
                  paddingBottom: S["space-6"],
                  gap: S["space-3"],
                }}
              >
                {children}
              </ScrollView>
            </>
          );
        }}
      </ScreenFrame>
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
  const { c, scheme } = useTheme();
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
        keyboardAppearance={scheme}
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
}: {
  state: ClawtrateState;
  bot: Pick<Bot, "id" | "name">;
  /** `open`: the copy, once it is made. */
  onClose: (open: string | null) => void;
}) {
  const { send, redact, client } = useRuntime();
  const [stamp] = useState(() => openedOn(state.connection));
  const [name, setName] = useState(() => defaultCopyName(bot.name));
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
  const named = copyName(name);
  const ended = (outcome: BotCopyOutcome) => {
    if (!live.current) return;
    if (outcome.kind === "made") return onClose(outcome.plan.botId);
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
    if (named === null || phase !== "form" || refusedName) return;
    setPhase("making");
    send({ type: "duplicateBot", botId: bot.id, stamp, name: named, copy: [], job: "" }).then(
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
        disabled: phase !== "form" || named === null || refusedName,
        onPress: duplicate,
      }}
      onCancel={() => onClose(null)}
    >
      <NameField
        id="duplicate"
        label={NAME_LABEL}
        value={name}
        error={error && redact(error.text)}
        editable={phase === "form"}
        onChange={(text) => {
          setName(text);
          setError(null);
        }}
        onSubmit={duplicate}
      />
    </Sheet>
  );
}

/** A file read and taken: its base64 as the picker read it goes to core's store on Add Bot. */
type Chosen = { fileName: string; content: string; size: number; file: BotFile };
type ImportPhase =
  | { at: "choose"; refused: string | null; reading?: true }
  | { at: "review"; chosen: Chosen; check: ImportModelCheck | null; note: string | null }
  | { at: "adding"; chosen: Chosen }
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
        accessibilityState={{ expanded: open }}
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
  onClose,
}: {
  state: ClawtrateState;
  /** `open`: the new bot, once it is made. */
  onClose: (open: string | null) => void;
}) {
  const { send, redact, pickers, attachments } = useRuntime();
  const [stamp] = useState(() => openedOn(state.connection));
  const [phase, setPhase] = useState<ImportPhase>({ at: "choose", refused: null });
  const [name, setName] = useState("");
  const [job, setJob] = useState("");
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const offer = copyOffer(state.connection, { readOnly: false });

  // The file read in core's order; nothing of a refused file is used or shown but its reason.
  const choose = async () => {
    setPhase({ at: "choose", refused: null, reading: true });
    const refuse = (reason: string) => live.current && setPhase({ at: "choose", refused: reason });
    let picked;
    try {
      picked = await pickers.files();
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
  const add = (chosen: Chosen, check: ImportModelCheck | null) => {
    const named = copyName(name);
    const soul = soulOf(chosen.file);
    if (named === null || (soul === null && !jobGiven(job))) return;
    setPhase({ at: "adding", chosen });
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
        {phase.refused && (
          <Txt testID="import-refused" color="danger" accessibilityRole="alert">
            {redact(`${REFUSED_LEAD} ${refusedRest(phase.refused)}`)}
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
    const check = phase.at === "review" ? phase.check : null;
    const soul = soulOf(file);
    const settings = settingsRow(file, check, true);
    const unavailable = importUnavailable(offer, state.connection);
    title = reviewTitle(file.name);
    action = {
      label: adding ? "Adding…" : "Add Bot",
      disabled:
        adding ||
        offer !== "ready" ||
        check === null ||
        copyName(name) === null ||
        (soul === null && !jobGiven(job)),
      onPress: () => add(chosen, check),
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
    >
      {body}
    </Sheet>
  );
}
