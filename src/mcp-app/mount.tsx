import type { ComponentType } from "react";
import { hydrateRoot } from "react-dom/client";
import { hydrate } from "@tanstack/react-query";
import BareLayout from "../layouts/bare";
import { newQueryClient } from "../query-client";
import { CLIENT_DATA } from "../request";
import PanelRoot from "./panel-root";

export function mount(Page: ComponentType): void {
  const { render } = window.__n6k;
  if (!render) throw new Error("n6k: mount before get_render");
  const client = newQueryClient();
  if (render.state) hydrate(client, render.state);
  const container = document.querySelector("#root");
  if (!container) throw new Error("n6k: no #root");
  hydrateRoot(
    container,
    <PanelRoot client={client} aliases={render.aliases}>
      <BareLayout>
        <Page />
      </BareLayout>
    </PanelRoot>,
    {
      onRecoverableError: (error) => {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes(CLIENT_DATA)) reportError(error);
      },
    },
  );
}
