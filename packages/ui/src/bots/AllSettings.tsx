// Settings › OpenClaw › All OpenClaw settings (docs/design/gateway-settings.md section 5): every
// setting the gateway's schema names, found by search and grouped by the schema's groups, each
// with its label, OpenClaw's help and key behind an "i", "Restarts OpenClaw" where it does, and
// what may be shown of its value. A control is offered only for a switch or a closed choice core
// offers one for (`changeRefusal`): a choice opens the schema's own options, and only choosing one
// changes the setting. A change that restarts OpenClaw waits in the section's foot. Every other
// setting offers nothing: a boolean, a number or a choice shows its value, anything else only
// "Set" or "Not set". A press goes only to the connection its rows were read on.

import {
  choiceWords,
  rangeWords,
  MAX_INDEXED_SETTINGS,
  pressOf,
  SEARCH_FAILED,
  settingProblem,
  type ConnectionState,
  type HostInfo,
  type SettingRow,
  type SettingsSearch,
  type SettingsStamp,
  type SettingValue,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { AdminBar, Select } from "./parts.tsx";
import { settingValueWords } from "./SettingsFoot.tsx";

/** The part's name, as its tab says it. */
export const ALL_SETTINGS_NAME = "All OpenClaw settings";

/** How long typing rests before the search is asked. */
const SEARCH_REST_MS = 200;

/** What a row shows where it offers nothing: its value, or only whether it is set. */
export function rowValueWords(row: SettingRow): string {
  if (row.secret || row.value === undefined) return row.set ? "Set" : "Not set";
  return settingValueWords(row.value, row.set);
}

export function SettingRowView({
  row,
  admin,
  waiting,
  problem,
  onChange,
}: {
  row: SettingRow;
  admin: boolean;
  /** The value waiting to be saved for this setting, if one is. */
  waiting: { value: SettingValue } | null;
  problem: string | null;
  onChange: (row: SettingRow, value: SettingValue) => void;
}) {
  const id = `all-${row.path.replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const name = row.label ?? row.path;
  const value = waiting ? waiting.value : row.value;
  const disabled = !admin;
  let control: ReactNode;
  if (row.offered && row.kind === "switch") {
    const on = value === true;
    control = (
      <button
        type="button"
        className="b-switch"
        role="switch"
        aria-checked={on}
        aria-labelledby={`${id}-label`}
        disabled={disabled}
        data-testid={`${id}-control`}
        onClick={() => onChange(row, !on)}
      />
    );
  } else if (row.offered && row.kind === "number") {
    control = (
      <NumberField
        id={id}
        row={row}
        value={typeof value === "number" ? value : null}
        disabled={disabled}
        onChange={onChange}
      />
    );
  } else if (row.offered && row.kind === "choice") {
    // A button that opens the schema's own options: arrow keys only move through them, and the
    // setting changes only when one is chosen.
    const choices = row.check.choices ?? [];
    const current = choices.find((each) => each === value);
    control = (
      <Select
        label={name}
        labelShown={false}
        value={current === undefined ? "" : String(current)}
        none={row.set ? "Set" : "Not set"}
        choices={choices.map((each) => ({ value: String(each), label: choiceWords(each) }))}
        onChoose={(chosen) => {
          const choice = choices.find((each) => String(each) === chosen);
          if (choice !== undefined && choice !== current) onChange(row, choice);
        }}
        disabled={disabled}
        testId={`${id}-control`}
      />
    );
  } else {
    control = (
      <span className="b-all-value" data-testid={`${id}-value`}>
        {rowValueWords(row)}
      </span>
    );
  }
  return (
    <li className="b-all-row" data-testid="all-setting">
      <div className="b-all-main">
        <span className="b-all-name">
          <span id={`${id}-label`}>{name}</span>
          <InfoTip id={`${id}-note`} about={name} />
          {row.reload === "restart" && <span className="b-all-tag">Restarts OpenClaw</span>}
        </span>
        {waiting && <span className="b-all-waiting">Waiting to be saved</span>}
        {row.owner && <span className="b-hint">Changed in {row.owner}</span>}
        {problem && (
          <p className="b-all-problem" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="b-all-control">{control}</div>
      <InfoCard id={`${id}-note`}>
        {row.help && <span className="b-all-help">{row.help}</span>}
        <span className="b-all-key">{row.path}</span>
      </InfoCard>
    </li>
  );
}

/** A typed number the field takes: digits with an optional sign and decimals; else not a number. */
const numberOf = (text: string): number =>
  /^-?\d+(?:\.\d+)?$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;

/**
 * A number's field: the current number, and Set beside it once the field differs. Typing sends
 * nothing; Enter or Set sends; Escape, or leaving the field without either, puts the shown number
 * back, and so does a read that shows the setting with another value. The schema's range is said
 * beside it.
 */
function NumberField({
  id,
  row,
  value,
  disabled,
  onChange,
}: {
  id: string;
  row: SettingRow;
  value: number | null;
  disabled: boolean;
  onChange: (row: SettingRow, value: SettingValue) => void;
}) {
  const shown = value === null ? "" : String(value);
  const [draft, setDraft] = useState<string | null>(null);
  // A draft is typed over the value its row was read with, and Enter or Set sends it as typed over
  // the row's newest read (#1485): when a read shows another value, the draft goes.
  const read = `${String(row.set)} ${String(row.value)}`;
  const [draftOver, setDraftOver] = useState(read);
  if (draftOver !== read) {
    setDraftOver(read);
    setDraft(null);
  }
  const text = draft ?? shown;
  const changed = draft !== null && draft !== shown;
  const range = rangeWords(row.check);
  const send = () => {
    if (!changed) return;
    setDraft(null);
    onChange(row, numberOf(text));
  };
  return (
    <span className="b-all-number">
      {range && (
        <span className="b-all-range" id={`${id}-range`}>
          {range}
        </span>
      )}
      <input
        type="text"
        inputMode="decimal"
        className="input"
        aria-labelledby={`${id}-label`}
        aria-describedby={range ? `${id}-range` : undefined}
        placeholder={row.set ? "Set" : "Not set"}
        value={text}
        disabled={disabled}
        data-testid={`${id}-control`}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            send();
          } else if (event.key === "Escape" && draft !== null) {
            event.preventDefault();
            event.stopPropagation();
            setDraft(null);
          }
        }}
        onBlur={() => setDraft(null)}
      />
      {changed && (
        <button
          type="button"
          className="button"
          data-size="sm"
          data-testid={`${id}-set`}
          // Pressing Set keeps the field's focus, so leaving the field doesn't put the number back first.
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={send}
        >
          Set
        </button>
      )}
    </span>
  );
}

/** The part: its search, its groups, and their settings. */
export function useAllSettingsPart({
  connection,
  info,
  announce,
  active = true,
}: {
  connection: ConnectionState;
  info: HostInfo;
  announce: (text: string) => void;
  /** The part is the one shown: only then is the gateway asked. */
  active?: boolean;
}): { body: ReactNode; foot: ReactNode } {
  const bridge = useBridge();
  const settings = useClawtrateState().gatewaySettings;
  const admin = connection.canAdmin && !info.readOnly;
  const [query, setQuery] = useState("");
  const shown = shownStamp(connection);
  const hello = connection.hello;
  // What was read is kept with the connection it was read on, and shown only while that is still
  // the one here and the tab is shown: on a new connection, another gateway and when the tab is
  // left, the rows and each row's error line are dropped, and an answer still on its way is too.
  const readKey = `${String(active)}|${hello}|${connection.gatewayId ?? ""}|${connection.status}`;
  const keyNow = useRef(readKey);
  const [foundAt, setFound] = useState<{ key: string; answer: SettingsSearch } | null>(null);
  const [failedAt, setFailed] = useState<string | null>(null);
  const [problemsAt, setProblemsAt] = useState<{ key: string; byPath: Record<string, string> }>({
    key: readKey,
    byPath: {},
  });
  const found = foundAt?.key === readKey ? foundAt.answer : null;
  const failed = failedAt === readKey ? SEARCH_FAILED : null;
  const problems = problemsAt.key === readKey ? problemsAt.byPath : {};
  const setProblems = (change: (current: Record<string, string>) => Record<string, string>) =>
    setProblemsAt((current) => ({
      key: readKey,
      byPath: change(current.key === readKey ? current.byPath : {}),
    }));
  const asked = useRef(0);
  const saved = settings?.save?.status === "saved" ? settings.save.at : null;

  const stamp = async () => ({ ...(await screenStamp(bridge, shown)), hello });
  const search = async (text: string) => {
    const mine = (asked.current += 1);
    try {
      const answer = await bridge.invoke({
        type: "searchGatewaySettings",
        query: text,
        stamp: await stamp(),
      });
      if (mine !== asked.current) return;
      setFound({ key: readKey, answer });
      setFailed(null);
    } catch {
      if (mine !== asked.current) return;
      // One fixed sentence: nothing of the error reaches the screen.
      setFailed(readKey);
    }
  };
  // An answer asked for on the connection before is let go when it lands.
  useEffect(() => {
    keyNow.current = readKey;
    asked.current += 1;
  }, [readKey]);
  // Asked again as the person types, on a new connection, and once a write has read back.
  useEffect(() => {
    if (!active || connection.status !== "connected") return;
    const timer = setTimeout(() => void search(query), SEARCH_REST_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, query, hello, connection.status, saved]);

  /** A press on a row, sent with the stamp of the answer the row came in. */
  const change = async (row: SettingRow, value: SettingValue, readOn: SettingsStamp) => {
    const problem = settingProblem(row, value);
    if (problem) {
      setProblems((current) => ({ ...current, [row.path]: problem }));
      return;
    }
    setProblems(({ [row.path]: _, ...rest }) => rest);
    const asking = readKey;
    try {
      const outcome = await bridge.invoke(pressOf(row, value, readOn));
      // Said as done only when a read showed it, or when it waits; the foot's line says the rest.
      if (outcome === "applied" || outcome === "staged")
        announce(
          `${row.label ?? row.path}: ${settingValueWords(value)}${outcome === "staged" ? ", waiting to be saved" : ""}`,
        );
      if (asking === keyNow.current) void search(query);
    } catch (error) {
      // A line for a row read on another connection is not kept.
      if (asking !== keyNow.current) return;
      const said = error instanceof Error ? error.message : String(error);
      setProblems((current) => ({ ...current, [row.path]: said }));
    }
  };

  const staged = settings?.staged ?? [];
  const waitingFor = (path: string) => {
    const edit = staged.find((each) => each.path === path);
    return edit ? { value: edit.value } : null;
  };
  const issueFor = (path: string) => staged.find((each) => each.path === path)?.issue ?? null;

  const groups = found?.groups ?? [];
  const body = (
    <div className="b-all" data-testid="all-settings">
      {!admin && (
        <p className="b-hint" data-testid="all-read-only">
          This device can see OpenClaw's settings but not change them.
        </p>
      )}
      <label className="b-all-search">
        <span className="visually-hidden">Search OpenClaw's settings</span>
        <input
          type="search"
          className="input"
          placeholder="Search OpenClaw's settings"
          value={query}
          maxLength={80}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {failed && (
        <p className="b-hint" role="status">
          {failed}
        </p>
      )}
      {found === null && !failed && <p className="b-hint">Reading OpenClaw's settings…</p>}
      {found !== null && found.matched === 0 && (
        <p className="b-hint" role="status">
          No setting matches “{query.trim()}”.
        </p>
      )}
      {groups.map((group) => {
        const rows = found!.rows.filter((row) => row.group === group.group);
        if (rows.length === 0) return null;
        return (
          <section key={group.group} className="b-all-group" aria-label={group.group}>
            <h4 className="b-group">
              {group.group} · {group.matched} of {group.total}{" "}
              {group.total === 1 ? "setting" : "settings"}
            </h4>
            <ul className="b-all-rows">
              {rows.map((row) => (
                <SettingRowView
                  key={row.path}
                  row={row}
                  admin={admin}
                  waiting={waitingFor(row.path)}
                  problem={problems[row.path] ?? issueFor(row.path)}
                  onChange={(each, value) => void change(each, value, found!.stamp)}
                />
              ))}
            </ul>
          </section>
        );
      })}
      {found !== null && found.matched > found.rows.length && (
        <p className="b-hint">
          Showing {found.rows.length} of {found.matched}. Search to find the others.
        </p>
      )}
      {found?.more && (
        <p className="b-hint" data-testid="all-more">
          OpenClaw has more than {MAX_INDEXED_SETTINGS.toLocaleString("en-US")} settings. Clawtrate
          lists the first {MAX_INDEXED_SETTINGS.toLocaleString("en-US")}.
        </p>
      )}
    </div>
  );
  const foot = admin ? null : (
    <AdminBar
      connection={connection}
      info={info}
      need="Changing OpenClaw's settings needs admin access."
    />
  );
  return { body, foot };
}
