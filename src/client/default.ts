import Layout from "../layouts/default";
import { mount } from "../page-client";

export const start = (key: string) => mount(key, Layout);
