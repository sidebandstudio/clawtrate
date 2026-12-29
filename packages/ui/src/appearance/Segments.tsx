import { useRef, type KeyboardEvent, type ReactNode } from "react";

/** Choices side by side, one of them on: arrows move between them, as in any radio group. */
export function Segments<T extends string>({
  label,
  choices,
  value,
  onChoose,
  className,
  disabled,
}: {
  label: string;
  choices: ReadonlyArray<{ id: T; name: string; mark?: ReactNode; off?: boolean }>;
  /** Null while none is chosen. A choice that is `off` is shown, and can't be. */
  value: T | null;
  onChoose: (id: T) => void;
  className?: string;
  /** Shown as chosen, and not to be changed. */
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Tab enters on the chosen one. With none chosen, or that one off, on the first that can be.
  const on = choices.findIndex((choice) => choice.id === value);
  const at =
    on !== -1 && !choices[on]!.off
      ? on
      : Math.max(
          0,
          choices.findIndex((choice) => !choice.off),
        );
  const onKey = (event: KeyboardEvent) => {
    const last = choices.length - 1;
    const to = {
      ArrowRight: at === last ? 0 : at + 1,
      ArrowDown: at === last ? 0 : at + 1,
      ArrowLeft: at === 0 ? last : at - 1,
      ArrowUp: at === 0 ? last : at - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    if (choices[to]!.off) return;
    onChoose(choices[to]!.id);
    ref.current?.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus();
  };
  return (
    <div
      className={className ? `ap-segments ${className}` : "ap-segments"}
      role="radiogroup"
      aria-label={label}
      ref={ref}
      onKeyDown={onKey}
    >
      {choices.map((choice, index) => (
        <button
          key={choice.id}
          type="button"
          role="radio"
          aria-checked={choice.id === value}
          aria-label={choice.name}
          tabIndex={index === at ? 0 : -1}
          disabled={disabled || choice.off}
          data-off={choice.off || undefined}
          onClick={() => onChoose(choice.id)}
        >
          {choice.mark}
          <span aria-hidden="true">{choice.name}</span>
        </button>
      ))}
    </div>
  );
}
