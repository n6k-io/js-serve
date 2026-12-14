import path from "node:path";
import { codeOf, messageOf } from "../errors";
import { UrlError, extensionUrl, toWsUrl } from "../data/n6k-url";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

type ServerEntry = { url: string };
type AliasEntry = { server: string; catalog: string };
export type McpConfig = {
  servers: Record<string, ServerEntry>;
  aliases: Record<string, AliasEntry>;
};

class ConfigError extends Error {}

const NAME = /^[A-Za-z0-9_-]+$/;

export function checkName(kind: string, name: string): void {
  if (!NAME.test(name))
    throw new ConfigError(
      `${kind} name ${JSON.stringify(name)} must match ${NAME}`,
    );
}

function mapping(value: unknown, what: string): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value))
    throw new ConfigError(`${what} must be a mapping`);
  return Object.fromEntries(Object.entries(value));
}

function field(value: unknown, key: string, what: string): string {
  const entry = mapping(value, what);
  const found = entry[key];
  if (typeof found !== "string" || found === "")
    throw new ConfigError(`${what}: ${key} must be a non-empty string`);
  return found;
}

export function parseConfig(text: string, file: string): McpConfig {
  const at = (what: string) => `${file}: ${what}`;
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    throw new ConfigError(at(messageOf(err)));
  }
  const top = mapping(raw, at("config"));
  for (const key of Object.keys(top))
    if (key !== "servers" && key !== "aliases")
      throw new ConfigError(at(`unknown key ${key}`));
  const config: McpConfig = { servers: {}, aliases: {} };
  try {
    for (const [name, value] of Object.entries(
      mapping(top.servers, "servers"),
    )) {
      checkName("server", name);
      const url = toWsUrl(
        field(value, "url", `server ${name}`),
        `server ${name}`,
      );
      if (extensionUrl(url).includes("?"))
        throw new ConfigError(
          `server ${name}: url ${url} must not have a query`,
        );
      config.servers[name] = { url };
    }
    for (const [alias, value] of Object.entries(
      mapping(top.aliases, "aliases"),
    )) {
      checkName("alias", alias);
      const server = field(value, "server", `alias ${alias}`);
      if (!Object.hasOwn(config.servers, server))
        throw new ConfigError(`alias ${alias}: no server named ${server}`);
      config.aliases[alias] = {
        server,
        catalog: field(value, "catalog", `alias ${alias}`),
      };
    }
  } catch (err) {
    if (err instanceof ConfigError || err instanceof UrlError)
      throw new ConfigError(at(err.message));
    throw err;
  }
  return config;
}

function loadConfig(file: string): McpConfig {
  if (!existsSync(file)) return { servers: {}, aliases: {} };
  return parseConfig(readFileSync(file, "utf8"), file);
}

async function saveConfig(file: string, config: McpConfig): Promise<void> {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, stringifyYaml(config, { indent: 2 }));
  chmodSync(file, 0o600);
}

// The config, read again whenever the file changes so hand edits apply.
export class ConfigFile {
  private loaded: McpConfig | undefined;
  private loadedAt: number | undefined;

  constructor(readonly file: string) {}

  private mtime(): number | undefined {
    try {
      return statSync(this.file).mtimeMs;
    } catch (err) {
      if (codeOf(err) === "ENOENT") return undefined;
      throw err;
    }
  }

  get(): McpConfig {
    const at = this.mtime();
    if (!this.loaded || at !== this.loadedAt) {
      this.loaded = loadConfig(this.file);
      this.loadedAt = at;
    }
    return this.loaded;
  }

  // Seen by get() until the file changes; for a change not yet saved.
  hold(config: McpConfig): void {
    this.loaded = config;
  }

  async save(config: McpConfig): Promise<void> {
    await saveConfig(this.file, config);
    this.loaded = config;
    this.loadedAt = this.mtime();
  }
}
