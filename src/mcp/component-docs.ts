import docs from "@n6k.io/ui/docs.json" with { type: "json" };

type Prop = { type: string; required: boolean; description: string };
type Doc = {
  description: string;
  category?: string;
  file: string;
  props: Record<string, Prop>;
};

export type ComponentDoc = {
  name: string;
  kind: "component" | "control";
  category: string;
  description: string;
  props: Record<string, Prop>;
  usage?: string;
};

export type ComponentSummary = Pick<
  ComponentDoc,
  "name" | "kind" | "category"
> & {
  summary: string;
};

function entries(
  kind: ComponentDoc["kind"],
  group: Record<string, Doc>,
): ComponentDoc[] {
  return Object.entries(group).map(
    ([name, { description, category, props }]) => ({
      name,
      kind,
      category: category ?? kind,
      description,
      props,
      ...(kind === "control" && {
        usage: `::${name}[var]{…props}, or :::${name}[var]{…props} children ::: to supply children; declares state \`var\`, read as {var}`,
      }),
    }),
  );
}

const ALL: ComponentDoc[] = [
  ...entries("component", docs.components),
  ...entries("control", docs.controls),
];

export function searchComponents(query = ""): ComponentSummary[] {
  const q = query.toLowerCase();
  return ALL.filter(
    (d) =>
      d.name.toLowerCase().includes(q) ||
      d.description.toLowerCase().includes(q),
  ).map(({ name, kind, category, description }) => ({
    name,
    kind,
    category,
    summary: description.split("\n", 1)[0],
  }));
}

class UnknownComponentError extends Error {}

function unknown(name: string): string {
  const q = name.toLowerCase();
  const near = ALL.filter(
    (d) => d.name.toLowerCase().includes(q) || q.includes(d.name.toLowerCase()),
  ).map((d) => d.name);
  return `no component ${name}${near.length > 0 ? `; did you mean ${near.join(", ")}` : ""}`;
}

export function describeComponents(names: string[]): ComponentDoc[] {
  const found = names.flatMap((n) => ALL.filter((d) => d.name === n));
  const missing = names.filter((n) => !found.some((d) => d.name === n));
  if (missing.length > 0)
    throw new UnknownComponentError(missing.map((n) => unknown(n)).join("\n"));
  return found;
}
