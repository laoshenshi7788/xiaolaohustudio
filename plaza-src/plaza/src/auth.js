// Discord OAuth2 登录 + 服务器/身份组校验

import {
  clearedSessionCookie,
  clearedStateCookie,
  parseCookies,
  randomHex,
  sessionCookie,
  signToken,
  stateCookie,
} from "./session.js";
import { fail, redirect } from "./http.js";

const DISCORD_API = "https://discord.com/api";

function baseUrl(request, env) {
  const configured = (env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
  return configured || new URL(request.url).origin;
}

function avatarUrl(user) {
  if (user.avatar) {
    const ext = String(user.avatar).startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=128`;
  }
  const index = Number((BigInt(user.id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

function deny(request, reason) {
  // 跳回前端根路由，由登录门显示「未通过服务器验证」对应文案
  return withCookies(redirect(`/?denied=${encodeURIComponent(reason)}`), [clearedStateCookie()]);
}

// 302 上追加多个 Set-Cookie（Headers 里同名头要用 append）
function withCookies(response, cookies) {
  const headers = new Headers(response.headers);
  cookies.forEach((c) => headers.append("Set-Cookie", c));
  return new Response(response.body, { status: response.status, headers });
}

async function readJson(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// GET /auth/discord
export async function authStart(request, env) {
  if (!env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET) {
    return fail("服务器未配置 Discord 登录凭据", 500);
  }
  const state = randomHex(16);
  const params = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    response_type: "code",
    // guilds.members.read：用用户自己的 token 就能读他在指定服务器里的成员信息（含身份组），无需 bot
    scope: "identify guilds guilds.members.read",
    state,
    redirect_uri: `${baseUrl(request, env)}/auth/discord/callback`,
    prompt: "consent",
  });
  return redirect(`https://discord.com/oauth2/authorize?${params.toString()}`, {
    "Set-Cookie": stateCookie(state),
  });
}

// GET /auth/discord/callback
export async function authCallback(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookies = parseCookies(request);
  const expected = cookies.plaza_oauth_state;

  if (url.searchParams.get("error")) return deny(request, "cancelled");
  if (!code) return deny(request, "oauth_failed");
  if (!state || !expected || state !== expected) return deny(request, "state_mismatch");
  if (!env.GUILD_ID) return deny(request, "server_misconfigured");

  const redirectUri = `${baseUrl(request, env)}/auth/discord/callback`;

  // 1) code -> access_token
  let tokenData;
  try {
    const res = await fetch(`${DISCORD_API}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.DISCORD_CLIENT_ID,
        client_secret: env.DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      }).toString(),
    });
    tokenData = await readJson(res);
  } catch {
    return deny(request, "oauth_failed");
  }
  if (!tokenData || !tokenData.access_token) return deny(request, "oauth_failed");

  const authHeader = { Authorization: `Bearer ${tokenData.access_token}` };

  // 2) 当前用户
  let user = null;
  try {
    const userRes = await fetch(`${DISCORD_API}/users/@me`, { headers: authHeader });
    if (userRes.ok) user = await readJson(userRes);
  } catch {
    return deny(request, "oauth_failed");
  }
  if (!user || !user.id) return deny(request, "oauth_failed");

  // 3) 用 guilds.members.read 直接查该服务器的成员信息（404 = 不在这个服务器）
  let member = null;
  let memberStatus = 0;
  try {
    const res = await fetch(`${DISCORD_API}/users/@me/guilds/${env.GUILD_ID}/member`, {
      headers: authHeader,
    });
    memberStatus = res.status;
    if (res.ok) member = await readJson(res);
  } catch {
    return deny(request, "member_check_failed");
  }
  if (memberStatus === 404) return deny(request, "not_in_guild");
  if (!member) {
    // 401 说明授权已失效；429 是限流；其它情况按接口异常处理
    return deny(request, memberStatus === 401 ? "oauth_failed" : "member_check_failed");
  }

  // 4) 还没通过服务器成员筛选的（Membership Screening / 规则确认），一律拒绝
  //    pending=true 表示「在服务器里但还没完成验证」
  if (member.pending === true) return deny(request, "pending_verification");

  // 5) 可选：身份组校验（比如只放行拿到「已验证」身份组的人）
  const requiredRole = (env.REQUIRED_ROLE_ID || "").trim();
  if (requiredRole) {
    const roles = Array.isArray(member.roles) ? member.roles.map(String) : [];
    if (!roles.includes(String(requiredRole))) return deny(request, "no_role");
  }

  // 6) 签发会话（通过上面全部成员校验即视为已验证）
  const payload = {
    id: String(user.id),
    discordId: String(user.id),
    username: user.username || "",
    name: user.global_name || user.username || "匿名",
    avatar: avatarUrl(user),
    verified: true,
    exp: Date.now() + 7 * 24 * 3600 * 1000,
  };
  const token = await signToken(payload, env.SESSION_SECRET);

  // 回到前端根路由（生产即 https://xiaolaohustudio.cc.cd/?login=ok）
  const home = new URL("/", baseUrl(request, env));
  home.searchParams.set("login", "ok");
  return withCookies(redirect(home.toString()), [sessionCookie(token), clearedStateCookie()]);
}

// GET /auth/logout
export async function authLogout() {
  return redirect("/", { "Set-Cookie": clearedSessionCookie(), "Cache-Control": "no-store" });
}
