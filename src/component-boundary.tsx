import { Component, type ComponentType, type ReactNode } from "react";

type Props = { name: string; children: ReactNode };

// Browser only: a server render does not run error boundaries; React reports the error and leaves that part to the browser.
class ComponentBoundary extends Component<Props, { error?: Error }> {
  override state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div
        role="alert"
        className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800"
      >
        <span className="font-semibold">{this.props.name}</span>:{" "}
        {error.message}
      </div>
    );
  }
}

export function withBoundary<P extends object>(
  name: string,
  Inner: ComponentType<P>,
): ComponentType<P> {
  const Bounded = (props: P) => (
    <ComponentBoundary name={name}>
      <Inner {...props} />
    </ComponentBoundary>
  );
  Bounded.displayName = `Bounded(${name})`;
  return Bounded;
}

const isComponent = (name: string, value: unknown): value is ComponentType =>
  typeof value === "function" && /^[A-Z]/.test(name);

// Capitalized function exports are components; hooks, helpers and the `controls` object pass through.
export function bounded(
  exports: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(exports).map(([name, value]) => [
      name,
      isComponent(name, value) ? withBoundary(name, value) : value,
    ]),
  );
}
