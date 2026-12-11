import { expect, test } from "bun:test";
import { describeComponents, searchComponents } from "./component-docs";

test("search without a query lists components and controls", () => {
  const kinds = new Set(searchComponents().map((c) => c.kind));
  expect([...kinds].toSorted()).toEqual(["component", "control"]);
});

test("search matches names regardless of case", () => {
  const names = searchComponents("CHART").map((c) => c.name);
  expect(names).toContain("BarChart");
  expect(searchComponents("chart").map((c) => c.name)).toEqual(names);
  expect(searchComponents("no-such-component-xyz")).toEqual([]);
});

test("each named component is described, in order", () => {
  expect(describeComponents(["Slider", "BarChart"]).map((d) => d.name)).toEqual(
    ["Slider", "BarChart"],
  );
});

test("a control is described with its props and usage", () => {
  const [slider, bar] = describeComponents(["Slider", "BarChart"]);
  expect(slider!.kind).toBe("control");
  expect(Object.keys(slider!.props)).toEqual(
    expect.arrayContaining(["min", "max"]),
  );
  expect(slider!.usage).toBeDefined();
  expect(bar!.usage).toBeUndefined();
});

test("unknown names throw together, suggesting near names", () => {
  expect(() => describeComponents(["Bar", "Slider", "Pie"])).toThrow(
    /no component Bar; did you mean BarChart.*\n.*no component Pie; did you mean PieChart/,
  );
});
