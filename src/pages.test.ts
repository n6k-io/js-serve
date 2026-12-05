import path from "node:path";
import { describe, expect, test } from "bun:test";
import { PagesError, diffPages, parsePages, type PagesConfig } from "./pages";
import { BARE_LAYOUT, DEFAULT_LAYOUT, SRC_DIR } from "./paths";

const YML = `
apps:
  nyc-taxi:
    gateway: { url: ws://127.0.0.1:54321/ws, token: tok, catalogs: [remote, memory] }
    pages:
      queens-pickups: /abs/nyc/queens.mdx
      rel: pages/rel.mdx
`;

const app = (layout = "") =>
  `apps:\n  a:\n    gateway: { url: ws://x, token: t, catalogs: [] }\n${layout}`;

describe("parsePages", () => {
  test("parses apps, gateway and pages", () => {
    expect(parsePages(YML, "/home/u/.n6k/pages.yml")).toEqual({
      "nyc-taxi": {
        gateway: {
          url: "ws://127.0.0.1:54321/ws",
          token: "tok",
          catalogs: ["remote", "memory"],
        },
        layout: DEFAULT_LAYOUT,
        pages: {
          "queens-pickups": "/abs/nyc/queens.mdx",
          rel: "/home/u/.n6k/pages/rel.mdx",
        },
      },
    });
  });

  describe("layout", () => {
    const yml = path.join(SRC_DIR, "pages.yml");
    test("top-level relative path resolves from the yml", () => {
      const text = `layout: ./layouts/bare.tsx\n${app()}`;
      expect(parsePages(text, yml).a!.layout).toBe(BARE_LAYOUT);
    });

    test("app layout overrides top-level", () => {
      const text = `layout: ./layouts/bare.tsx\n${app("    layout: ./layouts/default.tsx\n")}`;
      expect(parsePages(text, yml).a!.layout).toBe(DEFAULT_LAYOUT);
    });

    test("package specifier resolves like an import", () => {
      const text = app("    layout: '@n6k.io/ui/components'\n");
      expect(parsePages(text, yml).a!.layout).toBe(
        Bun.resolveSync("@n6k.io/ui/components", SRC_DIR),
      );
    });

    test("unresolvable layout fails", () => {
      const text = app("    layout: ./nope.tsx\n");
      expect(() => parsePages(text, yml)).toThrow(PagesError);
      expect(() => parsePages(text, yml)).toThrow(/apps\.a\.layout/);
    });
  });

  test("empty file is no apps", () => {
    expect(parsePages("", "/p.yml")).toEqual({});
  });

  test.each([
    ["bad yaml", "apps: [", /p\.yml/],
    ["missing gateway", "apps:\n  a:\n    pages: {}", /apps\.a\.gateway/],
    [
      "non-ws url",
      "apps:\n  a:\n    gateway: { url: http://x, token: t, catalogs: [] }",
      /is not a n6k\(s\):\/\/ or ws\(s\):\/\/ URL/,
    ],
    [
      "bad catalog",
      "apps:\n  a:\n    gateway: { url: ws://x, token: t, catalogs: [1x] }",
      /catalogs\[0\]/,
    ],
    [
      "bad page name",
      "apps:\n  a:\n    gateway: { url: ws://x, token: t, catalogs: [] }\n    pages: { 'a/b': /x.mdx }",
      /must match/,
    ],
    [
      "non-mdx page",
      "apps:\n  a:\n    gateway: { url: ws://x, token: t, catalogs: [] }\n    pages: { p: /x.tsx }",
      /not an \.mdx/,
    ],
  ])("%s fails", (_label, text, message) => {
    expect(() => parsePages(text, "/p.yml")).toThrow(PagesError);
    expect(() => parsePages(text, "/p.yml")).toThrow(message);
  });
});

function config(
  pages: Record<string, string>,
  token = "t",
  layout = "/l.tsx",
): PagesConfig {
  return {
    a: { gateway: { url: "ws://x", token, catalogs: ["db"] }, layout, pages },
  };
}

describe("diffPages", () => {
  test("changed file", () => {
    expect(
      diffPages(
        config({ keep: "/k.mdx", moved: "/m.mdx" }),
        config({ keep: "/k.mdx", moved: "/m2.mdx" }),
      ),
    ).toEqual({
      added: [],
      removed: [],
      changed: [{ app: "a", page: "moved" }],
    });
  });

  test("added or removed page marks its siblings changed", () => {
    const prev = config({ keep: "/k.mdx", gone: "/g.mdx" });
    const next = config({ keep: "/k.mdx", fresh: "/f.mdx" });
    expect(diffPages(prev, next)).toEqual({
      added: [{ app: "a", page: "fresh" }],
      removed: [{ app: "a", page: "gone" }],
      changed: [{ app: "a", page: "keep" }],
    });
  });

  test("gateway change marks every page of the app changed", () => {
    expect(
      diffPages(config({ p: "/p.mdx" }), config({ p: "/p.mdx" }, "t2")),
    ).toEqual({ added: [], removed: [], changed: [{ app: "a", page: "p" }] });
  });

  test("layout change marks every page of the app changed", () => {
    expect(
      diffPages(
        config({ p: "/p.mdx" }),
        config({ p: "/p.mdx" }, "t", "/m.tsx"),
      ),
    ).toEqual({ added: [], removed: [], changed: [{ app: "a", page: "p" }] });
  });

  test("removed app removes its pages", () => {
    expect(diffPages(config({ p: "/p.mdx" }), {})).toEqual({
      added: [],
      removed: [{ app: "a", page: "p" }],
      changed: [],
    });
  });
});
