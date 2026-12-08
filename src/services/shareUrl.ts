/** Share URL helpers shared by sync and public config snapshots. */

/** Hide credentials and query/fragment payloads before displaying a share URL. */
export function redactShareUrl(shareUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(shareUrl);
  } catch {
    return "<无效同步地址>";
  }
  const query = parsed.search ? "?<hidden>" : "";
  const fragment = parsed.hash ? `#token=<hidden>` : "";
  const pathName = parsed.pathname === "/" ? "" : parsed.pathname;
  return `${parsed.protocol}//${parsed.host}${pathName}${query}${fragment}`;
}
