import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { secretDir } from "../paths";
import { openInstance, sql } from "../data/duckdb";
import { loadNative, type Native } from "../native";

const unsafe = /[^A-Za-z0-9_]/g;

// The scope `n6kd auth login` gives a server: its host[:port].
export function scopeOf(url: string): string {
  return new URL(url).host;
}

// `n6kd auth login` names: n6kd_login_ for refresh-token logins, n6kd_ for API keys.
function loginNames(scope: string): string[] {
  const safe = scope.replaceAll(unsafe, "_");
  return [`n6kd_login_${safe}`, `n6kd_${safe}`];
}

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

export type Login =
  | { kind: "key"; name: string; token: string }
  | ({ kind: "refresh"; name: string } & RefreshLogin);

// duckdb_secrets() gives a secret's fields as key=value pairs joined with ';'.
function fields(secret: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of secret.split(";")) {
    const at = pair.indexOf("=");
    if (at > 0) out[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return out;
}

export type RefreshLogin = {
  scope: string;
  refreshToken: string;
  tokenEndpoint: string;
  clientId: string;
};

const LOGINS = String.raw`FROM duckdb_secrets(redact := false)
  WHERE persistent AND type IN ('n6k', 'n6k_refresh') AND name LIKE 'n6kd\_%' ESCAPE '\'`;

// The persistent secrets `n6kd auth login` writes, read and written through DuckDB.
export class SavedLogins {
  constructor(
    readonly dir: string = secretDir(),
    private readonly native: () => Promise<Native> = loadNative,
  ) {}

  private async withDb<T>(
    work: (
      rows: (query: string) => Promise<Record<string, unknown>[]>,
    ) => Promise<T>,
  ): Promise<T> {
    const { extension } = await this.native();
    // Unredacted, so login() can read the tokens; this instance runs no page SQL.
    const instance = await openInstance({
      secret_directory: this.dir,
      allow_unredacted_secrets: "true",
    });
    const conn = await instance.connect();
    try {
      await conn.run(`LOAD ${sql(extension)}`);
      return await work(async (query) => {
        const reader = await conn.runAndReadAll(query);
        return reader.getRowObjectsJS();
      });
    } finally {
      conn.disconnectSync();
      instance.closeSync();
    }
  }

  // Changes whenever a login is stored, replaced or dropped, by any process; read from the files alone.
  stamp(): string {
    let files: string[];
    try {
      files = readdirSync(this.dir).filter((f) => f.startsWith("n6kd_"));
    } catch {
      return "";
    }
    return files
      .toSorted()
      .map((f) => {
        try {
          const { mtimeMs, size } = statSync(path.join(this.dir, f));
          return `${f}:${mtimeMs}:${size}`;
        } catch {
          return "";
        }
      })
      .join("\n");
  }

  names(): Promise<string[]> {
    return this.withDb(async (rows) => {
      const found = await rows(`SELECT name ${LOGINS} ORDER BY name`);
      return found.map((r) => String(r.name));
    });
  }

  // The login `n6kd auth login` would use for scope: a refresh-token login first, then an API key.
  login(scope: string): Promise<Login | undefined> {
    return this.withDb(async (rows) => {
      const found = await rows(
        `SELECT name, secret_string ${LOGINS} ORDER BY name`,
      );
      for (const name of loginNames(scope)) {
        const row = found.find((r) => r.name === name);
        if (!row) continue;
        const f = fields(String(row.secret_string));
        if (f.type === "n6k" && f.token)
          return { kind: "key", name, token: f.token };
        if (
          f.type === "n6k_refresh" &&
          f.refresh_token &&
          f.token_endpoint &&
          f.client_id
        )
          return {
            kind: "refresh",
            name,
            scope,
            refreshToken: f.refresh_token,
            tokenEndpoint: f.token_endpoint,
            clientId: f.client_id,
          };
      }
      return;
    });
  }

  async has(scope: string): Promise<boolean> {
    const names = new Set(await this.names());
    return loginNames(scope).some((n) => names.has(n));
  }

  async save(login: RefreshLogin): Promise<string> {
    const [name] = loginNames(login.scope);
    await this.withDb((rows) =>
      rows(
        `CREATE OR REPLACE PERSISTENT SECRET ${ident(name!)} (TYPE n6k_refresh, REFRESH_TOKEN ${sql(login.refreshToken)}, TOKEN_ENDPOINT ${sql(login.tokenEndpoint)}, CLIENT_ID ${sql(login.clientId)}, SCOPE ${sql(login.scope)})`,
      ),
    );
    return name!;
  }

  private async drop(names: string[]): Promise<string[]> {
    if (names.length === 0) return [];
    await this.withDb(async (rows) => {
      for (const name of names)
        await rows(`DROP PERSISTENT SECRET ${ident(name)}`);
    });
    return names;
  }

  async remove(scope: string): Promise<string[]> {
    const stored = new Set(await this.names());
    return this.drop(loginNames(scope).filter((n) => stored.has(n)));
  }

  async removeAll(): Promise<string[]> {
    return this.drop(await this.names());
  }
}
