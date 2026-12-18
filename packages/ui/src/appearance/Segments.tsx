import { useRef, type KeyboardEvent, type ReactNode } from "react";

/** Choices side by side, one of them on: arrows move between them, as in any radio group. */
export function Segments<T extends string>({
  label,
  choices,
  value,
  onChoose,
  className,
}: {
  label: string;
  choices: ReadonlyArray<{ id: T; name: string; mark?: ReactNode }>;
  value: T;
  onChoose: (id: T) => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (event: KeyboardEvent) => {
    const at = choices.findIndex((choice) => choice.id === value);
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
          // With none chosen yet, the first is where the keyboard enters.
          tabIndex={
            choice.id === value || (index === 0 && !choices.some((each) => each.id === value))
              ? 0
              : -1
          }
          onClick={() => onChoose(choice.id)}
        >
          {choice.mark}
          <span aria-hidden="true">{choice.name}</span>
        </button>
      ))}
    </div>
  );
}
