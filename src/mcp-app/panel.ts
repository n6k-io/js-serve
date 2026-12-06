import type { App } from "@modelcontextprotocol/ext-apps";
import type { DehydratedState } from "@tanstack/react-query";

export const PANEL_URI = "ui://n6k-serve/page";

export const TAG = "$n6k";

export type Render = {
  html: string;
  css: string;
  state?: DehydratedState;
  aliases: string[];
  module: string;
};

export type QueryReply = {
  fields: { name: string; type: { typeId: number; scale?: number } }[];
  rows: Record<string, unknown>[];
  next?: string;
};

declare global {
  interface Window {
    __n6k: { app: App; page: string; render?: Render };
  }
}
