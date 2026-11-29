import { Fragment } from "react";

/** Text with *asterisks* set in italics. */
export function Rich({ children }: { children: string }) {
  return children.split("*").map((part, i) => (i % 2 ? <em key={i}>{part}</em> : <Fragment key={i}>{part}</Fragment>));
}

/** Fills {named} gaps of a sentence. */
export const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ""));
