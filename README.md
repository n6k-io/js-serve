# @n6k.io/serve

Serve `.mdx` pages in the browser with live data from
[n6kd](https://github.com/n6k-io/n6kd) or pykit `n6k database`.

```sh
n6k-serve page page.mdx                                # no data
n6k-serve page page.mdx --data n6k://localhost:8080    # attached as `db`
n6k-serve page page.mdx --data nyc=n6k://localhost:8080 --data sales=n6k://localhost:7823
n6k-serve page page.mdx --data nyc:trips=n6k://localhost:8080   # server catalog `trips` as `nyc`
n6k-serve page page.mdx --data nyc=n6k://<token>@localhost:8080 # token sent to the server
n6k-serve page page.mdx --port 3000                    # default 3000
```

`n6k://host[:port][/prefix][?query]` connects to
`ws://host[:port][/prefix]/ws[?query]`; `n6ks://` uses `wss://`. A `ws://` or
`wss://` URL is used as written.

```sh

```

A token in `--data` is removed from the URL and sent as the connection token.
Frontmatter `attach:` URLs may not carry one.

Queries run in n6k-serve, on one DuckDB per page; the browser gets results, never
a data source's token. That DuckDB can read no local or HTTP/S3 files, load no
extensions and change no settings.

### Access

Only the user can open n6k-serve's pages and data. On first start it creates
`${XDG_CONFIG_HOME:-~/.config}/n6k/token`, readable by the user alone, and
refuses to start if others can read it. `page` and `pages` print a start URL
carrying it (`http://127.0.0.1:3000/?token=…`); opening it sets a cookie for
that server and drops the token from the address bar. Delete the file to
revoke every session.

### Sign-in

A source without a token whose server publishes
`/.well-known/oauth-protected-resource` needs a sign-in. Until every such
source is signed in to, the page is replaced by a sign-in page with one button
per server (OAuth authorization code with PKCE); after the login the browser
returns to the page. In the MCP panel the host is asked to open the login, and
the page loads once it completes. Sources whose server publishes no metadata
connect without a token.

The issuer redirects to `/_n6k/callback` on the server the page is served
from (`page` on its own port, `pages` on 54761). Register
`http://127.0.0.1/_n6k/callback` without a port on the client the server
names, if the issuer accepts any loopback port (RFC 8252 §7.3; Keycloak and
Entra ID do); otherwise register `http://127.0.0.1:<port>/_n6k/callback` for
each port used. The refresh token is stored as the persistent
DuckDB secret `n6kd auth login` writes (`n6k_refresh`, named
`n6kd_login_<host_port>`, in `~/.duckdb/stored_secrets`), so a login made with
either is used by both, and n6k_client refreshes the token itself. A login
stored while n6k-serve runs is picked up on the next connect that needs it.

**Sign out** in the page menu drops every saved sign-in; `n6k-serve logout <url>`
or `n6kd auth logout` drops one. Pages that need one show the sign-in page again.

```sh
n6k-serve logout                      # list saved sign-ins
n6k-serve logout n6k://localhost:8080 # sign out of that server
n6k-serve logout --all                # sign out of all
```

Or in the page's frontmatter (`--data` wins for the same alias):

```yaml
---
attach:
  nyc: n6k://localhost:8080
  rides: { path: n6k://localhost:8080, catalog: trips }
---
<Metric label="Trips" query="SELECT count(*) FROM nyc.trips" />
```

The server catalog defaults to the alias: `nyc=n6k://…` attaches the server's
`nyc` catalog as `nyc`, and `nyc:trips=n6k://…` (or `catalog: trips`) attaches
`trips` as `nyc`. A bare URL attaches the server's `db` catalog. Entries whose
path is not a URL are app paths and are ignored by n6k-serve.

Every `@n6k.io/ui` component and control is available in the page without an
import. Pages are rendered with [safe-mdx](https://github.com/holocron-hq/safe-mdx):
`import` is refused, expressions are interpreted rather than run, and markup
that carries script (`<script>`, `dangerouslySetInnerHTML`, `srcDoc`,
`javascript:` URLs) is refused. Controls are declared with directives, e.g.
`::Slider[n]{label="N" min=1 max=10 default=5}`, and read as `{n}`. The page
reloads when the file is saved.

## Layout

Pages render inside a layout component, set with `--layout`. See
[docs/layout.md](docs/layout.md).

## MCP

```sh
claude mcp add n6k-serve -- bunx @n6k.io/serve mcp
claude mcp add n6k-serve -- bunx @n6k.io/serve mcp --port 4000
```

Every `mcp` process, from any host or chat, uses one shared page server. The
first one starts it and records its port in `${XDG_STATE_HOME:-~/.local/state}/n6k/mcp/server.lock`; the
others find it there. It shuts down 30 s after the last `mcp` process exits.
`set_page` gives each new page a random id (`page: <id>` replaces that page).
Pages are stored in `${XDG_DATA_HOME:-~/.local/share}/n6k/mcp/pages/<id>.mdx` and persist across restarts;
every page reads the aliases attached with `attach`. Pages are served at `/<id>/` with CORS `*`;
each page URL a tool returns carries a token that opens that page alone, for 24 h.
In hosts that support MCP Apps, `set_page` and `show_page` show the page in
the side panel. `--no-app` leaves out the panel (no `ui://` resource, no
`show_page`; `set_page` returns the URL); `--app` keeps it whatever the host
reports. Without either, the host's `initialize` capabilities decide. `--port` (default `54761`; `0` for random), `--host` and `--no-ssr` apply
only when the process starts the page server. An `mcp` process exits when
stdin closes.
