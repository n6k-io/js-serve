import path from "node:path";
import { watch } from "node:fs";

// Watches the parent dir: editors that save via rename replace the inode, which ends a file watch.
export function watchFile(file: string, onChange: () => void): () => void {
  const name = path.basename(file);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watcher = watch(path.dirname(file), (_event, changed) => {
    if (changed !== name) return;
    clearTimeout(timer);
    timer = setTimeout(onChange, 100);
  });
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}

// Calls onChange with the name of each entry of dir that is added, changed or removed.
export function watchDir(
  dir: string,
  onChange: (name: string) => void,
): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const watcher = watch(dir, (_event, changed) => {
    if (changed === null) return;
    const name = String(changed);
    clearTimeout(timers.get(name));
    timers.set(
      name,
      setTimeout(() => {
        timers.delete(name);
        onChange(name);
      }, 100),
    );
  });
  return () => {
    for (const timer of timers.values()) clearTimeout(timer);
    watcher.close();
  };
}
