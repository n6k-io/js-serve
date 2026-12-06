import { createContext } from "react";

// The request's query string during a server render; null in the browser, where `location` is read instead.
export const SearchContext = createContext<string | null>(null);

// Abort reason for data boundaries the server leaves to the client; hydration ignores it.
export const CLIENT_DATA = "n6k: data renders in the browser";
