import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  RadioGroup,
  RadioGroupItem,
} from "@n6k.io/ui/components/ui/radio-group";
import {
  DEV_CHOOSER_DATA_ID,
  DEV_PANEL_PATH,
  PANEL_ERRORS,
  type ChooserPage,
} from "../../mcp/app/dev-panel-setup";

const NONE = "";

function panelHref(page: string, error: string): string {
  const query = new URLSearchParams({ page });
  if (error !== NONE) query.set("error", error);
  return `${DEV_PANEL_PATH}?${query}`;
}

function Chooser({ pages }: { pages: ChooserPage[] }) {
  const [error, setError] = useState(NONE);
  const options: [string, string][] = [
    [NONE, "No error: the normal flow"],
    ...Object.entries(PANEL_ERRORS),
  ];
  return (
    <main className="mx-auto flex max-w-xl flex-col gap-8 p-8 text-sm">
      <h1 className="text-xl font-semibold">Panel</h1>
      <section className="flex flex-col gap-3">
        <h2 className="font-medium">Error</h2>
        <RadioGroup value={error} onValueChange={(v) => setError(String(v))}>
          {options.map(([value, label]) => (
            <label key={value} className="flex items-center gap-3">
              <RadioGroupItem value={value} />
              <span>{label}</span>
              {value !== NONE && (
                <code className="text-muted-foreground">{value}</code>
              )}
            </label>
          ))}
        </RadioGroup>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="font-medium">Pages</h2>
        {pages.length === 0 ? (
          <p className="text-muted-foreground">No pages.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {pages.map(({ key, title }) => (
              <li key={key}>
                <a className="underline" href={panelHref(key, error)}>
                  {title}
                </a>{" "}
                {title !== key && (
                  <code className="text-muted-foreground">{key}</code>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

const data = document.querySelector(`#${DEV_CHOOSER_DATA_ID}`)?.textContent;
const container = document.querySelector("#root");
if (!data || !container) throw new Error("n6k: no chooser data or #root");
const pages: ChooserPage[] = JSON.parse(data);
createRoot(container).render(<Chooser pages={pages} />);
