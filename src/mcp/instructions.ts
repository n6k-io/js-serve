export const INSTRUCTIONS = `n6k-serve renders MDX pages with live data.

Pages
- set_page(mdx) adds a page and returns its id; set_page(mdx, page=id) replaces it. get_page(id) returns its mdx; update_page(id, edits) replaces text in it, and is preferred for small changes. A \`title:\` in the frontmatter names the page. Its description says how the user sees it. Pages persist across restarts.
- Every @n6k.io/ui component and control is in scope without imports. Find them with search_components and read props with describe_components.
- Pages cannot import. Expressions are interpreted: they can use control values, \`export const\` values declared in the page, and Math, Array, String, Number, JSON and Date.
- Pages cannot define or call functions, arrow functions included.
- Call page_guide before writing a page.

Data
- Data comes from n6k servers in a shared config: list_servers, add_server and remove_server manage them; list_catalogs lists what each serves.
- attach(server, catalog, alias?) makes a catalog readable under an alias (default: the catalog name). Every page reads every alias; reference tables as \`alias.schema.table\`.
- query(sql) answers questions with rows; execute(sql) is for effects. Both run in the same DuckDB the pages read, so attached aliases and tables made with execute are visible to pages.
- A server's own MCP tools are served as <server>_<tool>, its prompts as <server>_<prompt>, its catalog docs as n6k://<server>/<catalog>.
- If a tool reports no login for a server, give the user the sign-in link it returns (or the n6kd auth login command), then retry; nothing needs restarting.
- Components read data via props such as \`data\` (a relation), \`value\` (a measure expression, e.g. \`sum(amount)\`) or \`query\` (full SQL).

Controls
- Leaf form declares state and renders the control:
  ::Slider[sims]{label="Simulations" min=1000 max=500000 default=100000}
  ::Select[category]{label="Category" options="Hardware,Software,Services" empty="All"}
- Container form supplies its own markup:
  :::Select[month]{default="2020-09"}
  <SelectTrigger><SelectValue /></SelectTrigger>
  <SelectContent><SelectItem value="2020-09">Sep 2020</SelectItem></SelectContent>
  :::
- The bracketed name is a variable usable in expressions, e.g. filters={{ category }} or query={\`SELECT … LIMIT \${sims}\`}.
- Attributes are strings coerced to numbers/booleans; \`options\` and \`default\` containing a comma become lists; an option "value:label" sets a separate label.`;
