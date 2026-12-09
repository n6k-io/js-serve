import { useState } from "react";
import { CENTERED, Card } from "../render/card";
import type { SignIn } from "./sign-in";

const PAGE = `min-h-screen ${CENTERED}`;
const NOTE = "mb-6 text-muted-foreground";
const BUTTON =
  "rounded-lg bg-primary px-4 py-2.5 text-center text-primary-foreground no-underline";

function issuerName(issuer: string): string {
  const url = new URL(issuer);
  return url.pathname.split("/").findLast(Boolean) ?? url.host;
}

export function MessageView({
  title,
  detail,
}: {
  title: string;
  detail: string;
}) {
  return (
    <div className={PAGE}>
      <Card title={title}>
        <p className="break-words text-muted-foreground">{detail}</p>
      </Card>
    </div>
  );
}

// Submitting reloads action with ?token=, plus the kept query.
export function TokenView({
  link,
  action,
  kept,
  tokenParam,
}: {
  link: string;
  action: string;
  kept: [string, string][];
  tokenParam: string;
}) {
  return (
    <div className={PAGE}>
      <Card title="Access link needed">
        <p className={NOTE}>
          Open the link n6k-serve printed in the terminal where it was started (
          <code className="text-[0.9em] break-all">{link}</code>), or paste the
          token from it here.
        </p>
        <form method="get" action={action} className="flex gap-2">
          {kept.map(([name, value], i) => (
            <input key={i} type="hidden" name={name} value={value} />
          ))}
          <input
            name={tokenParam}
            placeholder="token"
            autoComplete="off"
            required
            autoFocus
            className="min-w-0 flex-1 rounded-lg border border-input px-3 py-2"
          />
          <button type="submit" className={`${BUTTON} cursor-pointer`}>
            Open
          </button>
        </form>
      </Card>
    </div>
  );
}

// open, when given, opens a link itself and returns a note to show when it cannot.
export function SignInView({
  signIns,
  href,
  open,
}: {
  signIns: SignIn[];
  href: (alias: string) => string;
  open?: (url: string) => Promise<string | undefined>;
}) {
  const [note, setNote] = useState(
    "This page reads data that needs you to sign in.",
  );
  return (
    <div className={PAGE}>
      <Card title="Sign in">
        <p className={NOTE}>{note}</p>
        {signIns.map(({ issuer, alias }) => (
          <div key={alias} className="mt-2 flex flex-col gap-1">
            <a
              href={href(alias)}
              className={BUTTON}
              onClick={
                open &&
                ((event) => {
                  event.preventDefault();
                  void open(event.currentTarget.href).then(
                    (failed) => failed && setNote(failed),
                  );
                })
              }
            >
              Sign in to {issuerName(issuer)}
            </a>
            <small className="text-center break-all text-muted-foreground">
              {issuer}
            </small>
          </div>
        ))}
      </Card>
    </div>
  );
}

export function PageListView({ pages }: { pages: string[] }) {
  return (
    <div className={PAGE}>
      <Card title="n6k-serve">
        <ul className="mt-4 flex flex-col gap-1">
          {pages.map((page) => (
            <li key={page}>
              <a className="underline" href={`/${page}/`}>
                {page}
              </a>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
