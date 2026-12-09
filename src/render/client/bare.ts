import Layout from "../layouts/bare";
import { mount } from "../page-client";

export const start = (key: string) => mount(key, Layout);
