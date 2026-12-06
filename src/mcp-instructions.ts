export const INSTRUCTIONS = `n6k-serve renders MDX pages with live data.

Pages
- set_page adds or replaces a page from an absolute .mdx path or inline mdx and returns the build error, if any.
- To view a page: show_page shows it in this app's side panel (listed only when the app supports it); start_server opens an HTTP port and returns the base URL, each page at <base>/<page>/.
- Every @n6k.io/ui component and control is in scope without imports. Find them with search_components and read props with describe_component.

Data
- set_data(alias, url, token, catalog?) attaches the server's catalog \`catalog\` (default \`alias\`) as \`alias\`. url is n6k(s)://host[:port] or ws(s)://…. Queries run in DuckDB (wasm in the browser, on the server for show_page); reference tables as \`alias.table\`.
- Components read data via props such as \`data\` (a relation), \`value\` (a measure expression, e.g. \`sum(amount)\`) or \`query\` (full SQL).
- set_data and remove_data rebuild and reload every page.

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
