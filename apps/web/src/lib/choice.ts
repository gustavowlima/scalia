// The value a Select, Segmented control or Tabs hands back, narrowed to the choices the screen offers. A value that is
// not one of them is undefined, and the handler ignores it. No cast: the list is the proof.
export const choiceOf = <T extends string>(
  choices: ReadonlyArray<T>,
  value: string,
): T | undefined => choices.find((choice) => choice === value);
