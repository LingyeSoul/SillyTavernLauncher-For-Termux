/** Persistence helpers for the saved sync server list. */

export interface SavedServerStore {
  get<T>(key: string, defaultValue?: T): T;
  set(key: string, value: unknown): void;
  save(): void;
}

export function readSavedServers(store: SavedServerStore): string[] {
  const value = store.get<unknown[]>("sync.saved_servers", []);
  if (!Array.isArray(value)) return [];
  return value.filter((url): url is string => typeof url === "string");
}

/** Append a server URL unless already present; saves only when the list changes. */
export function addSavedServer(store: SavedServerStore, url: string): boolean {
  const urls = readSavedServers(store);
  if (urls.includes(url)) return false;
  store.set("sync.saved_servers", [...urls, url]);
  store.save();
  return true;
}

export function removeSavedServer(store: SavedServerStore, url: string): boolean {
  const urls = readSavedServers(store);
  const index = urls.indexOf(url);
  if (index < 0) return false;
  const next = [...urls.slice(0, index), ...urls.slice(index + 1)];
  store.set("sync.saved_servers", next);
  store.save();
  return true;
}

export function removeSavedServerAt(store: SavedServerStore, index: number): boolean {
  const urls = readSavedServers(store);
  if (!Number.isInteger(index) || index < 0 || index >= urls.length) return false;
  const next = [...urls.slice(0, index), ...urls.slice(index + 1)];
  store.set("sync.saved_servers", next);
  store.save();
  return true;
}

export function clearSavedServers(store: SavedServerStore): void {
  store.set("sync.saved_servers", []);
  store.save();
}
