/**
 * Result envelope for service operations that report a user-facing message.
 */
export type Outcome<T> =
  | { ok: true; data: T; message: string }
  | { ok: false; message: string };

export function success<T>(data: T, message: string): Outcome<T> {
  return { ok: true, data, message };
}

export function failure<T>(message: string): Outcome<T> {
  return { ok: false, message };
}
