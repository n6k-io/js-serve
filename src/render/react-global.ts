import * as react from "react";
import * as reactDom from "react-dom";
import * as reactDomClient from "react-dom/client";
import * as jsxRuntime from "react/jsx-runtime";

export const REACT_GLOBAL = "__n6kReact";

// The specifiers the built page client takes from REACT_GLOBAL (see sharedReact).
export const SHARED_REACT = {
  react,
  "react-dom": reactDom,
  "react-dom/client": reactDomClient,
  "react/jsx-runtime": jsxRuntime,
};

export function provideReact(): void {
  if (!Reflect.has(globalThis, REACT_GLOBAL))
    Reflect.set(globalThis, REACT_GLOBAL, SHARED_REACT);
}
