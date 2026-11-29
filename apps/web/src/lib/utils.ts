import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The Doop sizes (text-small, text-body…) are font sizes; without this tailwind-merge reads them as colours and drops
// one of `text-small text-text-muted`.
const merge = extendTailwindMerge({
  extend: {
    classGroups: { "font-size": [{ text: ["label", "small", "body", "title", "display"] }] },
  },
});

export const cn = (...inputs: ClassValue[]) => merge(clsx(inputs));
