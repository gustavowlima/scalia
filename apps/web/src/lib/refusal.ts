// The text of a refusal on screen: the cause and the fix, each ending in a period (the panel's messages do not all carry one).
export const refusalText = ({ cause, fix }: { readonly cause: string; readonly fix: string }) => {
  const end = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
  return `${end(cause)} ${end(fix)}`;
};
