const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { probe, renderVideo } = require("./render");

const API_KEY = process.env.API_KEY;
if (!API_KEY) console.warn("API_KEY tidak diset: semua endpoint terbuka untuk umum.");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const TPL_DIR = path.join(DATA_DIR, "templates");
const TMP_DIR = path.join(os.tmpdir(), "alight-uploads");
fs.mkdirSync(TPL_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const upload = multer({ dest: TMP_DIR, limits: { fileSize: 60 * 1024 * 1024, files: 11 } });
const rm = (f) => f && fs.rm(f, { force: true }, () => {});

const app = express();
app.set("trust proxy", true);
app.use(express.json());

// CORS terbuka supaya bisa dipanggil dari website lain
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "x-api-key, content-type");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
// Website tes di "/"
app.use(express.static(path.join(__dirname, "public")));

// Auth opsional: hanya dipakai untuk endpoint admin (daftar/hapus template) kalau API_KEY diset.
function adminOnly(req, res, next) {
  if (!API_KEY) return next();
  if ((req.headers["x-api-key"] || req.query.key) !== API_KEY)
    return res.status(401).json({ success: false, error: "Endpoint ini butuh API key" });
  next();
}

const bad = (res, msg, code = 400) => res.status(code).json({ success: false, error: msg });

// ---------- Helper link Alight Motion ----------
function parseLink(input) {
  try {
    const u = new URL(String(input || ""));
    if (!["alightcreative.com", "www.alightcreative.com"].includes(u.hostname)) return null;
    const m = u.pathname.match(/^\/am\/share\/u\/([A-Za-z0-9_-]+)\/p\/([A-Za-z0-9_-]+)\/?$/);
    if (!m) return null;
    return { user: m[1], project: m[2], url: `https://alightcreative.com/am/share/u/${m[1]}/p/${m[2]}` };
  } catch {
    return null;
  }
}

const decode = (s) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

function meta(html, prop) {
  for (const tag of html.match(/<meta[^>]*>/gi) || []) {
    if (new RegExp(`(?:property|name)=["']${prop}["']`, "i").test(tag)) {
      const c = tag.match(/content=["']([^"']*)["']/i);
      if (c) return decode(c[1]);
    }
  }
  return null;
}

async function fetchInfo(link) {
  const r = await fetch(link.url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) throw new Error("Link tidak bisa dibuka (" + r.status + ")");
  const html = await r.text();
  return {
    title: meta(html, "og:title"),
    description: meta(html, "og:description"),
    thumbnail: meta(html, "og:image"),
  };
}

// ---------- Penyimpanan template ----------
const tplDir = (id) => path.join(TPL_DIR, id);
function loadTpl(id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(tplDir(id), "meta.json"), "utf8"));
  } catch {
    return null;
  }
}

function validateSlots(slots) {
  if (!Array.isArray(slots) || slots.length > 10) return "slots harus array, maks 10";
  for (const s of slots) {
    if (!s || typeof s !== "object") return "slot tidak valid";
    for (const k of ["x", "y", "w", "h"])
      if (typeof s[k] !== "number" || s[k] < 0 || s[k] > 1) return `slot.${k} harus angka 0..1`;
    if (s.w <= 0 || s.h <= 0) return "slot.w dan slot.h harus > 0";
    for (const k of ["start", "end"])
      if (s[k] != null && (typeof s[k] !== "number" || s[k] < 0)) return `slot.${k} harus angka detik >= 0`;
  }
  return null;
}

// Antrian render: satu per satu supaya RAM aman
let chain = Promise.resolve();
let pending = 0;
function queue(fn) {
  pending++;
  const r = chain.then(fn);
  chain = r.catch(() => {}).then(() => pending--);
  return r;
}

// ---------- Endpoint ----------
app.get("/api", (req, res) => {
  res.json({
    endpoints: {
      info: "GET /api/template?url=<link alight>",
      video: "GET /api/template/video?url=<link alight>",
      render: "POST /api/render?url=<link alight>  (multipart: photo)",
      register: "POST /api/templates  (multipart: link, slots, video)",
      list: "GET /api/templates",
      delete: "DELETE /api/templates?url=<link alight>",
    },
  });
});

// Kirim link -> info + video preview + slot foto
app.get("/api/template", async (req, res) => {
  const link = parseLink(req.query.url);
  if (!link) return bad(res, "Parameter 'url' harus link share Alight Motion yang valid");
  const t = loadTpl(link.project);
  let info = t && t.info && t.info.title ? t.info : null;
  if (!info) {
    try {
      info = await fetchInfo(link);
    } catch (e) {
      return bad(res, e.message, 502);
    }
  }
  res.json({
    success: true,
    registered: !!t,
    title: info.title,
    thumbnail: info.thumbnail,
    description: info.description,
    importUrl: link.url,
    video: t ? `/api/template/video?url=${encodeURIComponent(link.url)}` : null,
    videoInfo: t ? t.video : null,
    slots: t ? t.slots : [],
  });
});

// Stream video preview (mendukung seek/range)
app.get("/api/template/video", (req, res) => {
  const link = parseLink(req.query.url);
  if (!link) return bad(res, "Parameter 'url' tidak valid");
  const file = path.join(tplDir(link.project), "video.mp4");
  if (!fs.existsSync(file)) return bad(res, "Template belum terdaftar", 404);
  res.sendFile(file);
});

// Daftarkan template (admin): video hasil export + posisi slot foto
app.post("/api/templates", adminOnly, upload.single("video"), async (req, res) => {
  const tmp = req.file && req.file.path;
  try {
    const link = parseLink(req.body.link);
    if (!link) return bad(res, "Field 'link' harus link share Alight Motion yang valid");
    if (!req.file) return bad(res, "File 'video' (mp4) wajib diupload");
    let slots;
    try {
      slots = JSON.parse(req.body.slots || "[]");
    } catch {
      return bad(res, "Field 'slots' harus JSON valid");
    }
    const err = validateSlots(slots);
    if (err) return bad(res, err);

    const video = await probe(tmp);
    let info = { title: null, description: null, thumbnail: null };
    try {
      info = await fetchInfo(link);
    } catch {}

    const dir = tplDir(link.project);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(tmp, path.join(dir, "video.mp4"));
    const data = { id: link.project, url: link.url, info, video, slots, createdAt: new Date().toISOString() };
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(data, null, 2));
    res.status(201).json({ success: true, template: data });
  } catch (e) {
    bad(res, e.message, 500);
  } finally {
    rm(tmp);
  }
});

app.get("/api/templates", (req, res) => {
  const items = fs
    .readdirSync(TPL_DIR)
    .map(loadTpl)
    .filter(Boolean)
    .map((t) => ({ id: t.id, title: t.info && t.info.title, url: t.url, slots: t.slots.length }));
  res.json({ success: true, items });
});

app.delete("/api/templates", adminOnly, (req, res) => {
  const link = parseLink(req.query.url);
  if (!link) return bad(res, "Parameter 'url' tidak valid");
  fs.rmSync(tplDir(link.project), { recursive: true, force: true });
  res.json({ success: true });
});

// Ganti foto -> hasil video mp4
app.post("/api/render", upload.array("photo", 10), async (req, res) => {
  const files = req.files || [];
  const out = path.join(TMP_DIR, crypto.randomUUID() + ".mp4");
  try {
    const link = parseLink(req.query.url || req.body.url);
    if (!link) return bad(res, "Parameter 'url' tidak valid");
    const t = loadTpl(link.project);
    if (!t) return bad(res, "Template belum terdaftar", 404);
    if (!t.slots.length) return bad(res, "Template ini belum punya slot foto");
    if (files.length !== 1 && files.length !== t.slots.length)
      return bad(res, `Kirim 1 foto (dipakai di semua slot) atau ${t.slots.length} foto (field 'photo' berulang)`);
    if (pending >= 5) return bad(res, "Server sedang penuh, coba lagi sebentar", 429);

    const photos = t.slots.map((_, i) => files[files.length === 1 ? 0 : i].path);
    await queue(() => renderVideo(path.join(tplDir(t.id), "video.mp4"), t.video, t.slots, photos, out));

    res.sendFile(out, { headers: { "Content-Type": "video/mp4", "Content-Disposition": 'inline; filename="result.mp4"' } }, () => rm(out));
  } catch (e) {
    rm(out);
    if (!res.headersSent) bad(res, "Render gagal: " + e.message, 500);
  } finally {
    files.forEach((f) => rm(f.path));
  }
});

app.use((err, req, res, next) => bad(res, err.message || "Error", 400));

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Alight Template API di port ${port}`));
