import { useEffect, useState } from "react";
import { useSource } from "./source";

async function highlight(text: string): Promise<string> {
  const { codeToHtml } = await import("shiki");
  return codeToHtml(text.replace(/\n$/, ""), {
    lang: "mdx",
    theme: "github-light",
  });
}

export function SourceView({ url }: { url: string }) {
  const source = useSource(url);
  const [html, setHtml] = useState<string | null>(null);
  const text = source.state === "ok" ? source.text : null;
  useEffect(() => {
    if (text === null) return;
    let live = true;
    void highlight(text).then((out) => live && setHtml(out));
    return () => {
      live = false;
    };
  }, [text]);

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      {source.state === "error" ? (
        <div className="font-mono text-sm text-destructive">
          {source.message}
        </div>
      ) : html === null ? (
        <div className="text-sm text-muted-foreground">loading…</div>
      ) : (
        <div
          className="n6k-source"
          // shiki escapes the source text
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
    </div>
  );
}
