/**
 * Obsqura Admin Panel — Cloudflare Worker Backend
 *
 * Required Secrets (set via `wrangler secret put <NAME>` or Cloudflare Dashboard):
 *   - ADMIN_PASSWORD : Single admin login password
 *   - GITHUB_TOKEN   : Fine-grained GitHub PAT scoped to this single repo (Contents: Read & write)
 *   - SESSION_SECRET : Random 32+ character secret used to HMAC-sign session tokens
 *
 * Required Vars (configured in wrangler.toml):
 *   - ALLOWED_ORIGIN : Exact origin of your GitHub Pages site (e.g. https://ayushkumarjha-dev.github.io)
 *   - GITHUB_OWNER   : GitHub username/owner
 *   - GITHUB_REPO    : Repository name
 *   - GITHUB_BRANCH  : Target branch (default: main)
 */

const SESSION_TTL_SECONDS = 2 * 60 * 60; // 2 hours
const MAX_FAILED_ATTEMPTS = 5;
const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const BLOCK_DURATION_MS = 15 * 60 * 1000; // 15 minutes
const FAILED_LOGIN_DELAY_MS = 600;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_POST_BYTES = 512 * 1024; // 512 KB

// In-memory fallback rate limiter (per Worker isolate)
const memoryRateLimit = new Map();

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Enforce HTTPS outside local development
    if (
      url.protocol !== "https:" &&
      url.hostname !== "localhost" &&
      url.hostname !== "127.0.0.1"
    ) {
      return jsonResponse({ error: "HTTPS is required." }, 400, request, env);
    }

    // Handle CORS preflight
    if (request.method === "OPTIONS") {
      return handleCorsPreflight(request, env);
    }

    // Strict origin check for cross-origin requests
    const origin = request.headers.get("Origin");
    const allowedOrigin = normalizeOrigin(env.ALLOWED_ORIGIN);
    if (origin && origin !== allowedOrigin) {
      return jsonResponse(
        { error: "Origin not allowed." },
        403,
        request,
        env
      );
    }

    // Public health check endpoint (returns no sensitive info)
    if (
      request.method === "GET" &&
      (url.pathname === "/" || url.pathname === "/health")
    ) {
      return jsonResponse(
        { ok: true, service: "obsqura-admin-worker" },
        200,
        request,
        env
      );
    }

    // Validate Worker configuration
    const configError = validateEnv(env);
    if (configError) {
      return jsonResponse({ error: configError }, 500, request, env);
    }

    // Public login endpoint
    if (request.method === "POST" && url.pathname === "/login") {
      return handleLogin(request, env);
    }

    // All other endpoints require a valid signed session token
    const session = await verifySessionFromRequest(request, env);
    if (!session.ok) {
      return jsonResponse(
        { error: session.error || "Unauthorized." },
        401,
        request,
        env
      );
    }

    try {
      if (request.method === "GET" && url.pathname === "/posts") {
        return await handleListPosts(request, env);
      }

      if (request.method === "GET" && url.pathname === "/post") {
        return await handleGetPost(request, url, env);
      }

      if (request.method === "POST" && url.pathname === "/publish") {
        return await handlePublishPost(request, env);
      }

      if (request.method === "POST" && url.pathname === "/delete") {
        return await handleDeletePost(request, env);
      }

      if (request.method === "POST" && url.pathname === "/upload-image") {
        return await handleUploadImage(request, env);
      }

      if (request.method === "GET" && url.pathname === "/images") {
        return await handleListImages(request, env);
      }

      return jsonResponse({ error: "Not found." }, 404, request, env);
    } catch (err) {
      const status = err.statusCode || 500;
      return jsonResponse(
        { error: err.message || "Internal server error." },
        status,
        request,
        env
      );
    }
  },
};

/* ============================================================================
 * Configuration & Security Headers
 * ========================================================================== */

function normalizeOrigin(value) {
  return String(value || "")
    .trim()
    .replace(/\/+$/, "");
}

function validateEnv(env) {
  if (!env.ALLOWED_ORIGIN) return "Server misconfigured: ALLOWED_ORIGIN missing.";
  if (!env.GITHUB_OWNER || !env.GITHUB_REPO) {
    return "Server misconfigured: GITHUB_OWNER or GITHUB_REPO missing.";
  }
  if (!env.ADMIN_PASSWORD) return "Server misconfigured: ADMIN_PASSWORD secret missing.";
  if (!env.GITHUB_TOKEN) return "Server misconfigured: GITHUB_TOKEN secret missing.";
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 16) {
    return "Server misconfigured: SESSION_SECRET secret missing or too short.";
  }
  return null;
}

function buildHeaders(request, env, extra = {}) {
  const origin = request.headers.get("Origin");
  const allowedOrigin = normalizeOrigin(env.ALLOWED_ORIGIN);

  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
    "Vary": "Origin",
    ...extra,
  });

  if (origin && origin === allowedOrigin) {
    headers.set("Access-Control-Allow-Origin", allowedOrigin);
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  }

  return headers;
}

function jsonResponse(data, status, request, env, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: buildHeaders(request, env, extraHeaders),
  });
}

function handleCorsPreflight(request, env) {
  const origin = request.headers.get("Origin");
  const allowedOrigin = normalizeOrigin(env.ALLOWED_ORIGIN);
  if (!origin || origin !== allowedOrigin) {
    return new Response(null, { status: 403 });
  }
  return new Response(null, {
    status: 204,
    headers: buildHeaders(request, env, {
      "Access-Control-Max-Age": "86400",
    }),
  });
}

/* ============================================================================
 * Auth, Constant-Time Comparison, Rate Limiting & HMAC Session Tokens
 * ========================================================================== */

async function constantTimeEqualStrings(a, b) {
  // Hash both strings to fixed 32-byte SHA-256 digests so comparison timing
  // never leaks password length or prefix matches.
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(String(a))),
    crypto.subtle.digest("SHA-256", encoder.encode(String(b))),
  ]);
  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

async function getRateRecord(ip, env) {
  const key = `rl:${ip}`;
  if (env.RATE_LIMIT_KV) {
    const raw = await env.RATE_LIMIT_KV.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return memoryRateLimit.get(key) || null;
}

async function setRateRecord(ip, record, env) {
  const key = `rl:${ip}`;
  if (env.RATE_LIMIT_KV) {
    const ttlSeconds = Math.ceil(
      Math.max(RATE_WINDOW_MS, BLOCK_DURATION_MS) / 1000
    );
    await env.RATE_LIMIT_KV.put(key, JSON.stringify(record), {
      expirationTtl: ttlSeconds,
    });
  } else {
    memoryRateLimit.set(key, record);
    if (memoryRateLimit.size > 1000) {
      const firstKey = memoryRateLimit.keys().next().value;
      memoryRateLimit.delete(firstKey);
    }
  }
}

async function clearRateRecord(ip, env) {
  const key = `rl:${ip}`;
  if (env.RATE_LIMIT_KV) {
    await env.RATE_LIMIT_KV.delete(key);
  } else {
    memoryRateLimit.delete(key);
  }
}

async function handleLogin(request, env) {
  const ip =
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For") ||
    "unknown";
  const now = Date.now();

  const existing = await getRateRecord(ip, env);
  if (existing && existing.blockedUntil && existing.blockedUntil > now) {
    const retryAfterSec = Math.ceil((existing.blockedUntil - now) / 1000);
    return jsonResponse(
      {
        error: `Too many failed login attempts. Try again in ${Math.ceil(
          retryAfterSec / 60
        )} minute(s).`,
        retryAfter: retryAfterSec,
      },
      429,
      request,
      env,
      { "Retry-After": String(retryAfterSec) }
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body." }, 400, request, env);
  }

  const password = typeof body?.password === "string" ? body.password : "";
  if (!password) {
    return jsonResponse({ error: "Password is required." }, 400, request, env);
  }

  const valid = await constantTimeEqualStrings(password, env.ADMIN_PASSWORD);
  if (!valid) {
    await sleep(FAILED_LOGIN_DELAY_MS);
    const withinWindow =
      existing && existing.firstAttemptAt && now - existing.firstAttemptAt < RATE_WINDOW_MS;
    const attempts = withinWindow ? existing.attempts + 1 : 1;
    const firstAttemptAt = withinWindow ? existing.firstAttemptAt : now;
    const blockedUntil =
      attempts >= MAX_FAILED_ATTEMPTS ? now + BLOCK_DURATION_MS : 0;

    await setRateRecord(ip, { attempts, firstAttemptAt, blockedUntil }, env);

    if (blockedUntil > 0) {
      const retryAfterSec = Math.ceil(BLOCK_DURATION_MS / 1000);
      return jsonResponse(
        {
          error:
            "Too many failed login attempts. Temporarily blocked for 15 minutes.",
          retryAfter: retryAfterSec,
        },
        429,
        request,
        env,
        { "Retry-After": String(retryAfterSec) }
      );
    }

    return jsonResponse(
      {
        error: "Invalid password.",
        attemptsRemaining: Math.max(0, MAX_FAILED_ATTEMPTS - attempts),
      },
      401,
      request,
      env
    );
  }

  await clearRateRecord(ip, env);
  const { token, expiresAt } = await createSessionToken(env.SESSION_SECRET);
  return jsonResponse(
    {
      token,
      expiresAt,
      expiresIn: SESSION_TTL_SECONDS,
    },
    200,
    request,
    env
  );
}

async function importHmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function createSessionToken(secret) {
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAtSec = nowSec + SESSION_TTL_SECONDS;
  const payload = {
    sub: "admin",
    iat: nowSec,
    exp: expiresAtSec,
    jti: crypto.randomUUID(),
  };

  const payloadB64 = base64UrlEncodeBytes(
    encoder.encode(JSON.stringify(payload))
  );
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(payloadB64)
  );
  const sigB64 = base64UrlEncodeBytes(new Uint8Array(signature));

  return {
    token: `${payloadB64}.${sigB64}`,
    expiresAt: expiresAtSec * 1000,
  };
}

async function verifySessionFromRequest(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) {
    return { ok: false, error: "Missing Bearer token." };
  }
  const token = auth.slice(7).trim();
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, error: "Malformed session token." };
  }

  const [payloadB64, sigB64] = parts;
  try {
    const key = await importHmacKey(env.SESSION_SECRET);
    const sigBytes = base64UrlDecodeToBytes(sigB64);
    const validSig = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes,
      encoder.encode(payloadB64)
    );
    if (!validSig) {
      return { ok: false, error: "Invalid session signature." };
    }

    const payloadJson = decoder.decode(base64UrlDecodeToBytes(payloadB64));
    const payload = JSON.parse(payloadJson);
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.sub !== "admin" || typeof payload.exp !== "number") {
      return { ok: false, error: "Invalid session payload." };
    }
    if (payload.exp <= nowSec) {
      return { ok: false, error: "Session expired. Please log in again." };
    }

    return { ok: true, payload };
  } catch {
    return { ok: false, error: "Invalid session token." };
  }
}

/* ============================================================================
 * Path Validation & Sanitization
 * ========================================================================== */

function hasUnsafePathChars(path) {
  if (typeof path !== "string" || !path) return true;
  if (path.includes("..") || path.includes("\\") || path.includes("\0")) return true;
  if (path.startsWith("/") || path.endsWith("/")) return true;
  try {
    const decoded = decodeURIComponent(path);
    if (decoded.includes("..") || decoded.includes("\\") || decoded.includes("\0")) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

function validateExistingPostPath(path) {
  if (hasUnsafePathChars(path)) return false;
  return /^_posts\/[A-Za-z0-9._-]+\.(md|markdown)$/.test(path);
}

function validatePublishPostPath(path) {
  if (hasUnsafePathChars(path)) return false;
  return /^_posts\/\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.(md|markdown)$/.test(
    path
  );
}

function validateImageDirectory(year, month) {
  return /^\d{4}$/.test(year) && /^(0[1-9]|1[0-2])$/.test(month);
}

function sanitizeSlug(raw) {
  return String(raw || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function extractSlugFromPostPath(path) {
  const filename = path.split("/").pop() || "";
  return filename
    .replace(/^\d{4}-\d{2}-\d{2}-/, "")
    .replace(/\.(md|markdown)$/i, "")
    .toLowerCase();
}

/* ============================================================================
 * Post Handlers
 * ========================================================================== */

async function handleListPosts(request, env) {
  const branch = env.GITHUB_BRANCH || "main";
  const posts = await fetchAllPostsMetadata(env, branch);
  return jsonResponse({ posts }, 200, request, env);
}

async function handleGetPost(request, url, env) {
  const path = url.searchParams.get("path") || "";
  if (!validateExistingPostPath(path)) {
    return jsonResponse({ error: "Invalid post path." }, 400, request, env);
  }

  const branch = env.GITHUB_BRANCH || "main";
  const file = await githubGetContent(env, path, branch);
  if (!file) {
    return jsonResponse({ error: "Post not found." }, 404, request, env);
  }

  const rawContent = decodeBase64Utf8(file.content || "");
  return jsonResponse(
    {
      path: file.path,
      sha: file.sha,
      content: rawContent,
    },
    200,
    request,
    env
  );
}

async function handlePublishPost(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body." }, 400, request, env);
  }

  const path = typeof body?.path === "string" ? body.path.trim() : "";
  const originalPath =
    typeof body?.originalPath === "string" ? body.originalPath.trim() : "";
  const content = typeof body?.content === "string" ? body.content : "";
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  const mode = body?.mode === "edit" ? "edit" : "create";

  if (!validatePublishPostPath(path)) {
    return jsonResponse(
      {
        error:
          "Invalid post path. Must be _posts/YYYY-MM-DD-slug.md using lowercase letters, digits, and hyphens.",
      },
      400,
      request,
      env
    );
  }

  if (originalPath && !validateExistingPostPath(originalPath)) {
    return jsonResponse(
      { error: "Invalid originalPath." },
      400,
      request,
      env
    );
  }

  if (!content.trim() || !content.startsWith("---")) {
    return jsonResponse(
      { error: "Post content must include valid YAML front matter." },
      400,
      request,
      env
    );
  }

  if (encoder.encode(content).byteLength > MAX_POST_BYTES) {
    return jsonResponse(
      { error: "Post content exceeds maximum allowed size (512 KB)." },
      413,
      request,
      env
    );
  }

  const branch = env.GITHUB_BRANCH || "main";

  // Server-side duplicate slug check (ignoring YYYY-MM-DD- date prefix)
  const targetSlug = extractSlugFromPostPath(path);
  const existingPosts = await fetchAllPostsMetadata(env, branch);
  const conflictingPost = existingPosts.find((p) => {
    if (mode === "edit" && p.path === (originalPath || path)) return false;
    if (p.path === path) return false;
    return p.slug === targetSlug;
  });

  if (conflictingPost) {
    return jsonResponse(
      {
        error: `Duplicate slug "${targetSlug}" already exists in ${conflictingPost.path}.`,
      },
      409,
      request,
      env
    );
  }

  // If creating a new post, also block overwriting an existing file at the exact same path
  if (mode === "create") {
    const existingAtPath = await githubGetContent(env, path, branch);
    if (existingAtPath) {
      return jsonResponse(
        { error: `A post already exists at ${path}.` },
        409,
        request,
        env
      );
    }
  }

  const safeTitle = (title || targetSlug).replace(/[\r\n]+/g, " ").slice(0, 120);
  const commitMessage = `Admin: publish ${safeTitle}`;
  const encodedContent = encodeBase64Utf8(content);

  const commitResult = await commitPutWithRetry(env, {
    path,
    message: commitMessage,
    contentBase64: encodedContent,
    branch,
    requireExisting: false,
  });

  // If post was renamed/re-dated during edit, delete the old file after saving the new one
  if (mode === "edit" && originalPath && originalPath !== path) {
    const oldFilename = originalPath.split("/").pop();
    await commitDeleteWithRetry(env, {
      path: originalPath,
      message: `Admin: rename post (remove ${oldFilename})`,
      branch,
    });
  }

  return jsonResponse(
    {
      ok: true,
      path,
      sha: commitResult.content?.sha || null,
      commitSha: commitResult.commit?.sha || null,
    },
    200,
    request,
    env
  );
}

async function handleDeletePost(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body." }, 400, request, env);
  }

  const path = typeof body?.path === "string" ? body.path.trim() : "";
  if (!validateExistingPostPath(path)) {
    return jsonResponse({ error: "Invalid post path." }, 400, request, env);
  }

  const branch = env.GITHUB_BRANCH || "main";
  const filename = path.split("/").pop();

  await commitDeleteWithRetry(env, {
    path,
    message: `Admin: delete ${filename}`,
    branch,
  });

  return jsonResponse({ ok: true, deleted: path }, 200, request, env);
}

/* ============================================================================
 * Image Upload & Listing Handlers
 * ========================================================================== */

async function handleUploadImage(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body." }, 400, request, env);
  }

  const rawFilename =
    typeof body?.filename === "string" ? body.filename.trim() : "";
  const mimeType =
    typeof body?.mimeType === "string" ? body.mimeType.trim().toLowerCase() : "";
  const dataBase64 =
    typeof body?.dataBase64 === "string" ? body.dataBase64.trim() : "";
  const year = typeof body?.year === "string" ? body.year.trim() : "";
  const month = typeof body?.month === "string" ? body.month.trim() : "";

  const now = new Date();
  const targetYear = validateImageDirectory(year, month)
    ? year
    : String(now.getUTCFullYear());
  const targetMonth = validateImageDirectory(year, month)
    ? month
    : String(now.getUTCMonth() + 1).padStart(2, "0");

  const allowedTypes = {
    "image/webp": "webp",
    "image/png": "png",
    "image/jpeg": "jpg",
  };
  const ext = allowedTypes[mimeType];
  if (!ext) {
    return jsonResponse(
      { error: "Unsupported image type. Allowed: WebP, PNG, JPEG." },
      400,
      request,
      env
    );
  }

  if (!dataBase64) {
    return jsonResponse({ error: "Missing image data." }, 400, request, env);
  }

  let bytes;
  try {
    bytes = base64ToUint8Array(dataBase64);
  } catch {
    return jsonResponse({ error: "Invalid base64 image data." }, 400, request, env);
  }

  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
    return jsonResponse(
      {
        error: `Image size must be between 1 byte and ${
          MAX_IMAGE_BYTES / (1024 * 1024)
        } MB.`,
      },
      413,
      request,
      env
    );
  }

  if (!verifyImageMagicBytes(bytes, mimeType)) {
    return jsonResponse(
      { error: "Image file content does not match its declared MIME type." },
      400,
      request,
      env
    );
  }

  const baseNameRaw = rawFilename.replace(/\.[a-z0-9]+$/i, "");
  const safeStem = sanitizeSlug(baseNameRaw).slice(0, 64) || "image";
  const branch = env.GITHUB_BRANCH || "main";
  const dir = `assets/images/${targetYear}/${targetMonth}`;

  // Ensure unique filename so existing images are never overwritten
  let candidateName = `${safeStem}.${ext}`;
  let candidatePath = `${dir}/${candidateName}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = await githubGetContent(env, candidatePath, branch);
    if (!existing) break;
    const suffix = crypto.randomUUID().slice(0, 6);
    candidateName = `${safeStem}-${suffix}.${ext}`;
    candidatePath = `${dir}/${candidateName}`;
  }

  const cleanBase64 = dataBase64.replace(/\s+/g, "");
  const commitResult = await commitPutWithRetry(env, {
    path: candidatePath,
    message: `Admin: upload image ${candidateName}`,
    contentBase64: cleanBase64,
    branch,
    requireExisting: false,
  });

  return jsonResponse(
    {
      ok: true,
      path: `/${candidatePath}`,
      repoPath: candidatePath,
      sha: commitResult.content?.sha || null,
      size: bytes.byteLength,
    },
    200,
    request,
    env
  );
}

async function handleListImages(request, env) {
  const branch = env.GITHUB_BRANCH || "main";
  const data = await githubRequest(
    env,
    `/repos/${enc(env.GITHUB_OWNER)}/${enc(env.GITHUB_REPO)}/git/trees/${enc(
      branch
    )}?recursive=1`
  );
  const tree = Array.isArray(data?.tree) ? data.tree : [];
  const images = tree
    .filter(
      (item) =>
        item.type === "blob" &&
        /^assets\/images\/.+\.(webp|png|jpe?g|gif|svg)$/i.test(item.path)
    )
    .map((item) => ({
      path: `/${item.path}`,
      repoPath: item.path,
      size: item.size || 0,
    }))
    .reverse();

  return jsonResponse({ images }, 200, request, env);
}

function verifyImageMagicBytes(bytes, mimeType) {
  if (bytes.length < 12) return false;
  if (mimeType === "image/webp") {
    // RIFF....WEBP
    return (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    );
  }
  if (mimeType === "image/png") {
    return (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    );
  }
  if (mimeType === "image/jpeg") {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  return false;
}

/* ============================================================================
 * GitHub API Helpers (REST Contents API + GraphQL Metadata Fetch + Retry)
 * ========================================================================== */

function enc(segment) {
  return encodeURIComponent(segment);
}

function githubHeaders(env) {
  return {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "Obsqura-Admin-Worker/1.0",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function githubRequest(env, apiPath, options = {}) {
  const res = await fetch(`https://api.github.com${apiPath}`, {
    ...options,
    headers: {
      ...githubHeaders(env),
      ...(options.headers || {}),
    },
  });

  if (res.status === 404) {
    return null;
  }

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const msg = json?.message || `GitHub API error (${res.status})`;
    const err = new Error(msg);
    err.statusCode = res.status;
    throw err;
  }

  return json;
}

async function githubGetContent(env, repoPath, branch) {
  const encodedPath = repoPath.split("/").map(enc).join("/");
  return githubRequest(
    env,
    `/repos/${enc(env.GITHUB_OWNER)}/${enc(
      env.GITHUB_REPO
    )}/contents/${encodedPath}?ref=${enc(branch)}`
  );
}

async function commitPutWithRetry(
  env,
  { path, message, contentBase64, branch, requireExisting }
) {
  const encodedPath = path.split("/").map(enc).join("/");
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const current = await githubGetContent(env, path, branch);
    if (requireExisting && !current) {
      const err = new Error(`Target file not found: ${path}`);
      err.statusCode = 404;
      throw err;
    }

    const body = {
      message,
      content: contentBase64,
      branch,
    };
    if (current?.sha) {
      body.sha = current.sha;
    }

    try {
      const res = await fetch(
        `https://api.github.com/repos/${enc(env.GITHUB_OWNER)}/${enc(
          env.GITHUB_REPO
        )}/contents/${encodedPath}`,
        {
          method: "PUT",
          headers: {
            ...githubHeaders(env),
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        }
      );

      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        return data;
      }

      // 409 Conflict (concurrent push e.g. daily Action) or 422 SHA mismatch -> retry
      if ((res.status === 409 || res.status === 422) && attempt < maxAttempts) {
        await sleep(300 * attempt);
        continue;
      }

      const err = new Error(
        data?.message || `GitHub commit failed (${res.status})`
      );
      err.statusCode = res.status;
      throw err;
    } catch (err) {
      if (attempt < maxAttempts && (err.statusCode === 409 || err.statusCode === 422)) {
        await sleep(300 * attempt);
        continue;
      }
      throw err;
    }
  }
}

async function commitDeleteWithRetry(env, { path, message, branch }) {
  const encodedPath = path.split("/").map(enc).join("/");
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const current = await githubGetContent(env, path, branch);
    if (!current || !current.sha) {
      const err = new Error(`Post not found: ${path}`);
      err.statusCode = 404;
      throw err;
    }

    const res = await fetch(
      `https://api.github.com/repos/${enc(env.GITHUB_OWNER)}/${enc(
        env.GITHUB_REPO
      )}/contents/${encodedPath}`,
      {
        method: "DELETE",
        headers: {
          ...githubHeaders(env),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message,
          sha: current.sha,
          branch,
        }),
      }
    );

    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      return data;
    }

    if ((res.status === 409 || res.status === 422) && attempt < maxAttempts) {
      await sleep(300 * attempt);
      continue;
    }

    const err = new Error(
      data?.message || `GitHub delete failed (${res.status})`
    );
    err.statusCode = res.status;
    throw err;
  }
}

async function fetchAllPostsMetadata(env, branch) {
  // Primary path: single GraphQL call to read _posts tree + blob text
  const query = `
    query($owner: String!, $repo: String!, $expr: String!) {
      repository(owner: $owner, name: $repo) {
        object(expression: $expr) {
          ... on Tree {
            entries {
              name
              oid
              object {
                ... on Blob {
                  text
                }
              }
            }
          }
        }
      }
    }
  `;

  try {
    const gqlRes = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: {
        ...githubHeaders(env),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query,
        variables: {
          owner: env.GITHUB_OWNER,
          repo: env.GITHUB_REPO,
          expr: `${branch}:_posts`,
        },
      }),
    });

    if (gqlRes.ok) {
      const gqlData = await gqlRes.json();
      const entries = gqlData?.data?.repository?.object?.entries;
      if (Array.isArray(entries)) {
        const nowMs = Date.now();
        return entries
          .filter((e) => /\.(md|markdown)$/i.test(e.name))
          .map((e) => {
            const path = `_posts/${e.name}`;
            const text = e.object?.text || "";
            const fm = parseFrontMatterSummary(text);
            const filenameDate = extractDateFromFilename(e.name);
            const dateStr = fm.date || (filenameDate ? `${filenameDate} 00:00:00 +0530` : "");
            const dateMs = parseJekyllDateMs(dateStr);

            let status = "published";
            if (fm.published === false) {
              status = "draft";
            } else if (dateMs && dateMs > nowMs) {
              status = "scheduled";
            }

            return {
              path,
              filename: e.name,
              sha: e.oid,
              slug: extractSlugFromPostPath(path),
              title: fm.title || extractSlugFromPostPath(path).replace(/-/g, " "),
              date: dateStr,
              dateMs: dateMs || 0,
              author: fm.author || "",
              categories: fm.categories || [],
              tags: fm.tags || [],
              image: fm.image || null,
              description: fm.description || "",
              published: fm.published !== false,
              status,
            };
          })
          .sort((a, b) => b.dateMs - a.dateMs || b.filename.localeCompare(a.filename));
      }
    }
  } catch {
    // Fall through to REST fallback
  }

  // Fallback: REST Contents API directory listing (returns filenames + SHAs)
  const list = await githubRequest(
    env,
    `/repos/${enc(env.GITHUB_OWNER)}/${enc(
      env.GITHUB_REPO
    )}/contents/_posts?ref=${enc(branch)}`
  );
  if (!Array.isArray(list)) return [];

  return list
    .filter((item) => /\.(md|markdown)$/i.test(item.name))
    .map((item) => {
      const filenameDate = extractDateFromFilename(item.name);
      const dateStr = filenameDate ? `${filenameDate} 00:00:00 +0530` : "";
      const dateMs = parseJekyllDateMs(dateStr);
      return {
        path: item.path,
        filename: item.name,
        sha: item.sha,
        slug: extractSlugFromPostPath(item.path),
        title: extractSlugFromPostPath(item.path).replace(/-/g, " "),
        date: dateStr,
        dateMs: dateMs || 0,
        author: "",
        categories: [],
        tags: [],
        image: null,
        description: "",
        published: true,
        status: dateMs && dateMs > Date.now() ? "scheduled" : "published",
      };
    })
    .sort((a, b) => b.dateMs - a.dateMs || b.filename.localeCompare(a.filename));
}

function extractDateFromFilename(filename) {
  const m = filename.match(/^(\d{4}-\d{2}-\d{2})-/);
  return m ? m[1] : "";
}

function parseJekyllDateMs(dateStr) {
  if (!dateStr) return 0;
  // Convert "YYYY-MM-DD HH:MM:SS +0530" -> "YYYY-MM-DDTHH:MM:SS+05:30"
  const m = String(dateStr)
    .trim()
    .match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}(?::\d{2})?))?(?:\s*([+-]\d{2}:?\d{2}|Z))?$/);
  if (m) {
    const datePart = m[1];
    const timePart = m[2] ? (m[2].length === 5 ? `${m[2]}:00` : m[2]) : "00:00:00";
    let tz = m[3] || "+05:30";
    if (/^[+-]\d{4}$/.test(tz)) {
      tz = `${tz.slice(0, 3)}:${tz.slice(3)}`;
    }
    const ms = Date.parse(`${datePart}T${timePart}${tz}`);
    if (!Number.isNaN(ms)) return ms;
  }
  const fallback = Date.parse(dateStr);
  return Number.isNaN(fallback) ? 0 : fallback;
}

function parseFrontMatterSummary(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const yaml = match[1];
  const lines = yaml.split(/\r?\n/);
  const result = {};

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*#/.test(line) || !line.trim()) continue;

    const topMatch = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!topMatch) continue;
    const key = topMatch[1];
    const rawVal = topMatch[2].trim();

    if (key === "title" || key === "description" || key === "author" || key === "date") {
      result[key] = unquoteYaml(rawVal);
    } else if (key === "published") {
      result.published = rawVal.toLowerCase() !== "false";
    } else if (key === "categories" || key === "tags") {
      if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
        result[key] = rawVal
          .slice(1, -1)
          .split(",")
          .map((s) => unquoteYaml(s.trim()))
          .filter(Boolean);
      } else if (!rawVal) {
        const list = [];
        while (i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1])) {
          i++;
          list.push(unquoteYaml(lines[i].replace(/^\s+-\s+/, "").trim()));
        }
        result[key] = list;
      } else {
        result[key] = [unquoteYaml(rawVal)];
      }
    } else if (key === "image") {
      if (rawVal) {
        result.image = { path: unquoteYaml(rawVal), alt: "" };
      } else {
        const imgObj = { path: "", alt: "" };
        while (i + 1 < lines.length && /^\s{2,}[A-Za-z0-9_]+:/.test(lines[i + 1])) {
          i++;
          const sub = lines[i].match(/^\s+([A-Za-z0-9_]+):\s*(.*)$/);
          if (sub && (sub[1] === "path" || sub[1] === "alt")) {
            imgObj[sub[1]] = unquoteYaml(sub[2].trim());
          }
        }
        result.image = imgObj;
      }
    }
  }
  return result;
}

function unquoteYaml(val) {
  if (!val) return "";
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    const inner = val.slice(1, -1);
    return val.startsWith('"')
      ? inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\")
      : inner.replace(/''/g, "'");
  }
  return val;
}

/* ============================================================================
 * Encoding & Misc Helpers
 * ========================================================================== */

function encodeBase64Utf8(str) {
  const bytes = encoder.encode(str);
  return uint8ArrayToBase64(bytes);
}

function decodeBase64Utf8(b64) {
  const bytes = base64ToUint8Array(b64);
  return decoder.decode(bytes);
}

function uint8ArrayToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64) {
  const clean = b64.replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64UrlEncodeBytes(bytes) {
  return uint8ArrayToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64UrlDecodeToBytes(b64Url) {
  let b64 = b64Url.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  return base64ToUint8Array(b64);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
