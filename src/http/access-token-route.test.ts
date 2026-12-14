import { expect, test } from "bun:test";
import { ApiKeyLogin } from "../auth/login-tokens";
import { DEFAULT_LAYOUT } from "../paths";
import { fakeRes } from "../test-kit";
import { serveAccessToken } from "./access-token-route";
import type { ServedPage, Site } from "./server";

const page: ServedPage = {
  key: "p",
  title: "p",
  file: "/nonexistent/p.mdx",
  layout: DEFAULT_LAYOUT,
  layoutProps: { page: "p", source: "" },
  dataSources: () => ({
    data: {
      db: "ws://good:1/ws",
      keyed: "ws://keyed:1/ws",
      none: "ws://none:1/ws",
    },
    tokens: {},
  }),
};
const site: Site = {
  resolve: () => {},
  page: (key) => (key === "p" ? page : undefined),
  list: () => ["p"],
};

const accessToken = async (url: string) => {
  if (url === "ws://good:1/ws") return "access";
  if (url === "ws://keyed:1/ws") throw new ApiKeyLogin("an API key");
  return;
};

const viewsPAndNope = (p?: unknown) => p !== "p" && p !== "nope";

async function get(rest: string, refused = (p?: unknown) => p !== "p") {
  const res = fakeRes();
  await serveAccessToken(site, accessToken, res, rest, refused);
  return { status: res.status, headers: res.headers, body: await res.body() };
}

test("returns the access token for a source of the page", async () => {
  const { status, headers, body } = await get("p/db");
  expect(status).toBe(200);
  expect(body).toBe("access");
  expect(headers["cache-control"]).toBe("no-store");
});

test.each([
  ["a page the caller cannot view", "q/db", 403],
  ["an unknown page", "nope/db", 404],
  ["an alias the page does not read", "p/other", 404],
  ["an API key login", "p/keyed", 403],
  ["no stored login", "p/none", 404],
])("refuses %s", async (_, rest, status) => {
  const res = await get(rest, viewsPAndNope);
  expect(res.status).toBe(status);
});
