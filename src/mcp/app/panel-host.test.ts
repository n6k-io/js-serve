import { expect, test } from "bun:test";
import { openInBrowserMessage, panelHostFor } from "./panel-host";

const base = {
  token: "t",
  pageUrl: "http://127.0.0.1/p/?token=t",
  signOut: async () => {},
};
const calls = {
  sendMessage: async () => {},
  downloadFile: async () => {},
};

test("a host with no capabilities offers neither sendMessage nor downloadFile", () => {
  const host = panelHostFor({}, base, calls);
  expect(host.sendMessage).toBeUndefined();
  expect(host.downloadFile).toBeUndefined();
  expect(host.token).toBe("t");
});

test("each host call is offered only when the host reports it", () => {
  expect(panelHostFor({ message: {} }, base, calls).sendMessage).toBe(
    calls.sendMessage,
  );
  expect(
    panelHostFor({ message: {} }, base, calls).downloadFile,
  ).toBeUndefined();
  expect(panelHostFor({ downloadFile: {} }, base, calls).downloadFile).toBe(
    calls.downloadFile,
  );
});

test("an unknown host offers no host calls", () => {
  const host = panelHostFor(undefined, base, calls);
  expect(host.sendMessage).toBeUndefined();
  expect(host.downloadFile).toBeUndefined();
});

test("the open-in-browser message names the page and carries its link", () => {
  expect(openInBrowserMessage("Sales", "http://127.0.0.1/p/?token=t")).toBe(
    'Open the n6k page "Sales" in my browser: http://127.0.0.1/p/?token=t',
  );
});
