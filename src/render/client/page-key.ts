import { PAGE_KEY_META } from "../../request";

export function pageKey(): string {
  const meta = document.querySelector<HTMLMetaElement>(
    `meta[name="${CSS.escape(PAGE_KEY_META)}"]`,
  );
  if (!meta) throw new Error(`n6k: no <meta name="${PAGE_KEY_META}">`);
  return meta.content;
}
