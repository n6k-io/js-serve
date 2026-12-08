import { Auth } from "./auth";

// A fixed root secret for in-process servers in tests.
export const TEST_AUTH = new Auth(Buffer.alloc(32, 7));
export const ROOT = { authorization: `Bearer ${TEST_AUTH.root}` };
