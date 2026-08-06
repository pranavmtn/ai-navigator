/**
 * Append ?token= to a Browser Gateway WebSocket URL.
 * @param {string} url
 * @param {string} [secret]
 * @returns {string}
 */
export function withGatewayToken(url, secret) {
  const base = String(url || "").trim();
  const token = String(secret || "").trim();
  if (!base) return base;
  if (!token) return base;
  try {
    // URL() needs http(s); map ws → http for parsing
    const normalized = base.replace(/^ws:/i, "http:").replace(/^wss:/i, "https:");
    const u = new URL(normalized);
    if (!u.searchParams.get("token")) {
      u.searchParams.set("token", token);
    }
    return u.toString().replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
  } catch (_) {
    if (/[?&]token=/.test(base)) return base;
    return base.includes("?") ? `${base}&token=${encodeURIComponent(token)}` : `${base}?token=${encodeURIComponent(token)}`;
  }
}
