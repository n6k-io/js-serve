# Security

## Reporting a Vulnerability

Report vulnerabilities privately through GitHub:
[Report a vulnerability](https://github.com/n6k-io/js-serve/security/advisories/new)
(the repository's **Security** tab). Do not open a public issue.

Include:

- the version of `@n6k.io/serve` and how it was started (`page`, `pages` or `mcp`)
- the steps or a page (`.mdx`) that reproduces it
- what an attacker gains, and what they must control to get it

## Security Boundary

### Definitions

**User: trusted.** Runs n6k-serve on their own machine and owns its files and
sign-ins.

**Agent: trusted to act, not trusted to be clean.** Acts for the user, within
what the host approves. What it writes may carry an attacker's text.

**Attacker: untrusted.** Any of:

- someone whose text the agent reads, such as data or a web page
- another website open in the user's browser
- another machine on the network, or another user on the same machine

### Guarantees

**The agent can only work with the user's data.** It can't touch the user's
files or run programs.

**Other websites can't use n6k-serve.** They can't read the user's data or act
as the user through it.

**Only the user can use n6k-serve.** Other machines and other users on the
user's machine can't read the user's data or act as the user through it.

**The user's data-server tokens never leave n6k-serve,** except to the server
they belong to.

### Exceptions

**DuckDB extensions.** The agent can load DuckDB extensions, which run as
programs.

**Localhost cookies.** Browsers send the session cookie to every port on
localhost, so any local server the user's browser visits receives it.
