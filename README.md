# @n6k.io/serve

Serve `.mdx` pages in the browser with live data from
[n6kd](https://github.com/n6k-io/n6kd) or pykit `n6k database`.

```sh
npx @n6k.io/serve page page.mdx
```

## Commands

```sh
n6k-serve page page.mdx      # serve one page (default port 3000)
n6k-serve pages              # serve ./pages/*.mdx
n6k-serve sql                # SQL editor
n6k-serve mcp                # MCP server
n6k-serve logout [url|--all] # drop saved sign-ins
```

## Data

```sh
n6k-serve page page.mdx --data n6k://localhost:8080             # attached as `db`
n6k-serve page page.mdx --data nyc=n6k://localhost:8080         # server catalog `nyc` as `nyc`
n6k-serve page page.mdx --data nyc:trips=n6k://localhost:8080   # server catalog `trips` as `nyc`
n6k-serve page page.mdx --data nyc=n6k://<token>@localhost:8080 # with a token
```

Or in frontmatter (`--data` wins for the same alias):

```yaml
---
attach:
  nyc: n6k://localhost:8080
  rides: { path: n6k://localhost:8080, catalog: trips }
---
```

`n6k://host[:port][/prefix]` connects to `ws://host[:port][/prefix]/ws`;
`n6ks://` uses `wss://`. `ws://` and `wss://` URLs are used as written.

## Pages

Every `@n6k.io/ui` component is available without an import. Controls are
declared with directives and read as expressions:

```mdx
::Slider[n]{label="N" min=1 max=10 default=5}

N is {n}.

<Metric label="Trips" query="SELECT count(*) FROM nyc.trips" />
```

Pages are rendered with [safe-mdx](https://github.com/holocron-hq/safe-mdx):
no `import`, no script. The page reloads on save.

## Security

- Queries run in n6k-serve, not the browser. The browser never sees a
  source's token. The query engine can't read local or remote files.
- Only you can open the pages. The start URL printed by `page`/`pages`
  carries a token from `~/.config/n6k/token`. Delete the file to revoke
  every session.
- Sources whose server publishes OAuth metadata need a sign-in. Register
  `http://127.0.0.1/_n6k/callback` as the redirect URI. The sign-in is
  shared with `n6kd auth login`.

## MCP

```sh
claude mcp add n6k-serve -- npx @n6k.io/serve mcp
```

All `mcp` processes share one page server (port `54761`). Pages persist
across restarts. In hosts that support MCP Apps, pages show in the side
panel; `--no-app` turns that off.
