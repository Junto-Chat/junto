/** Join class names, skipping falsy ones. */
export const cn = (...c: (string | false | null | undefined)[]): string =>
  c.filter(Boolean).join(' ');
