import { useSyncExternalStore } from "react";
import {
  Code,
  Copy,
  Download,
  Ellipsis,
  FileText,
  Link2,
  LogOut,
} from "lucide-react";
import { Button } from "@n6k.io/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@n6k.io/ui/components/ui/dropdown-menu";
import { useSignOut } from "../../data/tree";
import { download, fetchSource } from "./source";
import type { View } from "./view";

const unsubscribe = () => {};
const subscribeNothing = () => unsubscribe;

function useSecureContext(): boolean {
  return useSyncExternalStore(
    subscribeNothing,
    () => isSecureContext,
    () => false,
  );
}

export function Menu({
  source,
  file,
  view,
  onView,
}: {
  source: string;
  file: string;
  view: View;
  onView: (view: View) => void;
}) {
  const secure = useSecureContext();
  const signOut = useSignOut();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="More">
          <Ellipsis className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        {view === "source" ? (
          <DropdownMenuItem onSelect={() => onView("page")}>
            <FileText />
            View page
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => onView("source")}>
            <Code />
            View source
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={!secure}
          onSelect={() => void navigator.clipboard.writeText(location.href)}
        >
          <Link2 />
          Copy link
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!secure}
          onSelect={() =>
            void fetchSource(source).then((text) =>
              navigator.clipboard.writeText(text),
            )
          }
        >
          <Copy />
          Copy markdown
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            void fetchSource(source).then((text) => download(file, text))
          }
        >
          <Download />
          Download .mdx
        </DropdownMenuItem>
        {signOut && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={signOut}>
              <LogOut />
              Sign out
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
