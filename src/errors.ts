// The errno code (ENOENT, ESRCH, ...) of a Node error, if it has one.
export function codeOf(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err
    ? String(err.code)
    : undefined;
}

export const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);
