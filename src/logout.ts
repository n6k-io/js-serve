import { DataArgError, toWsUrl } from "./data-args";
import { SavedLogins, scopeOf } from "./saved-logins";

export class LogoutError extends Error {}

const lines = (names: string[]) => names.map((n) => `  ${n}`);

// The same logins as `n6kd auth login`/`logout`: either signs out of either's.
export async function logout(
  server: string | undefined,
  all: boolean,
  saved: SavedLogins = new SavedLogins(),
): Promise<string[]> {
  if (all) {
    const removed = await saved.removeAll();
    if (removed.length === 0) return ["no saved sign-ins"];
    return ["signed out:", ...lines(removed)];
  }
  if (server === undefined) {
    const names = await saved.names();
    if (names.length === 0) return ["no saved sign-ins"];
    return [
      `saved sign-ins in ${saved.dir}:`,
      ...lines(names),
      "",
      "sign out with: n6k-serve logout n6k://host[:port] | --all",
    ];
  }
  let url: string;
  try {
    url = toWsUrl(server, "logout");
  } catch (err) {
    if (err instanceof DataArgError) throw new LogoutError(err.message);
    throw err;
  }
  if (!URL.canParse(url)) throw new LogoutError(`${server}: not a URL`);
  const scope = scopeOf(url);
  const removed = await saved.remove(scope);
  if (removed.length === 0)
    throw new LogoutError(`no saved sign-in for ${scope}`);
  return ["signed out:", ...lines(removed)];
}
