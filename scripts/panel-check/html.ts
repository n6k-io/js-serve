import path from "node:path";

export async function bundle(file: string): Promise<string> {
  const out = await Bun.build({
    entrypoints: [path.join(import.meta.dir, file)],
    target: "browser",
    format: "esm",
  });
  if (!out.success) throw new AggregateError(out.logs, `bundle ${file}`);
  return out.outputs[0]!.text();
}

export const page = (script: string, setup = "") =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>${setup}</script><script type="module">${script.replaceAll("</script", String.raw`<\/script`)}</script>
</body></html>`;
