import {
  activeRun,
  FAST_MODE_COST,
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
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, TextInput, View } from "react-native";
import { levelWord, providerName, todayNote } from "../../../../packages/ui/src/bots/words.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import {
  liveRead,
  modelChangeWords,
  rowAfter,
  unconfirmed,
} from "../../../../packages/ui/src/task-model.ts";
import { FastModeRow } from "../components/FastModeRow.tsx";
import { Button, Choice, Txt } from "../components/ui.tsx";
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
          patch.model !== undefined ? "Model saved" : "Effort saved",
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

  if (catalog === null) return <Txt color="text-muted">Loading models…</Txt>;
  if (
    catalog.status === "unsupported" ||
    (failure?.patch.fastMode === undefined && failure?.reason === TOO_OLD)
  )
    return <Txt color="text-muted">{TOO_OLD}</Txt>;
  if (catalog.status === "error")
    return (
      <>
        <Txt accessibilityRole="alert">Couldn't load models. {catalog.reason}</Txt>
        <Button
          style={{ minHeight: TOUCH.taskRow }}
          label="Try again"
          onPress={() => {
            setCatalog(null);
            setAttempt(attempt + 1);
          }}
        />
      </>
    );

  const selected = parseModelRef(task.modelOverride ?? task.inheritedModel ?? bot.model);
  const current = catalog.models.find(
    (model) => selected?.provider === model.provider && selected.model === model.id,
  );
  const groups = modelGroups(catalog.models, query, redact);
  const disabled = saving !== null;
  const liveFastRow = liveRead(client.store.get().discovery.tasksRead, connection);
  const fastFailure =
    failure?.patch.fastMode !== undefined ? fastModeFailure(failure.reason) : undefined;
  return (
    <>
      {saving && saving.patch.fastMode === undefined && (
        <Txt testID="task-model-saving" color="text-muted">
          {saving.status}
        </Txt>
      )}
      {failure && !fastFailure && (
        <>
          <Txt accessibilityRole="alert">{failure.reason}</Txt>
          <Button
            style={{ minHeight: TOUCH.taskRow }}
            label="Try again"
            onPress={() => void choose(failure.patch)}
          />
        </>
      )}
      {catalog.models.length >= FILTER_AT && (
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
      )}
      <View accessibilityRole="radiogroup" accessibilityLabel="Model" style={{ gap: S["space-2"] }}>
        {selected && !current && (
          <Choice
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
          <Txt color="text-muted">{query.trim() ? "No matching models" : "No models listed"}</Txt>
        )}
        {[...groups].map(([provider, models]) => (
          <View key={provider} style={{ gap: S["space-2"] }}>
            {/* On the engine every model is the bot's agent's: its default row names it. */}
            {!engine && (
              <Txt accessibilityRole="header" weight="medium">
                {providerName(redact(provider))}
              </Txt>
            )}
            {models.map((model) => (
              <Choice
                key={model.id}
                label={redact(engine ? (model.name ?? model.id) : model.id)}
                // The agent's default says what it runs today.
                detail={engine && model.today ? todayNote(redact(model.today)) : undefined}
                selected={model === current}
                disabled={disabled || !model.available}
                unavailable={!model.available}
                testID="task-model-choice"
                onPress={() =>
                  void choose(
                    // On the engine the model alone; its bot's is the bot's choice again.
                    engine
                      ? {
                          model: modelRef(model) === task.inheritedModel ? null : modelRef(model),
                        }
                      : chosenModelPatch(model, task.effort),
                  )
                }
              />
            ))}
          </View>
        ))}
      </View>
      {/* On the engine a model that reports no effort shows none. */}
      {(!engine || (current?.available && current.levels.length > 0)) && (
        <Txt accessibilityRole="header" size={S["text-lg"]} weight="strong">
          Effort
        </Txt>
      )}
      {current?.available && current.levels.length > 0 ? (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Effort"
          style={{ gap: S["space-2"] }}
        >
          {[...new Set(current.levels)].map((level) => (
            <Choice
              key={level}
              label={levelWord(redact(level))}
              selected={task.effort === level}
              disabled={disabled}
              testID="task-effort-choice"
              onPress={() => void choose({ thinkingLevel: level })}
            />
          ))}
        </View>
      ) : (
        !engine && <Txt color="text-muted">{levelWord(null)}</Txt>
      )}
      {task.fast && offersFastMode(current) && (
        <FastModeRow
          id="task-fast-mode"
          on={saving?.patch.fastMode ?? isFast(task.fast.mode)}
          line={withCost(
            taskFastLine(
              task.fast,
              redact(bot.name),
              binding.status === "ready" ? binding.value : null,
            ),
          )}
          disabled={disabled || sessionId === null || liveFastRow === null}
          failure={fastFailure}
          onSwitch={(on) => void choose({ fastMode: on })}
        />
      )}
      <Button
        testID="task-model-inherit"
        label={ownModelWords(redact(bot.name))}
        style={{ minHeight: TOUCH.taskRow }}
        disabled={disabled || (!task.modelOverride && !task.effort)}
        onPress={() => void choose({ model: null, thinkingLevel: null })}
      />
    </>
  );
}
