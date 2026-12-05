import { expect, test } from "bun:test";
import { PagesSite } from "./pages-site";
import type { PagesConfig } from "./pages";

const gateway = { url: "ws://127.0.0.1:1/ws", token: "t", catalogs: [] };
const layout = "/layout.tsx";

test("removed pages notify so a re-added key is rebuilt", () => {
  const changed: string[] = [];
  const site = new PagesSite((key) => changed.push(key));
  const with_ = (file: string): PagesConfig => ({
    app: { gateway, layout, pages: { a: file } },
  });
  site.update(with_("/one.mdx"));
  site.update({ app: { gateway, layout, pages: {} } });
  expect(changed).toEqual(["app/a"]);
  site.update(with_("/two.mdx"));
  expect(site.page("app/a")?.file).toBe("/two.mdx");
});

test("layout props carry the app's pages and the source URL", () => {
  const site = new PagesSite(() => {});
  site.update({
    app: { gateway, layout, pages: { a: "/a.mdx", b: "/b.mdx" } },
  });
  expect(site.page("app/b")?.layoutProps).toEqual({
    app: "app",
    page: "b",
    pages: ["a", "b"],
    source: "/_n6k/source/app%2Fb",
  });
});
