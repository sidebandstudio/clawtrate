import {
  CONNECTION_CHANGED,
  MAX_SKILL_DESCRIPTION_CHARS,
  MAX_SKILL_FILE_BYTES,
  refusedOwnSkill,
  sameStamp,
  utf8Length,
  type Bot,
  type BotSkillRead,
  type BotSkills,
  type GatewayStamp,
  type SkillLibrary,
} from "@clawtrate/core";
import { Button as UIButton } from "@expo/ui/swift-ui";
import { disabled } from "@expo/ui/swift-ui/modifiers";
import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { AccessibilityInfo, Alert, TextInput } from "react-native";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import {
  sameName,
  SKILL_NAME_MAX,
  skillNameError,
  skillStanding,
} from "../../../../packages/ui/src/settings/skills-list.ts";
import {
  SKILLS_WORDS as W,
  waitingBeside,
} from "../../../../packages/ui/src/settings/skills-words.ts";
import { editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { confirmDiscard, profileDrafts } from "../profile-drafts.ts";
import { pageKey } from "../drafts.ts";
import { refusalWords } from "../presentation/composer.ts";
import { profileWords } from "../profile-read.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { FormSwitch, useFormAlert, Words } from "./FormWords.tsx";
import { Button, Txt } from "./ui.tsx";

type Undo = { text: string } & ({ archived: string } | { skillId: string });

type Draft = { name: string; description: string; text: string; base: BotSkillRead | null };

type Drafts = Map<string | null, Draft>;
const skillDrafts = profileDrafts<Drafts>();

export function useSkillChanges(
  bot: Bot,
  botKey: string,
  page: object | null,
  shown: ShownStamp | null,
  refresh: () => void,
) {
  const { client, drafts: saved, send, redact, redactExcerpt } = useRuntime();
  const botId = bot.id;
  const kept = skillDrafts(client);
  const place = pageKey("skills", client.store.get().connection, bot);
  let drafts = kept.get(botKey);
  if (!drafts) {
    const page = place ? saved.page<{ drafts: [string | null, Draft][] }>(place) : null;
    kept.set(botKey, (drafts = new Map(page?.drafts)));
  }
  const all = drafts;
  /** The change to a skill, or to the new one without a name; null once it is saved or given up. */
  const keep = useCallback(
    (name: string | null, draft: Draft | null) => {
      if ((all.get(name) ?? null) === draft) return;
      if (draft) all.set(name, draft);
      else all.delete(name);
      if (place) saved.setPage(place, all.size ? { drafts: [...all] } : null, redact);
    },
    [all, place, redact, saved],
  );
  const [removed, setUndo] = useState<(Undo & { botKey: string; stamp: GatewayStamp }) | null>(
    null,
  );
  const undo = removed?.botKey === botKey && sameStamp(removed.stamp, shown) ? removed : null;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const pending = useRef(false);
  // A confirmation can outlive the list or editor that asked it.
  const current = useRef(page);
  useLayoutEffect(() => {
    current.current = shown && page;
    return () => {
      current.current = null;
    };
  });
  const check = () => {
    const now = client.store.get();
    if (
      !shown ||
      current.current !== page ||
      !now.connection.canManage ||
      !now.connection.library ||
      !now.bots.some((each) => each.id === botId && each.createdAt === bot.createdAt)
    )
      throw new Error(CONNECTION_CHANGED);
    return editStamp(now, shown);
  };
  const run = async (work: (stamp: GatewayStamp) => Promise<Undo | void | "asking">) => {
    if (!shown || current.current !== page || pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      const stamp = check();
      const next = await work(stamp);
      if (next === "asking") return;
      setUndo(next ? { ...next, botKey, stamp } : null);
      if (next) AccessibilityInfo.announceForAccessibility(next.text);
      refresh();
    } catch (error) {
      setFailure(refusalWords(error, redactExcerpt));
      refresh();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const restore = () =>
    run(async (stamp) => {
      if (!undo) return;
      if ("archived" in undo)
        await send({ type: "restoreBotSkill", botId, archived: undo.archived, stamp });
      else await send({ type: "undoSharedSkill", skillId: undo.skillId, what: { botId }, stamp });
      AccessibilityInfo.announceForAccessibility(W.undone);
    });
  return {
    run,
    check,
    drafts,
    keep,
    busy,
    failure,
    clear: () => setFailure(undefined),
    undo,
    restore,
    held: !shown || busy,
  };
}

type Changes = ReturnType<typeof useSkillChanges>;

export function SkillActions({
  changes,
  open,
  clean,
}: {
  changes: Changes;
  open: (name: string | null) => void;
  clean: (text: string) => string;
}) {
  const { failure, undo, held, drafts } = changes;
  useFormAlert(failure);
  return (
    <>
      {failure && <Words color="danger">{failure}</Words>}
      {undo && (
        <>
          <Words color="text-muted">{undo.text}</Words>
          <UIButton
            testID="skill-undo"
            label={W.undo}
            modifiers={[disabled(held)]}
            onPress={changes.restore}
          />
        </>
      )}
      {[...drafts.keys()].map(
        (key) =>
          key !== null && (
            <UIButton
              key={key}
              testID={`skill-resume-${key}`}
              label={`Resume editing ${clean(key)}`}
              modifiers={[disabled(held)]}
              onPress={() => open(key)}
            />
          ),
      )}
      <UIButton
        testID="skill-add"
        label={drafts.has(null) ? "Resume new skill" : W.add}
        systemImage="plus"
        modifiers={[disabled(held)]}
        onPress={() => open(null)}
      />
    </>
  );
}

export function SharedSkills({
  bot,
  name,
  library,
  standings,
  changes,
  clean,
}: {
  bot: Bot;
  name: string;
  library: SkillLibrary;
  standings: BotSkills["standings"];
  changes: Changes;
  clean: (text: string) => string;
}) {
  const { client, send } = useRuntime();
  const botId = bot.id;
  const away = bot.worksOn !== undefined;
  return library.shared.map((skill) => {
    const standing = standings
      ? standings.find((each) => each.skillId === skill.id && each.botId === botId)
      : skill.bots.find((each) => each.botId === botId);
    const on = standing?.on === true;
    const own = library.own.find((each) => each.botId === botId && sameName(each, skill));
    const line = skillStanding(away, standing, own, skill);
    const waits =
      library.waiting?.filter((each) => each.botId === botId && each.skillId === skill.id) ?? [];
    const skillId = skill.id;
    const toggle = (next: boolean, confirmed?: string) => {
      if (changes.held || away || next === on) return;
      void changes.run(async (stamp) => {
        const command = { type: "switchSharedSkill", skillId, botId, on: next, stamp } as const;
        if (!confirmed) {
          try {
            await send(command);
            AccessibilityInfo.announceForAccessibility(next ? W.turnedOn(name) : W.turnedOff(name));
            return;
          } catch (error) {
            if (!next || !refusedOwnSkill(error) || !client.store.get().connection.libraryOwn)
              throw error;
          }
        }
        const fresh = await send({ type: "listSharedSkills" });
        changes.check();
        const current = fresh.shared.find((each) => each.id === skillId);
        if (current?.name !== skill.name || current.versionId !== skill.versionId)
          throw new Error("This shared skill changed. Check it before turning it on.");
        const local = fresh.own.filter((each) => each.botId === botId && sameName(each, skill));
        const files = await Promise.all(
          local.map(async ({ name }) => {
            const { made, hash } = await send({ type: "readBotSkill", botId, name });
            return [name, made, hash];
          }),
        );
        changes.check();
        if (!client.store.get().connection.libraryOwn) throw new Error(CONNECTION_CHANGED);
        const version = JSON.stringify([
          local.map(({ name, editable, hash }) => [name, editable, hash]),
          files,
        ]);
        if (confirmed === version) {
          await send({ ...command, archiveOwn: true });
          return { skillId, text: W.uses(name, W.theShared) };
        }
        const changed = confirmed ? `${name}'s own skill changed. ` : "";
        Alert.alert(W.which(clean(skill.name), name), changed + W.whichText(name, W.theShared), [
          { text: W.keep(name), style: "cancel" },
          { text: W.takeOf(W.theShared), onPress: () => toggle(true, version) },
        ]);
        return "asking";
      });
    };
    return (
      <FormSwitch
        key={skillId}
        id={`skill-switch-${skillId}`}
        label={clean(skill.name)}
        line={clean(
          [
            line || skill.description || W.shared,
            ...waits.map((each) => waitingBeside(each, skill.name)),
          ].join("\n"),
        )}
        on={on}
        held={changes.held || away}
        onSwitch={toggle}
      />
    );
  });
}

const blank: Draft = { name: "", description: "", text: "", base: null };

export function SkillEditor({
  back,
  close: onClose,
  botId,
  bot,
  agent,
  name,
  description,
  scope,
  load,
  changes,
  reason,
  own,
}: {
  back: Ref<() => void>;
  close: () => void;
  botId: string;
  bot: string;
  agent: string;
  name: string | null;
  description: string;
  scope: string | null;
  load: () => Promise<BotSkillRead>;
  changes: Changes;
  reason: string | null;
  own: readonly { name: string }[];
}) {
  const runtime = useRuntime();
  const { send } = runtime;
  const { c } = useTheme();
  const [read, retry] = useKeyedRead(name === null ? null : scope, load);
  const skill = read.status === "ready" ? read.value : null;
  const { drafts, keep } = changes;
  const [draft, setDraft] = useState<Draft | null>(
    () => drafts.get(name) ?? (name === null ? blank : null),
  );
  const base = draft?.base ?? blank;
  const dirty =
    draft &&
    (draft.name !== base.name ||
      draft.description !== base.description ||
      draft.text !== base.text);
  useLayoutEffect(() => keep(name, dirty ? draft : null), [keep, name, draft, dirty]);
  const close = () => {
    if (drafts.get(name) === draft) keep(name, null);
    onClose();
  };
  const leave = () => {
    if (changes.busy) return;
    if (!dirty) return close();
    confirmDiscard("Your changes to this skill haven't been saved.", close);
  };
  useImperativeHandle(back, () => leave);
  const clean = (text: string) => profileWords({ text, cut: false }, runtime);
  const masked =
    skill && (clean(skill.description) !== skill.description || clean(skill.text) !== skill.text);
  const gone = name !== null && !reason && !changes.held && !own.some((each) => each.name === name);
  const editable = !reason && !gone && !masked && (name === null || skill?.editable);
  const another =
    skill?.made !== undefined && draft?.base?.made !== undefined && skill.made !== draft.base.made;
  const changed =
    skill && draft?.base && (skill.made !== draft.base.made || skill.hash !== draft.base.hash);
  // A Save whose answer was lost: the skill says what was typed, so there is nothing left to save.
  // The engine trims around both as it writes them.
  const settled =
    !changes.busy &&
    changed &&
    !another &&
    dirty &&
    skill.description.trim() === draft.description.trim() &&
    skill.text.trimEnd() === draft.text.trimEnd();
  const { clear } = changes;
  useLayoutEffect(() => {
    if (!settled) return;
    setDraft(null);
    clear();
    AccessibilityInfo.announceForAccessibility("Skill saved");
  }, [settled, clear]);
  const when = skill?.description || (changed ? "" : description);
  const problem = gone
    ? W.gone(clean(name))
    : name !== null && read.status === "error"
      ? refusalWords(read.error, runtime.redactExcerpt)
      : changes.failure;
  const title = clean(name ?? "");
  const version = skill && {
    name: skill.name,
    hash: skill.hash,
    ...(skill.made !== undefined && { made: skill.made }),
  };
  const remove = () => {
    if (!version || changes.held || reason || gone) return;
    void changes.run(async (stamp) => {
      const { archived, keptOther } = await send({
        type: "removeBotSkill",
        botId,
        ...version,
        stamp,
      });
      close();
      return { archived, text: keptOther ? W.keptOther(title) : W.removed(title, bot) };
    });
  };
  const fieldName = draft?.name.trim() ?? "";
  const invalid = name === null ? skillNameError(fieldName, own) : null;
  const tooBig = draft && utf8Length(draft.text) > MAX_SKILL_FILE_BYTES;
  const ready =
    editable &&
    dirty &&
    !changes.held &&
    !tooBig &&
    !invalid &&
    (name !== null || (fieldName !== "" && draft.description.trim() !== ""));
  const save = () => {
    if (!ready || !draft) return;
    const { description, text } = draft;
    void changes.run(async (stamp) => {
      if (version)
        await send({ type: "saveBotSkill", botId, ...version, description, text, stamp });
      else
        await send({
          type: "addBotSkill",
          botId,
          name: fieldName,
          description: description.trim(),
          text,
          stamp,
        });
      AccessibilityInfo.announceForAccessibility(version ? "Skill saved" : W.added(fieldName));
      close();
    });
  };
  const field = (
    key: "name" | "description" | "text",
    label: string,
    placeholder?: string,
    maxLength?: number,
  ) =>
    draft && (
      <>
        <Txt weight="medium">{label}</Txt>
        <TextInput
          accessibilityLabel={label}
          testID={`skill-${key}`}
          value={draft[key]}
          editable={!!editable && !changes.held}
          autoCapitalize={key === "name" ? "none" : "sentences"}
          autoCorrect={key !== "name"}
          multiline={key === "text"}
          placeholder={placeholder}
          placeholderTextColor={c["text-faint"]}
          maxLength={maxLength}
          onChangeText={(value) => {
            setDraft((was) => was && { ...was, [key]: value });
            changes.clear();
          }}
          style={{
            minHeight: key === "text" ? 132 : TOUCH.taskRow,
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
  const target = { minHeight: TOUCH.taskRow };
  return (
    <>
      {reason && <Txt color="text-muted">{reason}</Txt>}
      {problem && (
        <Txt accessibilityRole="alert" color="danger">
          {problem}
        </Txt>
      )}
      {name !== null && !reason && read.status === "loading" && (
        <Txt color="text-muted">Loading skill…</Txt>
      )}
      {name !== null && read.status === "error" && !gone && (
        <Button label={W.again} onPress={retry} style={target} />
      )}
      {skill && !skill.editable && <Txt color="text-muted">{W.botOnly(bot, agent)}</Txt>}
      {masked && (
        <Txt color="text-muted">
          Part of this skill is hidden on this phone, so you can't edit it here.
        </Txt>
      )}
      {changed && <Txt accessibilityRole="alert">{another ? W.anotherSince : W.changedSince}</Txt>}
      {skill && (!draft || changed) && (
        <>
          {when !== "" && (
            <>
              <Txt weight="strong" accessibilityRole="header">
                Use when…
              </Txt>
              <Txt selectable>{clean(when)}</Txt>
            </>
          )}
          <Txt weight="strong" accessibilityRole="header">
            {W.instructions}
          </Txt>
          <Txt selectable testID="profile-document">
            {clean(skill.text)}
          </Txt>
        </>
      )}
      {draft ? (
        <>
          {changed && editable && <Txt color="text-muted">{W.overIt}</Txt>}
          {name === null && field("name", W.name, W.nameHint, SKILL_NAME_MAX)}
          {invalid && (
            <Txt accessibilityRole="alert" color="danger">
              {clean(invalid)}
            </Txt>
          )}
          {field("description", W.description, W.whenHint, MAX_SKILL_DESCRIPTION_CHARS)}
          {field("text", W.instructions)}
          {tooBig && (
            <Txt accessibilityRole="alert" color="danger">
              The skill is too large to save.
            </Txt>
          )}
          <Button
            label={name === null ? W.add : W.save}
            testID="skill-save"
            variant="primary"
            disabled={!ready}
            onPress={save}
            style={target}
          />
          <Button label={W.cancel} disabled={changes.busy} onPress={leave} style={target} />
        </>
      ) : (
        skill &&
        !reason &&
        !gone && (
          <>
            {editable && (
              <Button
                label={W.edit}
                testID="skill-edit"
                disabled={changes.held}
                onPress={() => setDraft({ ...skill, base: skill })}
                style={target}
              />
            )}
            <Button
              label={W.remove}
              labelColor="danger"
              testID="skill-remove"
              disabled={changes.held}
              onPress={remove}
              style={target}
            />
          </>
        )
      )}
    </>
  );
}
