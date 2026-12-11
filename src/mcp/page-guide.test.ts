import { expect, test } from "bun:test";
import { searchComponents } from "./component-docs";
import { PAGE_GUIDE } from "./page-guide";

test("the guide lists every component and control with its summary", () => {
  for (const { name, summary } of searchComponents())
    expect(PAGE_GUIDE).toContain(`- ${name}: ${summary}\n`);
});

function section(heading: string): string | undefined {
  return PAGE_GUIDE.split(`\n${heading}\n`)[1]?.split("\n\n", 1)[0];
}

test("the guide groups components under their category", () => {
  expect(section("Display components")).toContain("- Metric:");
  expect(section("Tool components")).toContain("- Explore:");
  expect(section("Layout components")).toContain("- Columns:");
  expect(
    section(
      "Control components: interactive inputs that set a variable for queries (::Name[var]{...})",
    ),
  ).toContain("- Select:");
});

test("the guide's example uses a markdown heading, not <Title>", () => {
  expect(PAGE_GUIDE).toContain("\n# Example page\n");
  expect(PAGE_GUIDE).not.toContain("<Title>");
});
