import path from "node:path";
import { escapeHtml } from "../auth/sign-in";
import { CLIENT_DIST, RENDER_DIR, SERVE_ROOT } from "../paths";
import { PAGE_KEY_META } from "../request";

// The documents in HTML_DIR, built by Vite into CLIENT_DIST.
export type HtmlName = "default" | "bare" | "doc" | "chooser";

// title is text; head and body are markup.
export type Fills = { title?: string; head?: string; body?: string };

const HTML_DIR = path.join(RENDER_DIR, "html");

export const htmlSource = (name: HtmlName) =>
  path.join(HTML_DIR, `${name}.html`);

export const builtHtml = (name: HtmlName) =>
  path.join(CLIENT_DIST, path.relative(SERVE_ROOT, htmlSource(name)));

// Replaces each <!--n6k:name--> with its markup.
export function fill(html: string, markup: Record<string, string>): string {
  return html.replaceAll(
    /<!--n6k:([\w-]+)-->/g,
    (_, name: string) => markup[name] ?? "",
  );
}

export const fillHtml = (html: string, { title, head, body }: Fills) =>
  fill(html, {
    title: escapeHtml(title ?? ""),
    head: head ?? "",
    body: body ?? "",
  });

export function layoutHtml(layout: string): HtmlName {
  const name = path.basename(layout, path.extname(layout));
  if (name !== "default" && name !== "bare")
    throw new Error(`no page HTML for layout ${layout}`);
  return name;
}

export const pageHead = (key: string) =>
  `<meta name="${PAGE_KEY_META}" content="${escapeHtml(key)}" />`;
