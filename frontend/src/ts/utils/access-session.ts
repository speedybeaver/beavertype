export const ACCESS_SESSION_EXPIRED_MESSAGE =
  "Session expired — please refresh the page to sign back in";

export const SYNC_SESSION_EXPIRED_MESSAGE =
  "Session expired — refresh the page to sign back in";

export function isAccessRedirectLocation(location: string | null): boolean {
  if (location === null || location === "") {
    return false;
  }
  if (location.includes("/cdn-cgi/access/login")) {
    return true;
  }
  try {
    const parsed = new URL(location, "https://localhost");
    const host = parsed.hostname.toLowerCase();
    return (
      host === "cloudflareaccess.com" ||
      host.endsWith(".cloudflareaccess.com") ||
      parsed.pathname.startsWith("/cdn-cgi/access/login")
    );
  } catch {
    return false;
  }
}

/**
 * Detects a Cloudflare Access login redirect returned when `fetch` runs with
 * `redirect: "manual"`:
 * - In browsers, any redirect intercepted by `redirect: "manual"` resolves as
 *   an opaque-redirect response (`type === "opaqueredirect"`, `status === 0`).
 * - In non-browser fetch implementations or tests, a raw `302`/`303` with a
 *   Cloudflare Access `Location` header is returned directly.
 */
export function isAccessSessionExpiredResponse(response: Response): boolean {
  if (response.type === "opaqueredirect") {
    return true;
  }
  if (response.status === 302 || response.status === 303) {
    return isAccessRedirectLocation(response.headers.get("location"));
  }
  return false;
}
