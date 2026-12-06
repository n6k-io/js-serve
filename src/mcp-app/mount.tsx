import type { ComponentType } from "react";
import { hydrateRoot } from "react-dom/client";
import { hydrate } from "@tanstack/react-query";
import { serverN6k } from "@n6k.io/db";
import { DataTree, type DataState } from "../data-tree";
import BareLayout from "../layouts/bare";
import { newQueryClient } from "../query-client";
import { CLIENT_DATA } from "../request";
import { panelConnection } from "./connect";

export function mount(Page: ComponentType): void {
  const { render } = window.__n6k;
  if (!render) throw new Error("n6k: mount before get_render");
  const client = newQueryClient();
  if (render.state) hydrate(client, render.state);
  const engine = serverN6k(panelConnection(), render.aliases);
  const status = Object.fromEntries(
    render.aliases.map((alias): [string, DataState] => [alias, "connected"]),
  );
  const container = document.querySelector("#root");
  if (!container) throw new Error("n6k: no #root");
  hydrateRoot(
    container,
    <DataTree
      client={client}
      connect={engine.connect}
      metadataFns={engine.metadataFns}
      status={status}
      search={null}
    >
      <BareLayout>
        <Page />
      </BareLayout>
    </DataTree>,
    {
      onRecoverableError: (error) => {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes(CLIENT_DATA)) reportError(error);
      },
    },
  );
}
