import { expect, test } from "bun:test";
import { applyEdits } from "./edits";
import { PagesError } from "../page-server/pages";

test("edits apply in order, each to the result of the last", () => {
  expect(
    applyEdits("# one\n\ntwo", [
      { old_text: "one", new_text: "uno" },
      { old_text: "# uno", new_text: "## uno" },
    ]),
  ).toBe("## uno\n\ntwo");
});

test("an empty new_text deletes old_text", () => {
  expect(applyEdits("a b c", [{ old_text: " b", new_text: "" }])).toBe("a c");
});

test("old_text that is not found is an error naming the edit", () => {
  expect(() =>
    applyEdits("abc", [
      { old_text: "a", new_text: "x" },
      { old_text: "zz", new_text: "y" },
    ]),
  ).toThrow(new PagesError("edits[1]: old_text not found"));
});

test("old_text found more than once is an error with the count", () => {
  expect(() =>
    applyEdits("ab ab ab", [{ old_text: "ab", new_text: "x" }]),
  ).toThrow(
    new PagesError(
      "edits[0]: old_text found 3 times; include surrounding text to make it unique",
    ),
  );
});

test("an empty old_text is an error", () => {
  expect(() => applyEdits("abc", [{ old_text: "", new_text: "x" }])).toThrow(
    new PagesError("edits[0]: old_text is empty"),
  );
});

test("new_text is inserted literally, not as a replacement pattern", () => {
  expect(applyEdits("price", [{ old_text: "price", new_text: "$& $$" }])).toBe(
    "$& $$",
  );
});
