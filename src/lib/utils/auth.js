import crypto from "crypto";
import bcrypt from "bcryptjs";

export const ADMIN_SESSION_COOKIE = "admin_session";
const SESSION_TTL_SECONDS = 5 * 24 * 60 * 60; // 5 days
const BCRYPT_ROUNDS = 12;

// Fallback ephemeral secret only if neither ADMIN_SESSION_SECRET nor MONGODB_URI is set
let ephemeralSecret = null;
let warnedMissingSecret = false;

function getSessionSecret() {
  if (process.env.ADMIN_SESSION_SECRET && process.env.ADMIN_SESSION_SECRET.length >= 16) {
    return Buffer.from(process.env.ADMIN_SESSION_SECRET, "utf8");
  }

  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    console.warn(
      "[auth] ADMIN_SESSION_SECRET is not set. Set a strong random ADMIN_SESSION_SECRET (>= 32 chars) in your environment."
    );
  }

  if (process.env.MONGODB_URI) {
    return crypto
      .createHmac("sha256", "paarsh-admin-session-v1")
      .update(process.env.MONGODB_URI)
      .digest();
  }

  if (!ephemeralSecret) {
    ephemeralSecret = crypto.randomBytes(32);
  }
  return ephemeralSecret;
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, "utf8");
  return buf.toString("base64url");
}

function base64UrlDecode(str) {
  return Buffer.from(str, "base64url").toString("utf8");
}

function signPayload(encodedPayload) {
  return crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");
}

export function createAdminSessionToken(admin) {
  const now = Date.now();
  const payload = {
    sub: String(admin._id),
    email: admin.email,
    role: "admin",
    iat: now,
    exp: now + SESSION_TTL_SECONDS * 1000,
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = signPayload(encodedPayload);
  return `${encodedPayload}.${signature}`;
}

export function verifyAdminSessionToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = signPayload(encodedPayload);
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  const providedBuf = Buffer.from(providedSig, "utf8");
  if (expectedBuf.length !== providedBuf.length) return null;
  if (!crypto.timingSafeEqual(expectedBuf, providedBuf)) return null;

  try {
    const payload = JSON.parse(base64UrlDecode(encodedPayload));
    if (!payload || payload.role !== "admin" || typeof payload.exp !== "number") {
      return null;
    }
    if (Date.now() >= payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function parseCookieHeader(cookieHeader, name) {
  if (!cookieHeader || typeof cookieHeader !== "string") return null;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return null;
}

/**
 * Verifies the admin session cookie from a Request object.
 * Returns the decoded session payload if valid, or null if unauthenticated.
 */
export async function getAdminSession(request) {
  let token = null;

  if (request && request.headers && typeof request.headers.get === "function") {
    token = parseCookieHeader(request.headers.get("cookie"), ADMIN_SESSION_COOKIE);
  }

  return verifyAdminSessionToken(token);
}

/**
 * Route guard: returns a 401 Response if the caller is not an authenticated admin,
 * or null if authorized.
 */
export async function requireAdmin(request) {
  const session = await getAdminSession(request);
  if (!session) {
    return new Response(
      JSON.stringify({ success: false, error: "Unauthorized" }),
      {
        status: 401,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      }
    );
  }
  return null;
}

export function buildSessionCookieHeader(token) {
  const isProd = process.env.NODE_ENV === "production";
  const parts = [
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isProd) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearSessionCookieHeader() {
  const isProd = process.env.NODE_ENV === "production";
  const parts = [
    `${ADMIN_SESSION_COOKIE}=`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isProd) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function isBcryptHash(value) {
  return typeof value === "string" && /^\$2[aby]\$\d{2}\$.{53}$/.test(value);
}

export async function hashPassword(plainPassword) {
  return bcrypt.hash(plainPassword, BCRYPT_ROUNDS);
}

function timingSafeStringEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies a password against either a bcrypt hash or a legacy plaintext password.
 * Returns { valid: boolean, needsRehash: boolean }.
 */
export async function verifyPassword(plainPassword, storedPassword) {
  if (typeof plainPassword !== "string" || typeof storedPassword !== "string") {
    return { valid: false, needsRehash: false };
  }

  if (isBcryptHash(storedPassword)) {
    const valid = await bcrypt.compare(plainPassword, storedPassword);
    return { valid, needsRehash: false };
  }

  const valid = timingSafeStringEqual(plainPassword, storedPassword);
  return { valid, needsRehash: valid };
}

// Simple in-memory login rate limiter (10 failed attempts per 15 minutes per IP)
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const loginAttempts = new Map();

export function getClientIp(request) {
  if (!request?.headers) return "unknown";
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "unknown";
}

export function checkLoginRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now - entry.windowStart >= LOGIN_WINDOW_MS) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    const retryAfterSeconds = Math.ceil((entry.windowStart + LOGIN_WINDOW_MS - now) / 1000);
    return { allowed: false, retryAfterSeconds };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordFailedLogin(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now - entry.windowStart >= LOGIN_WINDOW_MS) {
    loginAttempts.set(ip, { count: 1, windowStart: now });
  } else {
    entry.count += 1;
  }
  // Prevent unbounded growth
  if (loginAttempts.size > 1000) {
    for (const [key, val] of loginAttempts.entries()) {
      if (now - val.windowStart >= LOGIN_WINDOW_MS) {
        loginAttempts.delete(key);
      }
    }
  }
}

export function clearFailedLogins(ip) {
  loginAttempts.delete(ip);
}
