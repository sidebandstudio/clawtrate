// Settings › OpenClaw › All OpenClaw settings (docs/design/gateway-settings.md section 5): every
// setting the gateway's schema names, found by search and grouped by the schema's groups, each
// with its label, OpenClaw's help and key behind an "i", "Restarts OpenClaw" where it does, and
// its value. A control is offered only for a switch or a choice that can hold no secret and that
// no other part of Clawtrate writes; a change that restarts OpenClaw waits in the section's foot.
// Every other setting shows its value and offers nothing; a secret shows only "Set" or "Not set".

import {
  settingProblem,
  type ConnectionState,
  type HostInfo,
  type SettingRow,
  type SettingsSearch,
  type SettingValue,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { AdminBar } from "./parts.tsx";
import { settingValueWords } from "./SettingsFoot.tsx";

/** The part's name, as its tab says it. */
export const ALL_SETTINGS_NAME = "All OpenClaw settings";

/** How long typing rests before the search is asked. */
const SEARCH_REST_MS = 200;

/** What a row shows where it offers nothing: its value, or for a secret only whether it is set. */
export function rowValueWords(row: SettingRow): string {
  if (row.secret || row.value === undefined) return row.set ? "Set" : "Not set";
  return settingValueWords(row.value, row.set);
}

/** A choice's words: the value itself, as OpenClaw names it. */
const choiceWords = (choice: string | number) => String(choice);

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
  } else if (row.offered && row.kind === "choice") {
    const choices = row.check.choices ?? [];
    const known = choices.some((each) => each === value);
    control = (
      <select
        className="input"
        aria-labelledby={`${id}-label`}
        value={known ? String(value) : ""}
        disabled={disabled}
        data-testid={`${id}-control`}
        onChange={(event) => {
          const chosen = choices.find((each) => String(each) === event.target.value);
          if (chosen !== undefined) onChange(row, chosen);
        }}
      >
        {!known && <option value="">{row.set ? "Something else" : "Not set"}</option>}
        {choices.map((each) => (
          <option key={String(each)} value={String(each)}>
            {choiceWords(each)}
          </option>
        ))}
      </select>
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
  const [found, setFound] = useState<SettingsSearch | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const asked = useRef(0);
  const shown = shownStamp(connection);
  const hello = connection.hello;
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
      setFound(answer);
      setFailed(null);
    } catch (error) {
      if (mine !== asked.current) return;
      setFailed(error instanceof Error ? error.message : String(error));
    }
  };
  // Asked again as the person types, on a new connection, and once a write has read back.
  useEffect(() => {
    if (!active || connection.status !== "connected") return;
    const timer = setTimeout(() => void search(query), SEARCH_REST_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, query, hello, connection.status, saved]);

  const change = async (row: SettingRow, value: SettingValue) => {
    const problem = settingProblem(row, value);
    if (problem) {
      setProblems((current) => ({ ...current, [row.path]: problem }));
      return;
    }
    setProblems(({ [row.path]: _, ...rest }) => rest);
    try {
      const outcome = await bridge.invoke({
        type: "changeGatewaySetting",
        path: row.path,
        value,
        shown: row.set ? { value: row.value ?? null, set: true } : { value: null, set: false },
        ...(row.label ? { label: row.label } : {}),
        stamp: await stamp(),
      });
      // Said as done only when a read showed it, or when it waits; the foot's line says the rest.
      if (outcome === "applied" || outcome === "staged")
        announce(
          `${row.label ?? row.path}: ${settingValueWords(value)}${outcome === "staged" ? ", waiting to be saved" : ""}`,
        );
      void search(query);
    } catch (error) {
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
                  onChange={(each, value) => void change(each, value)}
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
