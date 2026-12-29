// Whether a run asked to be fast is (#6723): the one rule the engine starts runs by, and an app says a
// cost by. Nothing here reads anything.

/**
 * Whether a run of a model goes fast once that is asked for. `listed`: its agent's program has said its
 * models where the run goes, or the run goes on the engine's own computer, where one not listed never
 * is. Then it goes by what the list says of the model (`fast`). With none said on another computer it
 * goes by the program's own (`speedOption`), and is undefined where that isn't known.
 */
export function runsFast(on: {
  readonly listed: boolean;
  readonly fast: boolean | undefined;
  readonly speedOption: boolean | undefined;
}): boolean | undefined {
  return on.listed ? on.fast === true : on.speedOption;
}
