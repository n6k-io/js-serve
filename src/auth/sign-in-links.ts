import { randomBytes } from "node:crypto";
import { AUTH_PREFIX } from "./sign-in";

// The auth route takes no n6k-serve token, so its id must not be guessable by another local user.
export class SignInLinks {
  private readonly ids = new Map<string, string>();
  private readonly urls = new Map<string, string>();

  link(url: string, base: string): string {
    let id = this.ids.get(url);
    if (id === undefined) {
      id = randomBytes(16).toString("base64url");
      this.ids.set(url, id);
      this.urls.set(id, url);
    }
    return new URL(AUTH_PREFIX + id, base).href;
  }

  url(id: string): string {
    const url = this.urls.get(id);
    if (url === undefined) throw new Error("unknown sign-in link");
    return url;
  }
}
