const fs = require("fs");
const path = require("path");
const { Pool, Client } = require("pg");

const MIME_BY_EXT = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

function resolveSsl(databaseUrl) {
  if (process.env.DB_SSL === "false") return false;
  if (/localhost|127\.0\.0\.1|sslmode=disable/i.test(databaseUrl)) return false;
  return { rejectUnauthorized: false };
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, filePath);
}

/**
 * Creates the storage adapter backed by PostgreSQL when DATABASE_URL is configured,
 * falling back to local JSON files and disk uploads for zero-config local development.
 */
function createDb({ databaseUrl, directDatabaseUrl, dataDir, uploadDir, siteFile }) {
  const url = String(databaseUrl || "").trim();
  const directUrl = String(directDatabaseUrl || "").trim();
  const isPg = Boolean(url);
  const pool = isPg
    ? new Pool({
        connectionString: url,
        ssl: resolveSsl(url),
        max: 10,
        idleTimeoutMillis: 30000,
      })
    : null;

  if (pool) {
    pool.on("error", (err) => {
      console.error("Unexpected PostgreSQL pool error:", err.message);
    });
  }

  async function withTx(fn) {
    if (!pool) throw new Error("Transactions require PostgreSQL");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (rbErr) {
        console.error("Rollback failed:", rbErr.message);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async function migrateLocalSiteIfEmpty() {
    if (!siteFile || !fs.existsSync(siteFile)) return;
    const { rows } = await pool.query("SELECT 1 FROM site_content WHERE id = 'main'");
    if (rows.length) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(siteFile, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        await pool.query(
          "INSERT INTO site_content (id, data, updated_at) VALUES ('main', $1::jsonb, NOW()) ON CONFLICT (id) DO NOTHING",
          [JSON.stringify(parsed)]
        );
      }
    } catch (err) {
      console.warn("Skipped migrating local site.json:", err.message);
    }
  }

  async function migrateLocalUploadsIfEmpty() {
    if (!uploadDir || !fs.existsSync(uploadDir)) return;
    const { rows } = await pool.query("SELECT 1 FROM uploaded_files LIMIT 1");
    if (rows.length) return;
    for (const name of fs.readdirSync(uploadDir)) {
      const ext = path.extname(name).toLowerCase();
      const mime = MIME_BY_EXT[ext];
      if (!mime) continue;
      const full = path.join(uploadDir, name);
      if (!fs.statSync(full).isFile()) continue;
      const buf = fs.readFileSync(full);
      await pool.query(
        "INSERT INTO uploaded_files (filename, mime_type, data) VALUES ($1, $2, $3) ON CONFLICT (filename) DO NOTHING",
        [name, mime, buf]
      );
    }
  }

  async function init() {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(uploadDir, { recursive: true });
    if (!isPg) return;

    const schemaSql = `
      CREATE TABLE IF NOT EXISTS site_content (
        id TEXT PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS uploaded_files (
        filename TEXT PRIMARY KEY,
        mime_type TEXT NOT NULL,
        data BYTEA NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS survey_config (
        id TEXT PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS survey_referrals (
        code TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        multi BOOLEAN DEFAULT FALSE,
        sort_order INT NOT NULL DEFAULT 0
      );

      ALTER TABLE survey_referrals ADD COLUMN IF NOT EXISTS multi BOOLEAN;

      CREATE TABLE IF NOT EXISTS survey_users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        hash TEXT NOT NULL,
        qrs JSONB NOT NULL DEFAULT '[]'::jsonb,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS survey_responses (
        seq_id BIGSERIAL PRIMARY KEY,
        id TEXT UNIQUE NOT NULL,
        submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ref_code TEXT NOT NULL,
        lang TEXT NOT NULL,
        answers JSONB NOT NULL,
        location TEXT NOT NULL DEFAULT '',
        lat DOUBLE PRECISION,
        lon DOUBLE PRECISION,
        loc_source TEXT NOT NULL DEFAULT ''
      );

      ALTER TABLE survey_responses ADD COLUMN IF NOT EXISTS location TEXT NOT NULL DEFAULT '';
      ALTER TABLE survey_responses ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION;
      ALTER TABLE survey_responses ADD COLUMN IF NOT EXISTS lon DOUBLE PRECISION;
      ALTER TABLE survey_responses ADD COLUMN IF NOT EXISTS loc_source TEXT NOT NULL DEFAULT '';

      CREATE INDEX IF NOT EXISTS idx_survey_responses_ref ON survey_responses (ref_code, seq_id);

      CREATE TABLE IF NOT EXISTS survey_ip_limits (
        id BIGSERIAL PRIMARY KEY,
        limit_key TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_survey_ip_limits_key ON survey_ip_limits (limit_key, created_at);
    `;

    // Neon best practice: run DDL schema setup on the direct (unpooled) connection when available.
    if (directUrl) {
      const ddlClient = new Client({ connectionString: directUrl, ssl: resolveSsl(directUrl) });
      await ddlClient.connect();
      try {
        await ddlClient.query(schemaSql);
      } finally {
        await ddlClient.end();
      }
    } else {
      await pool.query(schemaSql);
    }

    await migrateLocalSiteIfEmpty();
    await migrateLocalUploadsIfEmpty();
  }

  async function ping() {
    if (!isPg) return true;
    await pool.query("SELECT 1");
    return true;
  }

  async function readSite() {
    if (!isPg) {
      try {
        return JSON.parse(fs.readFileSync(siteFile, "utf8"));
      } catch (e) {
        return {};
      }
    }
    const { rows } = await pool.query("SELECT data FROM site_content WHERE id = 'main'");
    return rows[0] ? rows[0].data : {};
  }

  async function writeSite(data) {
    if (!isPg) {
      writeJsonAtomic(siteFile, data);
      return;
    }
    await pool.query(
      `INSERT INTO site_content (id, data, updated_at)
       VALUES ('main', $1::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
      [JSON.stringify(data)]
    );
  }

  async function saveUpload({ filename, mimeType, buffer }) {
    if (!isPg) {
      fs.writeFileSync(path.join(uploadDir, filename), buffer);
      return;
    }
    await pool.query(
      `INSERT INTO uploaded_files (filename, mime_type, data)
       VALUES ($1, $2, $3)
       ON CONFLICT (filename) DO UPDATE SET mime_type = EXCLUDED.mime_type, data = EXCLUDED.data`,
      [filename, mimeType, buffer]
    );
  }

  async function getUpload(filename) {
    if (!/^[a-f0-9]+\.[a-z0-9]+$/i.test(filename)) return null;
    if (isPg) {
      const { rows } = await pool.query(
        "SELECT mime_type, data FROM uploaded_files WHERE filename = $1",
        [filename]
      );
      if (rows[0]) return { mimeType: rows[0].mime_type, data: rows[0].data };
    }
    const localPath = path.join(uploadDir, filename);
    if (fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
      const mime = MIME_BY_EXT[path.extname(filename).toLowerCase()] || "application/octet-stream";
      return { mimeType: mime, data: fs.readFileSync(localPath) };
    }
    return null;
  }

  async function close() {
    if (pool) await pool.end();
  }

  return {
    isPg,
    pool,
    init,
    ping,
    query: (text, params) => pool.query(text, params),
    withTx,
    readSite,
    writeSite,
    saveUpload,
    getUpload,
    close,
  };
}

module.exports = { createDb, writeJsonAtomic };
