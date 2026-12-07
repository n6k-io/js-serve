import type { DataConnections } from "./data-connections";
import { RemoteServer, type RemoteListing } from "./remote-mcp";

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
