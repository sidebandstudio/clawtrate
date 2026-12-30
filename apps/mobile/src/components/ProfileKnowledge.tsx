import {
  CONNECTION_CHANGED,
  MAX_REFERENCE_BYTES,
  createStore,
  fromBase64,
  parseBridgeCommand,
  utf8Strict,
  type Bot,
  type BotReferences,
  type Store,
} from "@clawtrate/core";
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import { Alert, AppState, Modal, ScrollView, TextInput, View } from "react-native";
import {
  blank,
  firstLine,
  giveProblem,
  giveReference,
  knowledgeItems,
  listedStill,
  NAME_MAX,
  notRemovedWords,
  notText,
  PASTED_NAME,
  plainName,
  removeReference,
  rowOf,
  sameFile,
  stepsNameOf,
  STEPS_WHEN_MAX,
  typed,
  type Confirm,
  type Draft,
  type ListedFile,
} from "../../../../packages/ui/src/bots/knowledge.ts";
import * as W from "../../../../packages/ui/src/bots/knowledge-words.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import {
  botListStamp,
  editStamp,
  sameShown,
  type ShownStamp,
} from "../../../../packages/ui/src/stamp.ts";
import type { PhoneClient } from "../engine.ts";
import { refusalWords } from "../presentation/composer.ts";
import { profileWords } from "../profile-read.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { useFormAlert } from "./FormWords.tsx";
import { useInFront, useSheetAnimation } from "./motion.ts";
import { ScreenFrame } from "./ScreenFrame.tsx";
import { SheetHeader } from "./SheetHeader.tsx";
import { Button, Choice, SHEET_TURNS, Txt } from "./ui.tsx";

type Props = {
  bot: Bot;
  name: string;
  canManage: boolean;
  changed: (use: W.ReferenceUse) => void;
};

type Edit = { draft: Draft; saving: boolean; error?: string };

// Leaving the profile can replace the whole stack mid-save. Keep the pick in memory only.
const edits = new WeakMap<PhoneClient, Map<string, Store<Edit>>>();

function editFor(client: PhoneClient, key: string) {
  let bots = edits.get(client);
  if (!bots) edits.set(client, (bots = new Map()));
  let edit = bots.get(key);
  if (!edit) bots.set(key, (edit = createStore<Edit>({ draft: blank, saving: false })));
  return edit;
}

export function ProfileKnowledge({ shown, ...props }: Props & { shown: ShownStamp | null }) {
  const { client } = useRuntime();
  const active = useInFront(shown !== null);
  if (!active || !shown) return <Txt color="text-muted">{W.LOADING}</Txt>;
  const key = JSON.stringify([shown.gatewayId, shown.target, props.bot.id, props.bot.createdAt]);
  return (
    <Knowledge
      key={JSON.stringify([key, shown.connectedAt, props.canManage])}
      {...props}
      shown={shown}
      edit={editFor(client, key)}
    />
  );
}

const UPDATE = "Update Clawtrate on your bots' machine to use Knowledge.";
const problem = (error: unknown, redact: (text: string) => string) => {
  const line = refusalWords(error, redact);
  return /^(unknown (read|call|command|method)|unsupported method)\b/i.test(line) ||
    (error instanceof Error && error.name === "NotAvailable")
    ? UPDATE
    : line;
};

function Knowledge({
  bot,
  name,
  shown,
  canManage,
  changed,
  edit,
}: Props & { shown: ShownStamp; edit: Store<Edit> }) {
  const runtime = useRuntime();
  const { client, send, redactExcerpt } = runtime;
  const { c } = useTheme();
  const botId = bot.id;
  const usesProfile = bot.usesProfile !== false;
  const clean = (text: string) => profileWords({ text, cut: false }, runtime);
  const saving = useSyncExternalStore(edit.subscribe, () => edit.get().saving);
  const [giving, setGiving] = useState(false);
  const [open, setOpen] = useState<{ file: ListedFile; text: string | null }>();
  const [failure, setFailure] = useState<string>();
  const [done, setDone] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const live = useRef<Store<Edit> | null>(null);
  useLayoutEffect(() => {
    live.current = edit;
    return () => {
      live.current = null;
    };
  }, [edit]);
  useLayoutEffect(() => {
    if (!usesProfile && edit.get().draft.scope === "personal")
      edit.update((was) => ({ ...was, draft: { ...was.draft, scope: "bot" } }));
  }, [edit, usesProfile]);
  const current = () => {
    const now = client.store.get();
    const roster = botListStamp(now.connection, now.discovery);
    return (
      live.current === edit &&
      AppState.currentState === "active" &&
      roster !== null &&
      sameShown(roster, shown) &&
      now.connection.canManage === canManage &&
      now.bots.some((each) => each.id === botId && each.createdAt === bot.createdAt)
    );
  };
  const check = () => {
    const now = client.store.get();
    if (
      !current() ||
      !canManage ||
      now.bots.find((each) => each.id === botId)?.usesProfile !== bot.usesProfile
    )
      throw new Error(CONNECTION_CHANGED);
    return editStamp(now, shown);
  };
  const list = async () => {
    if (!current()) throw new Error(CONNECTION_CHANGED);
    try {
      return await send({ type: "listBotReferences", botId });
    } catch (error) {
      throw new Error(problem(error, redactExcerpt), { cause: error });
    }
  };
  const [read, retry] = useKeyedRead(saving ? null : "knowledge", list, edit);
  const listError = read.status === "error" ? read.error : undefined;
  const data = read.status === "ready" ? read.value : null;
  const { files, memory, steps, present, memoryRow, rememberedFrom } = knowledgeItems(
    data,
    usesProfile,
  );
  const held = busy || saving;
  useFormAlert(giving ? undefined : (failure ?? listError ?? done));

  const run = async (work: () => Promise<void>) => {
    if (!current() || pending.current || edit.get().saving) return;
    pending.current = true;
    setBusy(true);
    setFailure(undefined);
    setDone(undefined);
    setOpen(undefined);
    try {
      await work();
    } catch (error) {
      setFailure(problem(error, redactExcerpt));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const view = (file: ListedFile) =>
    run(async () => {
      const answer = await send({ type: "readBotReference", botId, name: file.name }).catch(
        (error: unknown) => {
          if (problem(error, redactExcerpt) === UPDATE) throw new Error(UPDATE);
          return null;
        },
      );
      // A read names only the file. Its answer could be a replacement's text.
      const now = (await list()).files.find((each) => each.name === file.name);
      if (!current()) return;
      const title = clean(file.name);
      if (!sameFile(now, file)) {
        retry();
        setFailure(
          !now || now.missing
            ? W.fileGoneTitle(title, name)
            : `${title} changed since it was listed.`,
        );
      } else setOpen({ file, text: answer ? clean(answer.text) : null });
    });

  const remove = (what: Confirm) =>
    run(async () => {
      check();
      const changedLine = (now: BotReferences) => clean(notRemovedWords(rowOf(what), now, name));
      try {
        const now = await list();
        if (!current()) return;
        if (!listedStill(now, what)) return setFailure(changedLine(now));
        await send(removeReference(what, botId, check()));
        setDone(what.kind === "memory" ? W.MEMORY_REMOVED : W.removedLine(clean(what.name)));
      } catch (error) {
        const now = await list().catch(() => null);
        if (now && !listedStill(now, what)) return setFailure(changedLine(now));
        throw error;
      } finally {
        if (current()) {
          retry();
          changed(what.kind);
        }
      }
    });

  const card = {
    backgroundColor: c["bg-bubble"],
    borderRadius: S["radius-md"],
    padding: S["space-3"],
    gap: S["space-2"],
  };
  const asking = useRef<Confirm | null>(null);
  const ask = (what: Confirm, why: string, label: string, title: string) => (
    <Button
      label={W.REMOVE}
      spoken={`${label}, ${title}`}
      labelColor="danger"
      small
      disabled={held}
      testID={`knowledge-remove-${what.kind === "memory" ? what.row : what.name}`}
      onPress={() => {
        if (!current() || pending.current || asking.current) return;
        asking.current = what;
        Alert.alert(what.kind === "memory" ? W.REMOVE_THIS_MEMORY : W.removeTitle(title), why, [
          {
            text: W.CANCEL,
            style: "cancel",
            onPress: () => {
              asking.current = null;
            },
          },
          {
            text: label,
            style: "destructive",
            onPress: () => {
              if (asking.current !== what) return;
              asking.current = null;
              void remove(what);
            },
          },
        ]);
      }}
    />
  );
  return (
    <>
      {canManage && data && (
        <Button
          variant="primary"
          label={W.giveHeading(name)}
          disabled={held}
          testID="knowledge-give"
          onPress={() => {
            setFailure(undefined);
            setDone(undefined);
            setOpen(undefined);
            setGiving(true);
          }}
        />
      )}
      {giving && canManage && (
        <GiveSheet
          botId={botId}
          name={name}
          usesProfile={usesProfile}
          edit={edit}
          check={check}
          close={() => setGiving(false)}
          saved={(use) => {
            setGiving(false);
            setDone(W.givenLine(use, name));
            if (current()) changed(use);
          }}
        />
      )}
      {failure && (
        <Txt accessibilityRole="alert" color="danger">
          {failure}
        </Txt>
      )}
      {done && <Txt color="text-muted">{done}</Txt>}
      <Txt accessibilityRole="header" weight="strong">
        {W.hasHeading(name)}
      </Txt>
      {read.status === "loading" && <Txt color="text-muted">{W.LOADING}</Txt>}
      {listError && (
        <>
          <Txt accessibilityRole="alert" color="danger">
            {W.listFailed(listError)}
          </Txt>
          <Button label={W.TRY_AGAIN} onPress={retry} testID="knowledge-retry" />
        </>
      )}
      {data && files.length + memory.length + steps.length === 0 && (
        <Txt color="text-muted">{W.NOTHING_GIVEN}</Txt>
      )}
      {files.map((file) => {
        const title = clean(file.name);
        const viewing = open && sameFile(file, open.file) ? open : null;
        const action = !viewing ? W.VIEW_FILE : viewing.text === null ? W.TRY_AGAIN : W.CLOSE_FILE;
        return (
          <View key={file.name} style={card}>
            <Txt weight="medium">{title}</Txt>
            <Txt color="text-muted">
              {W.rowLine(W.FILE_KIND, name, null)}
              {file.imported && ` · ${W.CAME_WITH_IMPORT}`}
            </Txt>
            {file.missing && <Txt color="text-muted">{W.fileGoneTitle(title, name)}</Txt>}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
              {!file.missing && (
                <Button
                  small
                  label={action}
                  spoken={`${action}, ${title}`}
                  testID={`knowledge-view-${file.name}`}
                  disabled={held}
                  onPress={() =>
                    viewing && viewing.text !== null ? setOpen(undefined) : void view(file)
                  }
                />
              )}
              {canManage &&
                ask(
                  { kind: "file", name: file.name, addedAt: file.addedAt, missing: !!file.missing },
                  file.missing
                    ? W.removeMissingLine(name)
                    : W.removeFileLine(name, rememberedFrom(file.name)),
                  W.REMOVE_FILE,
                  title,
                )}
            </View>
            {viewing &&
              (viewing.text === null ? (
                <Txt accessibilityRole="alert" color="danger">
                  {W.readFailedTitle(title)}
                  {canManage && ` ${W.READ_FAILED_NEXT}`}
                </Txt>
              ) : (
                <Txt selectable testID="knowledge-file">
                  {viewing.text}
                </Txt>
              ))}
          </View>
        );
      })}
      {memory.map((item) => {
        const file = item.from.kind === "file" ? item.from.name : null;
        const title = clean(item.text);
        const row = memoryRow(item);
        return (
          <View key={row} style={card}>
            <Txt selectable>{title}</Txt>
            <Txt color="text-muted">
              {clean(W.rowLine(W.MEMORY_KIND, name, item.from, item.scope === "personal"))}
            </Txt>
            {file && item.scope !== "personal" && !present.has(file) && (
              <Txt color="text-muted">{W.fileGoneLine(clean(file))}</Txt>
            )}
            {canManage &&
              !item.cantChange &&
              ask(
                {
                  kind: "memory",
                  row,
                  id: item.id,
                  revision: item.revision,
                  entryId: item.entryId,
                  from: item.from,
                },
                W.removeMemoryLine(name, file && present.has(file) ? clean(file) : null),
                W.REMOVE_MEMORY,
                title.slice(0, 40),
              )}
          </View>
        );
      })}
      {steps.map(({ name: skill, from, hash, made }) => {
        const title = clean(skill);
        return (
          <View key={skill} style={card}>
            <Txt weight="medium">{title}</Txt>
            <Txt color="text-muted">{clean(W.rowLine(W.STEPS_KIND, name, from))}</Txt>
            {canManage &&
              (hash === undefined ? (
                <Txt color="text-muted">{W.STEPS_UNCHECKED}</Txt>
              ) : (
                ask(
                  { kind: "steps", name: skill, hash, ...(made !== undefined && { made }) },
                  W.removeStepsLine(name),
                  W.REMOVE_STEPS,
                  title,
                )
              ))}
          </View>
        );
      })}
    </>
  );
}

function GiveSheet({
  botId,
  name,
  usesProfile,
  edit,
  check,
  close,
  saved,
}: {
  botId: string;
  name: string;
  usesProfile: boolean;
  edit: Store<Edit>;
  check: () => ReturnType<typeof editStamp>;
  close: () => void;
  saved: (use: W.ReferenceUse) => void;
}) {
  const { c } = useTheme();
  const { pickers, send, redactExcerpt } = useRuntime();
  const animation = useSheetAnimation();
  const { draft, saving, error } = useSyncExternalStore(edit.subscribe, edit.get);
  const { file, use, text, scope } = draft;
  const [picking, setPicking] = useState(false);
  const pending = useRef(false);
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useFormAlert(error);
  const body = useRef<ComponentRef<typeof ScrollView>>(null);
  useLayoutEffect(() => {
    if (error) body.current?.scrollTo({ y: 0, animated: false });
  }, [error]);
  const busy = saving || picking;
  const change = (next: Partial<Draft>) => {
    if (!live.current || edit.get().saving) return;
    edit.update((was) => ({ draft: { ...was.draft, ...next }, saving: false }));
  };
  const cancel = () => {
    if (!live.current || pending.current || edit.get().saving) return;
    const discard = () => {
      if (!live.current || edit.get().draft !== draft || edit.get().saving) return;
      edit.set({ draft: blank, saving: false });
      close();
    };
    if (!typed(draft)) return discard();
    Alert.alert("Discard changes?", "This reference hasn't been saved.", [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: discard },
    ]);
  };
  const pick = async () => {
    if (!live.current || pending.current || edit.get().saving) return;
    pending.current = true;
    setPicking(true);
    const refuse = (error: string) => {
      if (live.current && edit.get().draft === draft) edit.set({ draft, saving: false, error });
    };
    try {
      check();
      const picked = await pickers.files();
      if (picked.status !== "picked") return;
      try {
        const first = picked.files[0];
        if (!first || !live.current) return;
        check();
        if (first.bytes > MAX_REFERENCE_BYTES) return refuse(W.FILE_TOO_LARGE);
        const bytes = fromBase64(await pickers.read(first.uri));
        check();
        if (!bytes) return refuse(W.FILE_UNREAD);
        if (bytes.length > MAX_REFERENCE_BYTES) return refuse(W.FILE_TOO_LARGE);
        const words = utf8Strict(bytes);
        if (words === null || notText(words)) return refuse(W.NOT_TEXT_FILE);
        if (!words.trim()) return refuse(W.NO_TEXT);
        const plain = plainName(first.name, PASTED_NAME);
        if (edit.get().draft === draft)
          change({ text: words, file: plain, fileName: plain, stepsName: null, stepsWhen: null });
      } finally {
        for (const each of picked.files) pickers.remove(each.uri);
      }
    } catch {
      refuse(W.FILE_UNREAD);
    } finally {
      pending.current = false;
      setPicking(false);
    }
  };
  const give = async () => {
    if (!live.current || pending.current || edit.get().saving || edit.get().draft !== draft) return;
    const invalid = giveProblem(draft);
    if (invalid) return edit.set({ draft, saving: false, error: invalid });
    try {
      // The phone sends directly to the session. Apply the Mac bridge's byte and name limits too.
      const command = parseBridgeCommand(giveReference(draft, botId, usesProfile, check()));
      edit.set({ draft, saving: true });
      await send(command);
      edit.update((was) => ({ draft: { ...blank, use, scope: was.draft.scope }, saving: false }));
      if (live.current) saved(use);
    } catch (failure) {
      edit.update((was) => ({ ...was, saving: false, error: problem(failure, redactExcerpt) }));
    }
  };
  const field = (
    key: "text" | "fileName" | "stepsName" | "stepsWhen",
    label: string,
    value: string,
    placeholder?: string,
  ) => {
    const isName = key === "fileName" || key === "stepsName";
    return (
      <>
        <Txt weight="medium">{label}</Txt>
        <TextInput
          accessibilityLabel={label}
          testID={`knowledge-${key}`}
          value={value}
          editable={!busy}
          multiline={key === "text"}
          autoCorrect={!isName}
          autoCapitalize={isName ? "none" : "sentences"}
          placeholder={placeholder}
          placeholderTextColor={c["text-faint"]}
          maxLength={isName ? NAME_MAX : key === "stepsWhen" ? STEPS_WHEN_MAX : undefined}
          onChangeText={(value) => change({ [key]: value })}
          style={{
            minHeight: key === "text" ? 132 : TOUCH.taskRow,
            maxHeight: key === "text" ? 300 : undefined,
            borderRadius: S["radius-md"],
            backgroundColor: c["bg-inset"],
            color: c.text,
            fontFamily: FONTS.regular,
            fontSize: S["text-base"],
            padding: S["space-3"],
            textAlignVertical: "top",
          }}
        />
      </>
    );
  };
  const limit = W.useLimit(use, name);
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      animationType={animation}
      presentationStyle="pageSheet"
      onRequestClose={cancel}
    >
      <ScreenFrame top={false} accessibilityViewIsModal style={{ flex: 1, backgroundColor: c.bg }}>
        <SheetHeader
          id="knowledge"
          bodyID="knowledge-body"
          title={W.KNOWLEDGE}
          cancel={{ testID: "knowledge-cancel", label: W.CANCEL, disabled: busy, onPress: cancel }}
          action={{
            testID: "knowledge-save",
            label: W.giveButton(use, name),
            disabled: busy,
            busy: saving,
            onPress: () => void give(),
          }}
        />
        <ScrollView
          ref={body}
          testID="knowledge-body"
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingHorizontal: S["space-4"],
            paddingBottom: S["space-6"],
            gap: S["space-3"],
          }}
        >
          {error && (
            <Txt accessibilityRole="alert" color="danger">
              {error}
            </Txt>
          )}
          {W.uses(name).map((each) => (
            <Choice
              key={each.use}
              testID={`knowledge-use-${each.use}`}
              label={each.title}
              detail={each.line}
              selected={each.use === use}
              disabled={busy}
              onPress={() => change({ use: each.use })}
            />
          ))}
          <Txt color="text-muted">{limit}</Txt>
          <Button
            label={W.ADD_FILE}
            disabled={busy}
            busy={picking}
            onPress={() => void pick()}
            testID="knowledge-pick"
          />
          {file && (
            <Button
              label={W.clearFile(file)}
              disabled={busy}
              testID="knowledge-clear"
              onPress={() => change({ file: null, text: "", fileName: PASTED_NAME })}
            />
          )}
          {field("text", W.TEXT_LABEL, text, W.TEXT_PLACEHOLDER)}
          {use === "file" && field("fileName", W.FILE_NAME, draft.fileName)}
          {use === "steps" && (
            <>
              {field("stepsName", W.STEPS_NAME, draft.stepsName ?? stepsNameOf(file))}
              {field(
                "stepsWhen",
                W.STEPS_WHEN,
                draft.stepsWhen ?? firstLine(text),
                W.STEPS_WHEN_PLACEHOLDER,
              )}
            </>
          )}
          {use === "memory" && (
            <>
              <Txt accessibilityRole="header" weight="medium">
                {W.KEEP_IN}
              </Txt>
              {W.scopeChoices(name)
                .filter((each) => usesProfile || each.scope === "bot")
                .map((each) => (
                  <Choice
                    key={each.scope}
                    testID={`knowledge-scope-${each.scope}`}
                    label={each.title}
                    detail={each.line}
                    selected={scope === each.scope}
                    disabled={busy}
                    onPress={() => change({ scope: each.scope })}
                  />
                ))}
            </>
          )}
        </ScrollView>
      </ScreenFrame>
    </Modal>
  );
}
