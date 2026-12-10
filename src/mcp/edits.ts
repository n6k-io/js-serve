import { PagesError } from "../page-server/pages";

export type Edit = { old_text: string; new_text: string };

export function applyEdits(mdx: string, edits: Edit[]): string {
  let text = mdx;
  for (const [i, { old_text, new_text }] of edits.entries()) {
    if (old_text === "") throw new PagesError(`edits[${i}]: old_text is empty`);
    const count = text.split(old_text).length - 1;
    if (count === 0) throw new PagesError(`edits[${i}]: old_text not found`);
    if (count > 1)
      throw new PagesError(
        `edits[${i}]: old_text found ${count} times; include surrounding text to make it unique`,
      );
    const at = text.indexOf(old_text);
    text = text.slice(0, at) + new_text + text.slice(at + old_text.length);
  }
  return text;
}
