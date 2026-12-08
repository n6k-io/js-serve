import type { DataConnections } from "./data-connections";
import { RemoteServer, type RemoteListing } from "./remote-mcp";
import { messageOf } from "./errors";

// Each server's MCP session over its n6k connection, by server name.
export class DataRemotes {
  private readonly remotes = new Map<string, RemoteServer>();

  constructor(
    private readonly conns: DataConnections,
    private readonly version: string,
  ) {}

  close(name: string): void {
    void this.remotes.get(name)?.close();
    this.remotes.delete(name);
  }

  closeAll(): void {
    for (const name of this.remotes.keys()) this.close(name);
  }

  get(name: string): RemoteServer | undefined {
    return this.remotes.get(name);
  }

  // Opened again after the connection was redialed.
  async sync(name: string): Promise<void> {
    if (!this.conns.servesMcp(name)) {
      this.close(name);
      return;
    }
    const have = this.remotes.get(name);
    if (have && !have.closed) return;
    const opened = await RemoteServer.open(
      name,
      this.conns.transport(name),
      this.version,
    );
    this.remotes.set(name, opened);
  }

  tools(name: string): string[] {
    return this.remotes.get(name)?.listing.tools.map((t) => t.name) ?? [];
  }

  listing(names: string[]): RemoteListing {
    const listing: RemoteListing = { tools: [], prompts: [], resources: [] };
    for (const name of names) {
      const remote = this.remotes.get(name);
      if (!remote) continue;
      listing.tools.push(...remote.listing.tools);
      listing.prompts.push(...remote.listing.prompts);
      listing.resources.push(...remote.listing.resources);
    }
    return listing;
  }

  // The server whose session serves a tool, prompt or resource named local.
  owner(local: string): string | undefined {
    for (const [name, { listing }] of this.remotes)
      if (
        listing.tools.some((t) => t.name === local) ||
        listing.prompts.some((p) => p.name === local) ||
        listing.resources.some((r) => r.uri === local)
      )
        return name;
    return undefined;
  }

  // Who the connection is, from the server's whoami tool; undefined without one, its error if it fails.
  async whoami(name: string): Promise<string | undefined> {
    const remote = this.remotes.get(name);
    const tool = `${name}_whoami`;
    if (!remote?.listing.tools.some((t) => t.name === tool)) return undefined;
    let who: Record<string, unknown>;
    try {
      const result = await remote.callTool(tool, {});
      const [first] = Array.isArray(result.content) ? result.content : [];
      if (first?.type !== "text") throw new Error(`${tool} returned no text`);
      who = JSON.parse(first.text);
    } catch (err) {
      return `${tool} failed: ${messageOf(err)}`;
    }
    if (who.auth === "none") return "Not signed in.";
    if (who.auth === "api_key") return "Connected with an API key.";
    const user = [who.preferred_username, who.email, who.sub].find(
      (v) => typeof v === "string" && v !== "",
    );
    return user ? `Signed in as ${String(user)}.` : "Signed in.";
  }

  // The catalog's description from its docs, if the server serves them.
  async description(server: string, catalog: string): Promise<string> {
    const docs = await this.remotes.get(server)?.catalog(server, catalog);
    return docs?.docs.description ?? "";
  }

  async catalogLine(
    server: string,
    label: string,
    catalog: string,
  ): Promise<string> {
    const docs = await this.remotes.get(server)?.catalog(server, catalog);
    const description = docs?.docs.description;
    return description ? `${label}\n  ${description}` : label;
  }
}
