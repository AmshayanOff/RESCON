const path = require("path");
const dotenv = require("dotenv");
// Load Neon-managed root .env.local first, then local backend/.env (process.env always takes precedence).
dotenv.config({ path: path.join(__dirname, "..", ".env.local") });
dotenv.config({ path: path.join(__dirname, ".env") });
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const crypto = require("crypto");
const fs = require("fs");
const QRCode = require("qrcode");
const { createDb } = require("./db");
const { createSurvey } = require("./survey");

const { ADMIN_EMAIL, ADMIN_PASSWORD, JWT_SECRET, FRONTEND_ORIGIN, DATABASE_URL, DATABASE_URL_UNPOOLED } = process.env;
if (!ADMIN_EMAIL || !ADMIN_PASSWORD || !JWT_SECRET) {
  console.error("Missing env vars: ADMIN_EMAIL, ADMIN_PASSWORD and JWT_SECRET are required.");
  process.exit(1);
}

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const DB_FILE = path.join(DATA_DIR, "site.json");

const db = createDb({
  databaseUrl: DATABASE_URL,
  directDatabaseUrl: DATABASE_URL_UNPOOLED,
  dataDir: DATA_DIR,
  uploadDir: UPLOAD_DIR,
  siteFile: DB_FILE,
});

// The password is never stored in plain text after start-up.
const adminEmail = ADMIN_EMAIL.trim().toLowerCase();
const adminHash = bcrypt.hashSync(ADMIN_PASSWORD, 12);

const app = express();
// Number of proxy hops in front of this app. Check /api/survey/myip after deploying (see README).
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS || 1));
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "cross-origin" } }));

const origins = (FRONTEND_ORIGIN || "").split(",").map(s => s.trim().replace(/\/$/, "")).filter(Boolean);
const reEsc = s => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
const wildRe = pat => { const [a, b] = pat.split("*."); return new RegExp("^" + reEsc(a) + "([a-z0-9-]+\\.)+" + reEsc(b) + "$", "i"); };
const originPatterns = origins.map(p => (p.includes("*.") ? wildRe(p) : p));
const originOk = o => !o || originPatterns.some(p => (typeof p === "string" ? p === o : p.test(o)));
app.use(cors({ origin: (o, cb) => cb(null, originOk(o)) }));
app.use(express.json({ limit: "2mb" }));

const asyncHandler = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- auth ----------
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });

const dummyHash = bcrypt.hashSync("not-a-real-password", 12); // keeps login timing equal for unknown emails
app.post("/api/login", loginLimiter, asyncHandler(async (req, res) => {
  const { email, password } = req.body || {};
  const em = String(email || "").trim().toLowerCase(), pw = String(password || "");
  const adminOk = bcrypt.compareSync(pw, adminHash);
  if (em === adminEmail && adminOk) return res.json({ token: jwt.sign({ role: "admin" }, JWT_SECRET, { expiresIn: "8h" }), role: "admin", name: "Admin" });
  const u = await survey.findByEmail(em);
  const userOk = bcrypt.compareSync(pw, u ? u.hash : dummyHash);
  if (u && u.active && userOk) return res.json({ token: jwt.sign({ role: "employee", uid: u.id }, JWT_SECRET, { expiresIn: "8h" }), role: "employee", name: u.name });
  res.status(401).json({ error: "Invalid credentials" });
}));

function requireAdmin(req, res, next) {
  const h = req.headers.authorization || "";
  try {
    const p = jwt.verify(h.replace(/^Bearer /, ""), JWT_SECRET);
    if (p.role === "admin") return next();
  } catch (e) { /* fall through */ }
  res.status(401).json({ error: "Unauthorized" });
}

app.get("/api/me", requireAdmin, (req, res) => res.json({ ok: true }));

// ---------- site content ----------
const KEYS = ["s", "services", "news", "team", "pubs"];

app.get("/api/site", asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-cache");
  res.json(await db.readSite());
}));

app.put("/api/site", requireAdmin, asyncHandler(async (req, res) => {
  const b = req.body;
  if (!b || typeof b !== "object" || Array.isArray(b)) return res.status(400).json({ error: "Invalid body" });
  const out = {};
  for (const k of KEYS) {
    if (!(k in b)) continue;
    const isArr = k !== "s";
    if (isArr ? !Array.isArray(b[k]) : (typeof b[k] !== "object" || Array.isArray(b[k]) || !b[k])) {
      return res.status(400).json({ error: "Invalid field: " + k });
    }
    out[k] = b[k];
  }
  await db.writeSite(out);
  res.json({ ok: true });
}));

// ---------- image uploads ----------
const EXT = { "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp" };
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, !!EXT[file.mimetype]),
});

app.post("/api/upload", requireAdmin, upload.single("file"), asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Only JPG, PNG, GIF or WebP images up to 8 MB" });
  const filename = crypto.randomBytes(16).toString("hex") + EXT[req.file.mimetype];
  await db.saveUpload({ filename, mimeType: req.file.mimetype, buffer: req.file.buffer });
  res.json({ url: "/uploads/" + filename });
}));

app.get("/uploads/:filename", asyncHandler(async (req, res) => {
  const file = await db.getUpload(req.params.filename);
  if (!file) return res.status(404).end();
  res.set("Content-Type", file.mimeType);
  res.set("Cache-Control", "public, max-age=604800");
  res.send(file.data);
}));

// ---------- survey: 12 QR codes, employee logins, one use per device ----------
const BASE_DOMAIN = (process.env.BASE_DOMAIN || "").trim().toLowerCase().replace(/^\./, "");
const survey = createSurvey({
  db,
  file: path.join(DATA_DIR, "survey.json"),
  secret: process.env.IP_SALT || JWT_SECRET,
  maxPerIp: Number(process.env.MAX_RESPONSES_PER_IP) || 1,
  rotateMs: (Number(process.env.QR_ROTATE_SECONDS) || 0) * 1000, // 0 = change only after a scan
  scope: "qr", // each device may scan all QR codes, 1 time per QR code
  windowMs: process.env.IP_WINDOW_HOURS === undefined ? 0 : Number(process.env.IP_WINDOW_HOURS) * 3600 * 1000, // 0 = for life
});
const surveyLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false });

// Which employee's subdomain is this visitor on? Read from the browser's Origin/Referer (e.g. anna.example.com -> "anna").
function refLabel(urlOrHost) {
  try {
    const host = /^https?:/i.test(urlOrHost) ? new URL(urlOrHost).hostname : String(urlOrHost).split(":")[0];
    const hn = host.toLowerCase();
    if (BASE_DOMAIN && hn.endsWith("." + BASE_DOMAIN)) {
      const l = hn.slice(0, -(BASE_DOMAIN.length + 1));
      if (/^[a-z0-9-]+$/.test(l)) return l;
    }
  } catch (e) { /* ignore */ }
  return null;
}
function refFromReq(req) {
  for (const c of [req.headers.origin, req.headers.referer, req.headers.host]) {
    const l = c && refLabel(c);
    if (l && l !== "www" && l !== "api") return l;
  }
  const q = String((req.query && req.query.ref) || (req.body && req.body.ref) || "").toLowerCase();
  return /^[a-z0-9-]{1,30}$/.test(q) ? q : null;
}
const status = r => (r.ok ? 200 : r.code === "REF_INVALID" ? 404 : r.code === "DEVICE_USED" ? 403 : 400);

const locCache = new Map();
function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip === "::1" || ip === "localhost") return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return true;
  if (/^(fc|fd|fe80:)/i.test(ip)) return true;
  return false;
}
function formatLocParts(parts) {
  const out = [];
  for (const raw of parts) {
    const s = String(raw || "").trim();
    if (s && !out.some(x => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out.join(", ");
}
function cleanIpStr(raw) {
  let s = String(raw || "").trim();
  if (s.toLowerCase().startsWith("::ffff:")) s = s.slice(7);
  return s;
}
function clientIp(req) {
  for (const h of [req.headers["cf-connecting-ip"], req.headers["true-client-ip"]]) {
    const ip = cleanIpStr(h);
    if (ip && !isPrivateIp(ip)) return ip;
  }
  const xff = req.headers["x-forwarded-for"];
  if (xff) {
    const list = String(xff).split(",").map(cleanIpStr).filter(Boolean);
    const pub = list.find(ip => !isPrivateIp(ip));
    if (pub) return pub;
    if (list[0]) return list[0];
  }
  return cleanIpStr(req.ip);
}
function parseCoord(v, min, max) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? Number(n.toFixed(6)) : null;
}
async function reverseGeocode(lat, lon) {
  try {
    const r = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`, {
      signal: AbortSignal.timeout(2000),
      headers: { Accept: "application/json" },
    });
    if (!r.ok) return "";
    const j = await r.json();
    return formatLocParts([j.city || j.locality, j.principalSubdivision, j.countryName]);
  } catch (e) {
    return "";
  }
}
async function lookupLocation(req, clientGeo) {
  const gLat = clientGeo && typeof clientGeo === "object" ? parseCoord(clientGeo.lat, -90, 90) : null;
  const gLon = clientGeo && typeof clientGeo === "object" ? parseCoord(clientGeo.lon, -180, 180) : null;

  // 1) If device GPS coordinates were provided, resolve place name and store exact GPS coordinates.
  if (gLat !== null && gLon !== null) {
    const place = await reverseGeocode(gLat, gLon);
    return { loc: place, lat: gLat, lon: gLon, source: "gps" };
  }

  try {
    // 2) Use reverse-proxy geo headers only when city + coordinates are already provided (e.g. Vercel edge).
    // Do NOT stop early on cf-ipcountry alone, because Cloudflare on Render omits city & coordinates.
    const hCity = req.headers["x-vercel-ip-city"] ? decodeURIComponent(String(req.headers["x-vercel-ip-city"])) : "";
    const hReg = req.headers["x-vercel-ip-country-region"] || "";
    const hCtry = req.headers["x-vercel-ip-country"] || req.headers["cf-ipcountry"] || "";
    const hLat = parseCoord(req.headers["x-vercel-ip-latitude"], -90, 90);
    const hLon = parseCoord(req.headers["x-vercel-ip-longitude"], -180, 180);
    if (hCity && hLat !== null && hLon !== null) {
      const fromHdr = formatLocParts([hCity, hReg, hCtry]);
      return { loc: fromHdr !== "XX" ? fromHdr : "", lat: hLat, lon: hLon, source: "ip" };
    }

    // 3) Server-side IP geolocation (city/region/country + approx coordinates). Raw IP is never stored.
    const ip = clientIp(req);
    if (!isPrivateIp(ip)) {
      const cached = locCache.get(ip);
      if (cached && cached.exp > Date.now()) return cached.val;

      let val = null;
      try {
        const r = await fetch("https://ipwho.is/" + encodeURIComponent(ip), {
          signal: AbortSignal.timeout(2500),
          headers: { Accept: "application/json" },
        });
        if (r.ok) {
          const j = await r.json();
          if (j && j.success) {
            val = {
              loc: formatLocParts([j.city, j.region, j.country]),
              lat: parseCoord(j.latitude, -90, 90),
              lon: parseCoord(j.longitude, -180, 180),
              source: "ip",
            };
          }
        }
      } catch (e) { /* try fallback */ }

      if (!val) {
        try {
          const r2 = await fetch("https://ipapi.co/" + encodeURIComponent(ip) + "/json/", {
            signal: AbortSignal.timeout(2500),
            headers: { Accept: "application/json", "User-Agent": "rescon-survey/1.0" },
          });
          if (r2.ok) {
            const j2 = await r2.json();
            if (j2 && !j2.error && (j2.city || j2.country_name || j2.country)) {
              val = {
                loc: formatLocParts([j2.city, j2.region, j2.country_name || j2.country]),
                lat: parseCoord(j2.latitude, -90, 90),
                lon: parseCoord(j2.longitude, -180, 180),
                source: "ip",
              };
            }
          }
        } catch (e) { /* fall through */ }
      }

      if (val && (val.loc || (val.lat !== null && val.lon !== null))) {
        if (locCache.size > 500) locCache.clear();
        locCache.set(ip, { val, exp: Date.now() + 10 * 60 * 1000 });
        return val;
      }
    }

    // 4) Last-resort fallback: proxy country header if IP geo providers were unavailable.
    if (hCtry && hCtry !== "XX") {
      return { loc: formatLocParts([hCity, hReg, hCtry]), lat: hLat, lon: hLon, source: "ip" };
    }
    return { loc: "", lat: null, lon: null, source: "" };
  } catch (e) {
    return { loc: "", lat: null, lon: null, source: "" };
  }
}

app.get("/api/survey/form", surveyLimiter, asyncHandler(async (req, res) => {
  const r = await survey.check(refFromReq(req), clientIp(req));
  res.set("Cache-Control", "no-store").status(status(r)).json(r);
}));
app.post("/api/survey/submit", surveyLimiter, asyncHandler(async (req, res) => {
  const b = req.body || {};
  const locInfo = await lookupLocation(req, b.geo);
  const r = await survey.submit(refFromReq(req), clientIp(req), b.answers, b.lang, locInfo);
  res.status(status(r)).json(r);
}));
const qrCache = {};
async function qrSvg(url) {
  if (!qrCache[url]) {
    if (Object.keys(qrCache).length > 300) for (const k of Object.keys(qrCache)) delete qrCache[k];
    qrCache[url] = await QRCode.toString(url, { type: "svg", margin: 2, width: 300, errorCorrectionLevel: "M" });
  }
  return qrCache[url];
}
const qrUrl = code => (BASE_DOMAIN ? "https://" + code + "." + BASE_DOMAIN + "/survey/" : null);

// ---- who is logged in? admin (from the .env) or an employee (checked against the stored list on every request) ----
async function whoIs(req) {
  try {
    const p = jwt.verify((req.headers.authorization || "").replace(/^Bearer /, ""), JWT_SECRET);
    if (p.role === "admin") return { role: "admin", name: "Admin", qrs: null };
    if (p.role === "employee") {
      const [u, refs] = await Promise.all([survey.getUser(p.uid), survey.getReferrals()]);
      if (u && u.active) {
        return { role: "employee", id: u.id, name: u.name, email: u.email, qrs: u.qrs.filter(c => refs.some(r => r.code === c)) };
      }
    }
  } catch (e) { /* not logged in */ }
  return null;
}
const requireStaff = asyncHandler(async (req, res, next) => {
  const w = await whoIs(req);
  if (!w) return res.status(401).json({ error: "Unauthorized" });
  req.staff = w;
  next();
});

// ---- public: the ONE QR code the main website shows right now (no employee name is exposed) ----
app.get("/api/survey/current", surveyLimiter, asyncHandler(async (req, res) => {
  if (!BASE_DOMAIN) return res.status(503).json({ error: "BASE_DOMAIN is not set" });
  const c = await survey.current();
  if (!c) return res.status(404).json({ error: "No active QR code" });
  const url = qrUrl(c.code);
  res.set("Cache-Control", "no-store").json({ id: c.code + ":" + c.seq, url, svg: await qrSvg(url) });
}));
app.get("/api/survey/myip", (req, res) => res.json({ ip: clientIp(req), rawIp: req.ip, forwarded: req.headers["x-forwarded-for"] || null, origin: req.headers.origin || null }));

// ---- staff (admin + employees) ----
app.get("/api/survey/me", requireStaff, (req, res) => res.json({ role: req.staff.role, name: req.staff.name, email: req.staff.email || null, qrs: req.staff.qrs }));

// QR codes: admin sees all (and can edit); an employee sees only the ones assigned to them
app.get("/api/survey/referrals", requireStaff, asyncHandler(async (req, res) => {
  const [counts, users, referrals, cur] = await Promise.all([survey.counts(), survey.usersPublic(), survey.getReferrals(), survey.current()]);
  const mine = req.staff.qrs;
  const list = await Promise.all(referrals.filter(r => mine === null || mine.includes(r.code)).map(async r => {
    const url = qrUrl(r.code);
    return { ...r, url, responses: counts[r.code] || 0, employees: req.staff.role === "admin" ? users.filter(u => u.qrs.includes(r.code)).map(u => u.name) : undefined, svg: url ? await qrSvg(url) : null };
  }));
  res.set("Cache-Control", "no-store").json({ baseDomain: BASE_DOMAIN || null, currentCode: req.staff.role === "admin" ? (cur ? cur.code : null) : undefined, direct: req.staff.role === "admin" ? counts.direct || 0 : undefined, referrals: list });
}));
app.put("/api/survey/referrals", requireAdmin, asyncHandler(async (req, res) => {
  const r = await survey.setReferrals(req.body && req.body.referrals);
  res.status(r.ok ? 200 : 400).json(r);
}));
app.put("/api/survey/current", requireAdmin, asyncHandler(async (req, res) => {
  const r = await survey.setCurrent(req.body && req.body.code);
  res.status(r.ok ? 200 : 400).json(r);
}));

// Responses: the filtering happens HERE on the server, so an employee can never receive other QR codes' data
app.get("/api/survey/responses", requireStaff, asyncHandler(async (req, res) => {
  const mine = req.staff.qrs;
  const [form, referrals, responses] = await Promise.all([
    survey.getForm(),
    survey.getReferrals(),
    survey.responsesFor(mine, true),
  ]);
  res.set("Cache-Control", "no-store").json({ role: req.staff.role, form, referrals: referrals.filter(r => mine === null || mine.includes(r.code)), responses });
}));

// Employee logins: admin only
const userBody = b => ({ name: b && b.name, qrs: b && b.qrs });
const validPassword = pw => typeof pw === "string" && pw.length >= 8 && pw.length <= 100;
app.get("/api/survey/users", requireAdmin, asyncHandler(async (req, res) => {
  const [users, referrals] = await Promise.all([survey.usersPublic(), survey.getReferrals()]);
  res.json({ users, qrs: referrals.map(r => ({ code: r.code, name: r.name })) });
}));
app.post("/api/survey/users", requireAdmin, asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!validPassword(b.password)) return res.status(400).json({ ok: false, error: "Password must be at least 8 characters" });
  const r = await survey.addUser({ email: b.email, ...userBody(b), hash: bcrypt.hashSync(b.password, 12) });
  res.status(r.ok ? 200 : 400).json(r);
}));
app.put("/api/survey/users/:id", requireAdmin, asyncHandler(async (req, res) => {
  const b = req.body || {}, patch = { ...userBody(b), active: b.active };
  if (b.password !== undefined && b.password !== "") {
    if (!validPassword(b.password)) return res.status(400).json({ ok: false, error: "Password must be at least 8 characters" });
    patch.hash = bcrypt.hashSync(b.password, 12);
  }
  const r = await survey.updateUser(req.params.id, patch);
  res.status(r.ok ? 200 : 400).json(r);
}));
app.delete("/api/survey/users/:id", requireAdmin, asyncHandler(async (req, res) => {
  const r = await survey.deleteUser(req.params.id);
  res.status(r.ok ? 200 : 404).json(r);
}));
// An employee changes their own password
app.post("/api/survey/change-password", requireStaff, asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (req.staff.role !== "employee") return res.status(400).json({ ok: false, error: "The admin password is set in the server settings" });
  const u = await survey.getUser(req.staff.id);
  if (!u || !bcrypt.compareSync(String(b.current || ""), u.hash)) return res.status(400).json({ ok: false, error: "Current password is wrong" });
  if (!validPassword(b.next)) return res.status(400).json({ ok: false, error: "New password must be at least 8 characters" });
  await survey.updateUser(u.id, { hash: bcrypt.hashSync(b.next, 12) });
  res.json({ ok: true });
}));

// Form, languages, limits: admin only
app.get("/api/survey/form-def", requireAdmin, asyncHandler(async (req, res) => res.json(await survey.getForm())));
app.put("/api/survey/form-def", requireAdmin, asyncHandler(async (req, res) => {
  const r = await survey.setForm(req.body);
  res.status(r.ok ? 200 : 400).json(r);
}));
app.post("/api/survey/form-reset", requireAdmin, asyncHandler(async (req, res) => {
  await survey.resetForm();
  res.json({ ok: true });
}));
app.post("/api/survey/reset-limits", requireAdmin, asyncHandler(async (req, res) => {
  await survey.resetLimits();
  res.json({ ok: true });
}));

// ---------- optional: serve the frontend from the same service ----------
const FRONTEND_DIR = path.join(__dirname, "..", "frontend");
if (fs.existsSync(FRONTEND_DIR)) app.use(express.static(FRONTEND_DIR));

app.get("/health", asyncHandler(async (req, res) => {
  await db.ping();
  res.send("ok");
}));

app.use((err, req, res, next) => {
  console.error(err.message);
  res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 500).json({ error: "Request failed" });
});

async function start() {
  await db.init();
  await survey.init();
  app.listen(PORT, () => {
    console.log(`RESCON server on port ${PORT} (storage: ${db.isPg ? "postgresql" : "local-files"})`);
  });
}

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
