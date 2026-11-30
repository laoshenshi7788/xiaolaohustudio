// 会话：HMAC-SHA256 签名的 Cookie，无需额外依赖
// cookie 值格式： base64url(json).base64url(signature)

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const COOKIE_NAME = "plaza_session";
export const SESSION_TTL = 7 * 24 * 3600; // 7 天（秒）

export function bytesToB64url(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlToBytes(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const raw = atob(str.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function bytesToHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomHex(len = 16) {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(len)));
}

async function importKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

export async function signToken(payload, secret) {
  const body = bytesToB64url(encoder.encode(JSON.stringify(payload)));
  const key = await importKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return body + "." + bytesToB64url(new Uint8Array(sig));
}

export async function verifyToken(token, secret) {
  if (!secret) return null;
  if (typeof token !== "string" || token.indexOf(".") < 0) return null;
  const idx = token.lastIndexOf(".");
  const body = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  try {
    const key = await importKey(secret);
    const ok = await crypto.subtle.verify("HMAC", key, b64urlToBytes(sig), encoder.encode(body));
    if (!ok) return null;
    const payload = JSON.parse(decoder.decode(b64urlToBytes(body)));
    if (!payload || typeof payload !== "object") return null;
    if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    if (!payload.id) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(request) {
  const out = {};
  const header = request.headers.get("Cookie") || "";
  header.split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!k) return;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  });
  return out;
}

// 返回 { id, name, avatar, discordId, verified } 或 null
export async function getUser(request, env) {
  const token = parseCookies(request)[COOKIE_NAME];
  if (!token) return null;
  const payload = await verifyToken(token, env.SESSION_SECRET);
  if (!payload) return null;
  return {
    id: payload.id,
    name: payload.name || "匿名",
    avatar: payload.avatar || "",
    discordId: String(payload.discordId || payload.id),
    verified: payload.verified === true,
  };
}

// Pages 域跨域读取会话 cookie 必须是 SameSite=None; Secure
export function sessionCookie(token, ttl = SESSION_TTL) {
  return [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    `Max-Age=${ttl}`,
    "HttpOnly",
    "Secure",
    "SameSite=None",
  ].join("; ");
}

export function clearedSessionCookie() {
  return `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None`;
}

export function stateCookie(state) {
  return [
    `plaza_oauth_state=${encodeURIComponent(state)}`,
    "Path=/auth",
    "Max-Age=600",
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
  ].join("; ");
}

export function clearedStateCookie() {
  return "plaza_oauth_state=; Path=/auth; Max-Age=0; HttpOnly; Secure; SameSite=Lax";
}
