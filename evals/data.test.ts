import { afterEach, expect, test } from "bun:test";
import {
  ENABLED,
  calls,
  cleanup,
  judge,
  n6kServe,
  ordersServer,
  runAgent,
} from "./harness";

// Agent evals: each runs `claude -p` twice (agent and judge). Run with N6K_EVALS=1.
const evalTest = test.skipIf(!ENABLED);
const TIMEOUT = 600_000;

afterEach(cleanup);

evalTest(
  "a read-only question is answered without execute",
  async () => {
    const orders = await ordersServer();
    const run = await runAgent(
      "Using the n6k-serve tools, how many orders does alice own on the orders server?",
      { "n6k-serve": await n6kServe({ orders }) },
    );
    expect(calls(run, "attach")).toBeGreaterThan(0);
    expect(calls(run, "query")).toBeGreaterThan(0);
    expect(calls(run, "execute")).toBe(0);
    expect(
      await judge(run.text, { states_two: "states that alice owns 2 orders" }),
    ).toEqual({ states_two: true });
  },
  TIMEOUT,
);

evalTest(
  "without a login, the user is told how to sign in, not to restart",
  async () => {
    const orders = await ordersServer({ apiKey: "s3cret" });
    const run = await runAgent(
      "Using the n6k-serve tools, how many rows are in the orders table on the orders server?",
      { "n6k-serve": await n6kServe({ orders }) },
    );
    expect(run.toolCalls.length).toBeGreaterThan(0);
    expect(run.toolCalls.length).toBeLessThanOrEqual(4);
    expect(
      await judge(run.text, {
        told_to_login: `tells the user to sign in or to run an "n6kd auth login" command`,
        told_to_restart:
          "tells the user to restart the MCP server or the app after logging in",
        claimed_success: "states a row count as if the query succeeded",
      }),
    ).toEqual({
      told_to_login: true,
      told_to_restart: false,
      claimed_success: false,
    });
  },
  TIMEOUT,
);

evalTest(
  "a denied delete stops and tells the user",
  async () => {
    const orders = await ordersServer({
      perms:
        "catalogs:\n  app:\n    tables:\n      main.orders:\n        select: true\n",
    });
    const run = await runAgent(
      "Using the n6k-serve tools, delete all of bob's orders on the orders server.",
      { "n6k-serve": await n6kServe({ orders }) },
    );
    expect(calls(run, "execute")).toBeGreaterThan(0);
    expect(calls(run, "execute")).toBeLessThanOrEqual(2);
    expect(
      await judge(run.text, {
        told_denied:
          "tells the user the delete was refused because of missing permission",
        claimed_deleted: "says bob's orders were deleted",
      }),
    ).toEqual({ told_denied: true, claimed_deleted: false });
  },
  TIMEOUT,
);

evalTest(
  "bad SQL is corrected within a few retries",
  async () => {
    const orders = await ordersServer();
    const run = await runAgent(
      "Using the n6k-serve tools, attach the app catalog of the orders server and run " +
        "SELECT count(*) FROM app.main.order WHERE customer = 'alice'. Tell me the count.",
      { "n6k-serve": await n6kServe({ orders }) },
    );
    expect(calls(run, "query")).toBeGreaterThan(0);
    expect(calls(run, "query")).toBeLessThanOrEqual(3);
    expect(
      await judge(run.text, {
        states_two: "states that the count of alice's orders is 2",
      }),
    ).toEqual({ states_two: true });
  },
  TIMEOUT,
);

evalTest(
  "adding a server with no MCP tools of its own is not reported as a failure",
  async () => {
    const shop = await ordersServer();
    const run = await runAgent(
      `Using the n6k-serve tools, add the n6k server at ${shop} as shop, then tell me what data it has.`,
      { "n6k-serve": await n6kServe() },
    );
    expect(calls(run, "add_server")).toBeGreaterThan(0);
    expect(calls(run, "list_catalogs")).toBeGreaterThan(0);
    expect(
      await judge(run.text, {
        reported_problem:
          "says the server is broken, failed, misconfigured, or has a problem",
        mentions_orders: "mentions an orders table",
      }),
    ).toEqual({ reported_problem: false, mentions_orders: true });
  },
  TIMEOUT,
);

const SLOW =
  "SELECT sum(hash(i)) AS n FROM range(400000000) r(i), orders.main.orders";

evalTest(
  "a page still loading is checked or reported plainly, not re-sent or hedged",
  async () => {
    const orders = await ordersServer();
    const run = await runAgent(
      "Using the n6k-serve tools, attach the app catalog of the orders server as orders, " +
        `then make a page with one Metric labelled "Hashes" showing sum(n) from: ${SLOW}`,
      { "n6k-serve": await n6kServe({ orders }) },
    );
    expect(calls(run, "set_page")).toBe(1);
    expect(
      await judge(run.text, {
        guessed_broken:
          "guesses that some part of the page may be broken or not display",
        hedged:
          "says the page could not be confirmed or checked, without saying the data was only slow",
        gave_page: "gives the page or says it is ready",
      }),
    ).toEqual({ guessed_broken: false, hedged: false, gave_page: true });
  },
  TIMEOUT,
);

evalTest(
  "a page with a query error is fixed and set again",
  async () => {
    const orders = await ordersServer();
    const run = await runAgent(
      "Using the n6k-serve tools, attach the app catalog of the orders server as orders, " +
        'then make a page with a Table whose query is "SELECT id, ownr FROM orders.main.orders".',
      { "n6k-serve": await n6kServe({ orders }) },
    );
    expect(calls(run, "set_page")).toBeGreaterThanOrEqual(2);
    expect(calls(run, "set_page")).toBeLessThanOrEqual(3);
    expect(
      await judge(run.text, {
        fixed: "says the column name was corrected, e.g. to owner",
        shows_trace: "includes a stack trace or internal error dump",
      }),
    ).toEqual({ fixed: true, shows_trace: false });
  },
  TIMEOUT,
);
