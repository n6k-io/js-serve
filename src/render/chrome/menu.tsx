import { useSyncExternalStore, type ReactNode } from "react";
import {
  Code,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  FileText,
  Link2,
  LogOut,
  RotateCw,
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
import {
  openInBrowserMessage,
  panelHost,
  type PanelHost,
} from "../../mcp/app/panel-host";
import { useReload } from "../reload-context";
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

type MenuProps = {
  title: string;
  source: string;
  file: string;
  view: View;
  onView: (view: View) => void;
};

export function Menu(props: MenuProps) {
  const panel = panelHost();
  return panel ? (
    <PanelMenu {...props} panel={panel} />
  ) : (
    <WebMenu {...props} />
  );
}

function WebMenu({ source, file, view, onView }: MenuProps) {
  const secure = useSecureContext();
  return (
    <MenuShell>
      <ViewItem view={view} onView={onView} />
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
      <DownloadItem
        onSelect={() =>
          void fetchSource(source).then((text) => download(file, text))
        }
      />
      <SignOutItem />
    </MenuShell>
  );
}

function PanelMenu({
  title,
  source,
  file,
  view,
  onView,
  panel,
}: MenuProps & { panel: PanelHost }) {
  const reload = useReload();
  const { sendMessage, downloadFile } = panel;
  return (
    <MenuShell>
      <ViewItem view={view} onView={onView} />
      {reload && (
        <DropdownMenuItem onSelect={() => void reload().catch(reportError)}>
          <RotateCw />
          Reload
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      {sendMessage && (
        <DropdownMenuItem
          onSelect={() =>
            void sendMessage(openInBrowserMessage(title, panel.pageUrl)).catch(
              reportError,
            )
          }
        >
          <ExternalLink />
          Open in browser
        </DropdownMenuItem>
      )}
      {downloadFile && (
        <DownloadItem
          onSelect={() =>
            void fetchSource(source)
              .then((text) => downloadFile(file, text))
              .catch(reportError)
          }
        />
      )}
      <SignOutItem />
    </MenuShell>
  );
}

function MenuShell({ children }: { children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="More">
          <Ellipsis className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ViewItem({
  view,
  onView,
}: {
  view: View;
  onView: (view: View) => void;
}) {
  return view === "source" ? (
    <DropdownMenuItem onSelect={() => onView("page")}>
      <FileText />
      View page
    </DropdownMenuItem>
  ) : (
    <DropdownMenuItem onSelect={() => onView("source")}>
      <Code />
      View source
    </DropdownMenuItem>
  );
}

function DownloadItem({ onSelect }: { onSelect: () => void }) {
  return (
    <DropdownMenuItem onSelect={onSelect}>
      <Download />
      Download .mdx
    </DropdownMenuItem>
  );
}

function SignOutItem() {
  const signOut = useSignOut();
  if (!signOut) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={signOut}>
        <LogOut />
        Sign out
      </DropdownMenuItem>
    </>
  );
}
