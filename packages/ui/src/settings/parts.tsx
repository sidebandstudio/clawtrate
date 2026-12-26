// The parts every Settings page is made of: the page's column, its title row and the action at its
// end, a group under a heading, a card, and the rows on a card. They hold structure, names for
// VoiceOver, focus and hover; what a row does is the page's.

import {
  createContext,
  useContext,
  useId,
  type ComponentProps,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { LogoShapes } from "../AgentLogo.tsx";
import { engineAgentLogo } from "../agent-logos.ts";
import codexColor from "../assets/codex-color.svg";
import { atStart } from "../format.ts";
import { BackIcon, CheckIcon, ChevronIcon } from "../icons.tsx";
import "../bots/bots.css";
import "./parts.css";

/**
 * Where a page's action goes: the end of the title row. The frame gives the element; null while it
 * is not there yet. Undefined (no frame) puts the action at the top of the page instead.
 */
export const PageActionSlot = createContext<HTMLElement | null | undefined>(undefined);

/** The page's heading, for a sheet whose own button may go with it (`Dialog`'s `fallbackFocus`). */
export const PAGE_TITLE: RefObject<HTMLElement | null> = {
  get current() {
    return document.querySelector<HTMLElement>("#b-section-title");
  },
};

/**
 * The way back of the engine's pages, `TitleRow`'s `back`: "‹ Computers", above the title. `name` is
 * the page it leads to; a computer's as `homeInside` names it. One too long for its line is cut.
 */
export function BackTo({
  name,
  label = `Back to ${name}`,
  ...button
}: {
  name: string;
  label?: string;
  "data-b"?: string;
} & Pick<ComponentProps<"button">, "onClick" | "disabled">) {
  return (
    <button
      type="button"
      className="icon-button b-back"
      data-variant="quiet"
      aria-label={label}
      title={label}
      {...button}
    >
      <BackIcon />
      <span>{atStart(name)}</span>
    </button>
  );
}

/**
 * The title row: the way back above it, the page's mark and title, what the frame puts beside it,
 * and the page's actions at its end.
 */
export function TitleRow({
  back,
  mark,
  title,
  actions,
  actionRef,
  children,
}: {
  /** A `BackTo`. */
  back: ReactNode;
  mark?: ReactNode;
  title: ReactNode;
  actions?: ReactNode;
  actionRef: Ref<HTMLSpanElement>;
  children?: ReactNode;
}) {
  return (
    <header className="b-section-head sp-title-row">
      {back}
      <h3 id="b-section-title" tabIndex={-1}>
        {mark && (
          <span className="sp-title-mark" aria-hidden="true">
            {mark}
          </span>
        )}
        {title}
      </h3>
      {children}
      {actions && <span className="sp-title-action">{actions}</span>}
      <span className="sp-title-action" ref={actionRef} />
    </header>
  );
}

/** A page's column. A wide page (charts, tables) takes a wider column than the rest. */
export function SettingsPage({
  wide = false,
  children,
}: {
  wide?: boolean | undefined;
  children: ReactNode;
}) {
  return (
    <div className="sp-page" data-width={wide ? "wide" : undefined}>
      {children}
    </div>
  );
}

/** The page's one action, at the end of its title row: a button, or a few side by side. */
export function PageAction({ children }: { children: ReactNode }) {
  const slot = useContext(PageActionSlot);
  if (slot === undefined) return <div className="sp-title-action">{children}</div>;
  return slot ? createPortal(children, slot) : null;
}

/**
 * A group: a small heading, what it holds (usually one card), and at most one grey sentence under
 * it. A group with a heading is a named group. A card of one row that carries its own name needs
 * no heading.
 */
export function SettingsGroup({
  heading,
  headingRef,
  action,
  foot,
  children,
}: {
  heading?: ReactNode;
  /** The heading, where the keyboard may be put once what it was on in the group has gone. */
  headingRef?: Ref<HTMLHeadingElement> | undefined;
  /** A small control at the heading's right end. */
  action?: ReactNode;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const named = heading !== undefined && heading !== null;
  return (
    <div
      className="sp-group"
      role={named ? "group" : undefined}
      aria-labelledby={named ? `${id}-heading` : undefined}
    >
      {named && (
        <div className="sp-group-head">
          <h4 id={`${id}-heading`} ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
            {heading}
          </h4>
          {action}
        </div>
      )}
      {children}
      {foot && <p className="sp-group-foot">{foot}</p>}
    </div>
  );
}

/** A card of rows, a line between each two. */
export function SettingsCard({
  children,
  testId,
}: {
  children: ReactNode;
  testId?: string | undefined;
}) {
  return (
    <div className="sp-card" data-testid={testId}>
      {children}
    </div>
  );
}

type RowLook = {
  /** The row's mark: a line icon, or a picture on a tile (`tile`): a logo, a computer. */
  icon?: ReactNode;
  tile?: boolean | undefined;
  /** In place of `icon`: an agent program (a bot's agent, an account's provider), on its tile. */
  agent?: string | undefined;
  title: ReactNode;
  /** At most one grey line under the title. */
  line?: ReactNode;
  /** Beside the title, outside its name: an "i" with its card. */
  info?: ReactNode;
  testId?: string | undefined;
};

/**
 * An agent program's own logo on a tile, Codex's in its colours; nothing for a program without one.
 * It stands beside the program's name, so it adds nothing a screen reader says.
 */
export function AgentTile({ agent }: { agent: string }) {
  const logo = engineAgentLogo(agent);
  if (!logo) return null;
  return (
    <span className="sp-icon" data-tile="" data-logo={logo} aria-hidden="true">
      {logo === "codex" ? (
        <img src={codexColor} alt="" draggable={false} />
      ) : (
        <LogoShapes logo={logo} />
      )}
    </span>
  );
}

function RowIcon({ icon, tile, agent }: Pick<RowLook, "icon" | "tile" | "agent">) {
  if (agent !== undefined) return <AgentTile agent={agent} />;
  if (!icon) return null;
  return (
    <span className="sp-icon" data-tile={tile ? "" : undefined} aria-hidden="true">
      {icon}
    </span>
  );
}

function RowWords({
  id,
  title,
  line,
  info,
}: Pick<RowLook, "title" | "line" | "info"> & { id: string }) {
  return (
    <span className="sp-words">
      <span className="sp-title">
        <span id={`${id}-title`}>{title}</span>
        {info}
      </span>
      {line && (
        <span className="sp-line" id={`${id}-line`}>
          {line}
        </span>
      )}
    </span>
  );
}

/**
 * A row: its mark, a title and at most one grey line, and its value or control at the right end.
 * `children` is that value or control; one that needs its own name gets it from `titleId`.
 */
export function SettingsRow({
  icon,
  tile,
  agent,
  title,
  line,
  info,
  testId,
  beside,
  children,
}: RowLook & {
  /** A small choice before the control; under the row's words where the column is narrow. */
  beside?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="sp-row" data-testid={testId}>
      <RowIcon icon={icon} tile={tile} agent={agent} />
      <RowWords id={id} title={title} line={line} info={info} />
      {beside && <span className="sp-beside">{beside}</span>}
      {children !== undefined && children !== null && <span className="sp-value">{children}</span>}
    </div>
  );
}

/**
 * A row that opens a page or a sheet: the whole row is the button, named by its title and value,
 * described by its line, and it ends in a chevron.
 */
export function SettingsOpenRow({
  icon,
  tile,
  agent,
  title,
  line,
  value,
  onOpen,
  off = false,
  testId,
  page,
}: Omit<RowLook, "info"> & {
  value?: ReactNode;
  onOpen: () => void;
  /** It opens nothing for now, and keeps the keyboard if it had it. */
  off?: boolean;
  /** What it opens, for the frame to put focus back on this row on the way back. */
  page?: string | undefined;
}) {
  const id = useId();
  return (
    <button
      type="button"
      className="sp-row"
      data-open=""
      data-page={page}
      data-testid={testId}
      aria-labelledby={value ? `${id}-title ${id}-value` : `${id}-title`}
      aria-describedby={line ? `${id}-line` : undefined}
      aria-disabled={off || undefined}
      onClick={off ? undefined : onOpen}
    >
      <RowIcon icon={icon} tile={tile} agent={agent} />
      <RowWords id={id} title={title} line={line} />
      {value && (
        <span className="sp-value" id={`${id}-value`}>
          {value}
        </span>
      )}
      <ChevronIcon className="sp-chevron" />
    </button>
  );
}

/** A row to pick from a list: the whole row is the button, and the one in use ends in a check. */
export function SettingsChoiceRow({
  icon,
  title,
  line,
  chosen,
  onChoose,
  testId,
}: Pick<RowLook, "icon" | "title" | "line" | "testId"> & {
  chosen: boolean;
  onChoose: () => void;
}) {
  const id = useId();
  return (
    <button
      type="button"
      className="sp-row"
      aria-pressed={chosen}
      data-testid={testId}
      aria-labelledby={`${id}-title`}
      aria-describedby={line ? `${id}-line` : undefined}
      onClick={onChoose}
    >
      <RowIcon icon={icon} />
      <RowWords id={id} title={title} line={line} />
      {chosen && <CheckIcon className="sp-check" />}
    </button>
  );
}

/** A row with a switch at its right end, named by the row's title and described by its line. */
export function SettingsSwitchRow({
  icon,
  tile,
  agent,
  title,
  line,
  info,
  testId,
  on,
  onToggle,
  disabled = false,
  busy = false,
  describedBy,
  beside,
  switchRef,
}: RowLook & {
  /** A small choice before the switch; under the row's words where the column is narrow. */
  beside?: ReactNode;
  on: boolean;
  onToggle: () => void;
  disabled?: boolean | undefined;
  busy?: boolean | undefined;
  /** More that describes the switch, such as its "i" card's id. */
  describedBy?: string | undefined;
  /** The switch, where the keyboard may be put once what it was on beside or under it has gone. */
  switchRef?: Ref<HTMLButtonElement> | undefined;
}) {
  const id = useId();
  const described = [line ? `${id}-line` : null, describedBy ?? null].filter(Boolean).join(" ");
  return (
    <div className="sp-row">
      <RowIcon icon={icon} tile={tile} agent={agent} />
      <RowWords id={id} title={title} line={line} info={info} />
      {beside && <span className="sp-beside">{beside}</span>}
      <button
        ref={switchRef}
        type="button"
        className="b-switch"
        role="switch"
        aria-checked={on}
        aria-busy={busy || undefined}
        aria-labelledby={`${id}-title`}
        aria-describedby={described || undefined}
        data-testid={testId}
        disabled={disabled}
        onClick={onToggle}
      />
    </div>
  );
}

/** A state that can be well or unwell, at a row's right end: a dot and words. */
export function RowState({
  tone,
  children,
}: {
  tone: "ok" | "warn" | "danger" | "off";
  children: ReactNode;
}) {
  return (
    <span className="sp-state">
      <i data-tone={tone} aria-hidden="true" />
      {children}
    </span>
  );
}
