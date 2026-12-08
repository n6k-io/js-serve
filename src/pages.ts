export class PagesError extends Error {}

const NAME = /^[A-Za-z0-9_-]+$/;

export function name(value: string, where: string): string {
  if (!NAME.test(value))
    throw new PagesError(
      `${where}: ${JSON.stringify(value)} must match ${NAME.source}`,
    );
  return value;
}
