export const INSTRUCTIONS = `n6k-serve renders MDX pages with live data.

Pages
- set_page(page, mdx, attach?) adds or replaces a page; its description says how the user sees it. Pages persist across restarts.
- Every @n6k.io/ui component and control is in scope without imports. Find them with search_components and read props with describe_component.

Data
- A page declares its data sources in set_page's \`attach\` (or the same \`attach:\` map in its frontmatter): alias -> n6k(s)://host[:port] or ws(s)://… URL, or { path, catalog } where path is a URL or local path (catalog defaults to the alias). Several aliases can point at one server. Reference tables as \`alias.table\`.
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
