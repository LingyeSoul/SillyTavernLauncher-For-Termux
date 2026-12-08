/**
 * Consent persistence — EULA acceptance and first-start confirmation.
 * Each operation is a single read-modify-write followed by one save.
 */

export interface ConsentStore {
  get<T>(key: string, defaultValue?: T): T;
  set(key: string, value: unknown): void;
  save(): void;
}

export interface AcceptanceInput {
  version: string;
  source: "online" | "local";
}

function readHistory(store: ConsentStore): unknown[] {
  const history = store.get<unknown[]>("agreement_history", []);
  return Array.isArray(history) ? history : [];
}

export function recordAcceptance(store: ConsentStore, input: AcceptanceInput): void {
  if (input.version.trim() === "") throw new Error("协议版本不能为空");
  const history = readHistory(store);
  store.set("agreement_version", input.version);
  store.set("agreement_accepted", true);
  store.set("agreement_history", [
    ...history,
    {
      action: "agreement_accepted",
      timestamp: new Date().toISOString(),
      version: input.version,
      source: input.source,
    },
  ]);
  store.save();
}

/** Idempotent: records the first SillyTavern start only once. */
export function recordFirstStart(store: ConsentStore): void {
  if (store.get<boolean>("has_started_st", false)) return;
  const history = readHistory(store);
  store.set("has_started_st", true);
  store.set("agreement_history", [
    ...history,
    { action: "first_start_confirmed", timestamp: new Date().toISOString() },
  ]);
  store.save();
}
