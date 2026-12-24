import {
  activeRun,
  DEFAULT_MODEL,
  FAST_MODE_COST,
  FAST_MODE_LABEL,
  fastModeFailure,
  isFast,
  offersFastMode,
  parseModelRef,
  taskFastAnnouncement,
  taskFastLine,
  type Bot,
  type ConnectionState,
  type GatewayStamp,
  type Task,
  type TaskModelPatch,
  type TaskModels,
} from "@clawtrate/core";
import {
  Button as UIButton,
  HStack,
  Host,
  Image,
  List,
  Section,
  Spacer,
  Text as UIText,
  Toggle,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
  accessibilityLabel,
  background,
  contentShape,
  disabled,
  font,
  foregroundStyle,
  listStyle,
  scrollContentBackground,
  shapes,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, TextInput, View } from "react-native";
import {
  EFFORT_LABEL,
  EFFORT_SAVED,
  levelWord,
  providerName,
  todayNote,
} from "../../../../packages/ui/src/bots/words.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import {
  liveRead,
  modelChangeWords,
  rowAfter,
  unconfirmed,
} from "../../../../packages/ui/src/task-model.ts";
import { refusalWords } from "../presentation/composer.ts";
import {
  chosenModelPatch,
  modelGroups,
  modelName,
  modelRef,
  ownModelWords,
  rememberModelChange,
  taskModelHere,
} from "../presentation/task-model.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";

const TOO_OLD = "This gateway is too old to change a chat's model.";
const FILTER_AT = 12;

type CatalogRead = TaskModels | { status: "error"; reason: string };

/** Under every fast switch, the task's too: where its speed comes from, then what it costs. */
const withCost = (line: string | null): string =>
  line ? `${line}. ${FAST_MODE_COST}` : FAST_MODE_COST;

export function TaskModel({
  task,
  bot,
  opened,
  connection,
  waiting,
  onSaved,
}: {
  task: Task;
  bot: Bot;
  opened: GatewayStamp;
  connection: ConnectionState;
  waiting: boolean;
  onSaved: () => void;
}) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { client, send, redact, redactExcerpt = redact } = runtime;
  const { key, botId, sessionId } = task;
  const { connectedAt } = connection;
  // On the engine a model goes by the name its agent's list gives it, never its id (desk rule 16).
  const engine = connection.engine === true;
  const nameOf = (ref: string) => modelName(client.store.get().accounts.models, ref);
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [catalog, setCatalog] = useState<CatalogRead | null>(null);
  const [saving, setSaving] = useState<{ status: string; patch: TaskModelPatch } | null>(null);
  const [failure, setFailure] = useState<{ patch: TaskModelPatch; reason: string } | null>(null);
  const pressing = useRef(false);
  const shown = useRef(false);

  const here = () =>
    taskModelHere(client.store.get(), { key, botId, sessionId }, opened, connectedAt);
  const bindingKey =
    task.fast?.from === "defaults" ? JSON.stringify([opened, connectedAt, botId]) : null;
  const [binding] = useKeyedRead(bindingKey, () => client.readProfileSettings(botId, opened));

  useEffect(() => {
    shown.current = true;
    let current = true;
    const target = { key, botId, sessionId };
    const belongs = () => current && taskModelHere(client.store.get(), target, opened, connectedAt);
    if (belongs()) {
      void send({ type: "listTaskModels", task: target, stamp: opened }).then(
        (answer) => {
          if (belongs()) setCatalog(answer);
        },
        (error: unknown) => {
          if (belongs())
            setCatalog({ status: "error", reason: refusalWords(error, redactExcerpt) });
        },
      );
    }
    return () => {
      current = false;
      shown.current = false;
    };
  }, [attempt, botId, client, connectedAt, key, opened, redactExcerpt, send, sessionId]);

  const choose = async (patch: TaskModelPatch) => {
    if (pressing.current || !here()) return;
    const state = client.store.get();
    const read = liveRead(state.discovery.tasksRead, state.connection);
    const fast = patch.fastMode !== undefined;
    if (fast && (!read || sessionId === null)) return;
    if (
      !fast &&
      (patch.model === undefined || patch.model === (task.modelOverride ?? null)) &&
      (patch.thinkingLevel === undefined || patch.thinkingLevel === (task.effort ?? null))
    ) {
      onSaved();
      return;
    }
    const target = { key, botId, sessionId };
    const transcript = state.transcripts[key];
    const waits = waiting || !!(transcript && activeRun(transcript));
    const before = new Set(transcript?.runs.map((run) => run.id));
    const status = waits ? "From the next turn" : "Saving…";
    pressing.current = true;
    setFailure(null);
    setSaving({ status, patch });
    AccessibilityInfo.announceForAccessibilityWithOptions(status, { queue: true });
    try {
      const receipt = await send({
        type: "setTaskModel",
        task: target,
        stamp: opened,
        patch,
        ...(fast && read ? { connectedAt: read.connectedAt } : {}),
      });
      if (fast && read) {
        const confirmed = await rowAfter(
          { getState: client.store.get, subscribe: client.store.subscribe },
          target,
          receipt.patch,
          read,
        );
        if (!confirmed) throw new Error(unconfirmed(engineMachine(client.store.get().connection)));
        const after = client.store.get().transcripts[key]?.runs ?? [];
        const text = modelChangeWords(
          receipt.patch,
          bot.name,
          receipt.previousEffort,
          confirmed.effort ?? null,
          waits && after.some((run) => !before.has(run.id)),
          confirmed.fast?.mode ?? null,
        );
        rememberModelChange(runtime, target, opened, receipt, text);
        if (shown.current && here())
          AccessibilityInfo.announceForAccessibilityWithOptions(
            taskFastAnnouncement(confirmed.fast?.mode),
            { queue: true },
          );
      } else {
        const effort = patch.thinkingLevel !== undefined ? patch.thinkingLevel : task.effort;
        const text = engine
          ? modelChangeWords(
              patch.model ? { ...patch, model: nameOf(patch.model) } : patch,
              redact(bot.name),
              receipt.previousEffort,
              effort ?? null,
            )
          : undefined;
        rememberModelChange(runtime, target, opened, receipt, text);
        if (!shown.current || !here()) return;
        AccessibilityInfo.announceForAccessibilityWithOptions(
          patch.model !== undefined ? "Model saved" : EFFORT_SAVED,
          { queue: true },
        );
        onSaved();
      }
    } catch (error) {
      if (!shown.current || !here()) return;
      const reason = refusalWords(error, redactExcerpt);
      setFailure({ patch, reason });
      if (!fast) AccessibilityInfo.announceForAccessibilityWithOptions(reason, { queue: true });
    } finally {
      pressing.current = false;
      if (shown.current) setSaving(null);
    }
  };

  const notice = (text: string) => (
    <Section>
      <Words color="text-muted">{text}</Words>
    </Section>
  );
  if (catalog === null) return <Page>{notice("Loading models…")}</Page>;
  if (
    catalog.status === "unsupported" ||
    (failure?.patch.fastMode === undefined && failure?.reason === TOO_OLD)
  )
    return <Page>{notice(TOO_OLD)}</Page>;
  if (catalog.status === "error")
    return (
      <Page>
        <Section>
          <Words>{`Couldn't load models. ${catalog.reason}`}</Words>
          <UIButton
            label="Try again"
            onPress={() => {
              setCatalog(null);
              setAttempt(attempt + 1);
            }}
          />
        </Section>
      </Page>
    );

  // An agent that runs only on a model chosen for the bot's subscription (`modelChoice`) offers no
  // "… picks": a run on it is refused. While the bot's model doesn't count there, a chat on it shows
  // no model as chosen, so choosing that one again counts (#5230).
  const choice = client.store
    .get()
    .accounts.bindings.find((each) => each.botId === botId)?.modelChoice;
  const unchosen = task.modelOverride === undefined && choice === "needed";
  const models =
    choice === undefined
      ? catalog.models
      : catalog.models.filter((model) => model.id !== DEFAULT_MODEL);
  const selected = unchosen
    ? null
    : parseModelRef(task.modelOverride ?? task.inheritedModel ?? bot.model);
  const current = models.find(
    (model) => selected?.provider === model.provider && selected.model === model.id,
  );
  const groups = modelGroups(models, query, redact);
  const busy = saving !== null;
  const liveFastRow = liveRead(client.store.get().discovery.tasksRead, connection);
  const fastFailure =
    failure?.patch.fastMode !== undefined ? fastModeFailure(failure.reason) : undefined;
  const levels = current?.available ? [...new Set(current.levels)] : [];
  return (
    <>
      {catalog.models.length >= FILTER_AT && (
        <View style={{ paddingHorizontal: S["space-4"], paddingBottom: S["space-2"] }}>
          <TextInput
            testID="task-model-filter"
            accessibilityLabel="Filter models"
            placeholder="Filter models"
            placeholderTextColor={c["text-muted"]}
            autoCorrect={false}
            autoCapitalize="none"
            value={query}
            onChangeText={setQuery}
            style={{
              backgroundColor: c["bg-bubble"],
              borderRadius: S["radius-md"],
              color: c.text,
              fontFamily: FONTS.regular,
              fontSize: S["text-md"],
              minHeight: TOUCH.taskRow,
              padding: S["space-3"],
            }}
          />
        </View>
      )}
      <Page>
        {((saving && saving.patch.fastMode === undefined) || (failure && !fastFailure)) && (
          <Section>
            {saving && saving.patch.fastMode === undefined && (
              <Words testID="task-model-saving" color="text-muted">
                {saving.status}
              </Words>
            )}
            {failure && !fastFailure && (
              <>
                <Words>{failure.reason}</Words>
                <UIButton label="Try again" onPress={() => void choose(failure.patch)} />
              </>
            )}
          </Section>
        )}
        {((selected && !current) || groups.size === 0) && (
          <Section>
            {selected && !current && (
              <ChoiceRow
                label={redactExcerpt(
                  engine ? nameOf(`${selected.provider}/${selected.model}`) : selected.model,
                )}
                selected
                disabled
                onPress={() => {}}
                testID="task-model-current"
              />
            )}
            {groups.size === 0 && (
              <Words color="text-muted">
                {query.trim() ? "No matching models" : "No models listed"}
              </Words>
            )}
          </Section>
        )}
        {[...groups].map(([provider, models]) => (
          // On the engine every model is the bot's agent's: its default row names it.
          <Section key={provider} {...(!engine && { title: providerName(redact(provider)) })}>
            {models.map((model) => (
              <ChoiceRow
                key={model.id}
                label={redact(engine ? (model.name ?? model.id) : model.id)}
                // The agent's default says what it runs today.
                detail={engine && model.today ? todayNote(redact(model.today)) : undefined}
                selected={model === current}
                disabled={busy || !model.available}
                unavailable={!model.available}
                testID="task-model-choice"
                onPress={() =>
                  void choose(
                    // On the engine the model alone; its bot's is the bot's choice again.
                    engine
                      ? {
                          model:
                            !unchosen && modelRef(model) === task.inheritedModel
                              ? null
                              : modelRef(model),
                        }
                      : chosenModelPatch(model, task.effort),
                  )
                }
              />
            ))}
          </Section>
        ))}
        {/* On the engine a model that reports no effort shows none. */}
        {(!engine || levels.length > 0) && (
          <Section title={EFFORT_LABEL}>
            {levels.length > 0 ? (
              levels.map((level) => (
                <ChoiceRow
                  key={level}
                  label={levelWord(redact(level))}
                  selected={task.effort === level}
                  disabled={busy}
                  testID="task-effort-choice"
                  onPress={() => void choose({ thinkingLevel: level })}
                />
              ))
            ) : (
              <Words color="text-muted">{levelWord(null)}</Words>
            )}
          </Section>
        )}
        {task.fast && offersFastMode(current) && (
          <FastMode
            on={saving?.patch.fastMode ?? isFast(task.fast.mode)}
            line={
              fastFailure ??
              withCost(
                taskFastLine(
                  task.fast,
                  redact(bot.name),
                  binding.status === "ready" ? binding.value : null,
                ),
              )
            }
            off={busy || sessionId === null || liveFastRow === null}
            onSwitch={(on) => void choose({ fastMode: on })}
          />
        )}
        {/* The bot's own is no way on while it needs a model itself, as on the Mac: only an effort
            of this chat's own is put back then. */}
        {(choice !== "needed" || (task.modelOverride === undefined && !!task.effort)) && (
          <Section>
            <UIButton
              testID="task-model-inherit"
              label={ownModelWords(redact(bot.name))}
              modifiers={[disabled(busy || (!task.modelOverride && !task.effort))]}
              onPress={() => void choose({ model: null, thinkingLevel: null })}
            />
          </Section>
        )}
      </Page>
    </>
  );
}

/** The system's switch, its line under it as the section's footer. */
function FastMode({
  on,
  line,
  off,
  onSwitch,
}: {
  on: boolean;
  line: string;
  off: boolean;
  onSwitch: (on: boolean) => void;
}) {
  return (
    <Section
      footer={
        <Words testID="task-fast-mode-line" color="text-muted">
          {line}
        </Words>
      }
    >
      <Toggle
        testID="task-fast-mode"
        label={FAST_MODE_LABEL}
        isOn={on}
        onIsOnChange={(next) => {
          if (next !== on) void Haptics.selectionAsync().catch(() => {});
          onSwitch(next);
        }}
        modifiers={[disabled(off)]}
      />
    </Section>
  );
}

/** The page's grouped list, in the app's colours. */
function Page({ children }: { children: ReactNode }) {
  const { c, scheme } = useTheme();
  return (
    <Host style={{ flex: 1 }} colorScheme={scheme}>
      <List
        modifiers={[
          listStyle("insetGrouped"),
          scrollContentBackground("hidden"),
          background(c.bg),
          tint(c.accent),
        ]}
      >
        {children}
      </List>
    </Host>
  );
}

function Words({
  children,
  color = "text",
  testID,
}: {
  children: string;
  color?: "text" | "text-muted";
  testID?: string;
}) {
  const { c } = useTheme();
  return (
    <UIText {...(testID && { testID })} modifiers={[foregroundStyle(c[color])]}>
      {children}
    </UIText>
  );
}

/** One choice of a list, as iOS's own: the row is the button, the system checkmark marks the one set. */
function ChoiceRow({
  label,
  detail,
  selected,
  disabled: off = false,
  unavailable = false,
  onPress,
  testID,
}: {
  label: string;
  /** One grey line under the label, saying what the choice is. */
  detail?: string | undefined;
  selected: boolean;
  disabled?: boolean;
  unavailable?: boolean;
  onPress: () => void;
  testID: string;
}) {
  const { c } = useTheme();
  const note = unavailable ? "Not available" : detail;
  return (
    <UIButton
      testID={testID}
      onPress={() => {
        if (!selected) void Haptics.selectionAsync().catch(() => {});
        onPress();
      }}
      modifiers={[
        disabled(off),
        accessibilityLabel(note ? `${label}, ${note}` : label),
        ...(selected ? [accessibilityAddTraits(["isSelected"])] : []),
      ]}
    >
      <HStack modifiers={[contentShape(shapes.rectangle())]}>
        <VStack alignment="leading" spacing={2}>
          <Words color={unavailable ? "text-muted" : "text"}>{label}</Words>
          {note ? (
            <UIText
              modifiers={[font({ textStyle: "subheadline" }), foregroundStyle(c["text-muted"])]}
            >
              {note}
            </UIText>
          ) : null}
        </VStack>
        <Spacer />
        {selected ? <Image systemName="checkmark" color={c.accent} /> : null}
      </HStack>
    </UIButton>
  );
}
