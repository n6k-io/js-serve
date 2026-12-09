import { expect, test } from "bun:test";
import { describeComponent, searchComponents } from "./component-docs";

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

test("a control is described with its props and usage", () => {
  const slider = describeComponent("Slider");
  expect(slider.kind).toBe("control");
  expect(Object.keys(slider.props)).toEqual(
    expect.arrayContaining(["min", "max"]),
  );
  expect(slider.usage).toBeDefined();
  expect(describeComponent("BarChart").usage).toBeUndefined();
});

test("an unknown name throws, suggesting near names", () => {
  expect(() => describeComponent("Bar")).toThrow(/BarChart/);
});
