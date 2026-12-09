import { useEffect, useState, type CSSProperties } from "react";
import { useSource } from "./source";

declare module "react" {
  interface CSSProperties {
    "--gutter"?: string;
  }
}

function gutter(text: string): CSSProperties {
  return { "--gutter": `${String(text.split("\n").length).length}ch` };
}

let highlighter: ReturnType<typeof loadHighlighter> | undefined;

// Only these grammars ship: code blocks in other languages show unhighlighted.
async function loadHighlighter() {
  const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] =
    await Promise.all([
      import("shiki/core"),
      import("shiki/engine/javascript"),
    ]);
  return createHighlighterCore({
    langs: [
      import("shiki/langs/mdx.mjs"),
      import("shiki/langs/tsx.mjs"),
      import("shiki/langs/python.mjs"),
    ],
    themes: [import("shiki/themes/github-light.mjs")],
    engine: createJavaScriptRegexEngine(),
  });
}

async function highlight(text: string): Promise<string> {
  highlighter ??= loadHighlighter();
  const pending = highlighter;
  pending.catch(() => {
    if (highlighter === pending) highlighter = undefined;
  });
  const shiki = await pending;
  return shiki.codeToHtml(text.replace(/\n$/, ""), {
    lang: "mdx",
    theme: "github-light",
  });
}

type Highlighted =
  { state: "pending" } | { state: "html"; html: string } | { state: "plain" };

function Plain({ text }: { text: string }) {
  return (
    <pre>
      <code>
        {text
          .replace(/\n$/, "")
          .split("\n")
          .map((line, i) => (
            <span key={i} className="line">
              {line}
            </span>
          ))}
      </code>
    </pre>
  );
}

export function SourceView({ url }: { url: string }) {
  const source = useSource(url);
  const [highlighted, setHighlighted] = useState<Highlighted>({
    state: "pending",
  });
  const text = source.state === "ok" ? source.text : null;
  useEffect(() => {
    if (text === null) return;
    let live = true;
    highlight(text).then(
      (html) => live && setHighlighted({ state: "html", html }),
      (err: unknown) => {
        console.error("source highlighting failed:", err);
        if (live) setHighlighted({ state: "plain" });
      },
    );
    return () => {
      live = false;
    };
  }, [text]);

  return (
    <div className="px-4 py-8">
      {source.state === "error" ? (
        <div className="font-mono text-sm text-destructive">
          {source.message}
        </div>
      ) : text === null || highlighted.state === "pending" ? (
        <div className="text-sm text-muted-foreground">loading…</div>
      ) : highlighted.state === "plain" ? (
        <div className="n6k-source" style={gutter(text)}>
          <Plain text={text} />
        </div>
      ) : (
        <div
          className="n6k-source"
          style={gutter(text)}
          // shiki escapes the source text
          dangerouslySetInnerHTML={{ __html: highlighted.html }}
        />
      )}
    </div>
  );
}
