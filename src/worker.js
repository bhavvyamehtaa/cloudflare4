const CSV_COLUMNS = [
  "date",
  "time",
  "user_name",
  "gender",
  "heart_rate",
  "spo2",
  "accelerometer_x",
  "accelerometer_y",
  "accelerometer_z",
  "movement_level",
  "steps",
  "snapshot_captured",
  "audio_recorded",
  "video_captured",
  "snapshot_url",
  "audio_url",
  "video_url",
  "ring_connected",
  "glasses_connected"
];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = normalizePath(url.pathname);

    if (request.method === "OPTIONS") return corsResponse(null, 204);
    if (request.method === "GET" && (path === "/health" || path === "/api/health")) {
      return json({ status: "ok", service: "MYNDRYA Cloudflare Worker API" });
    }

    try {
      if (request.method === "POST" && (path === "/sync/batch" || path === "/api/v1/sync/batch")) {
        return await syncBatch(request, env);
      }
      if (request.method === "POST" && path === "/media/upload") {
        return await uploadMedia(request, env);
      }
      if (request.method === "GET" && path.startsWith("/media/")) {
        return await getMedia(request, env, path.slice("/media/".length));
      }
      if (request.method === "POST" && path === "/ai/results") {
        return await saveAiResult(request, env);
      }
      if (request.method === "GET" && path === "/api/dataset") {
        return await dataset(request, env);
      }
      if (request.method === "GET" && (path === "/export/all.csv" || path === "/export/csv")) {
        return await exportCsv(request, env);
      }
      if (request.method === "GET" && path.startsWith("/export/csv/")) {
        return await exportCsv(request, env, path.slice("/export/csv/".length));
      }
      return json({ error: "Route not found." }, 404);
    } catch (error) {
      return json({ error: error.message || "Unexpected error" }, 500);
    }
  }
};

async function syncBatch(request, env) {
  await ensureSchema(env);
  const payload = await request.json();
  const now = Date.now();
  const user = payload.user || {};
  const metadata = user.metadata || {};
  const userName = safeUserName(user.fullName || user.externalUserId || "Myndraya User");

  await env.DB.prepare(
    `INSERT INTO users (user_name, age, gender, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_name) DO UPDATE SET
       user_name = excluded.user_name,
       age = excluded.age,
       gender = excluded.gender,
       source = excluded.source,
       updated_at = excluded.updated_at`
  )
    .bind(userName, numberOrNull(metadata.age), metadata.gender || null, metadata.source || "MYNDRYA Android", now, now)
    .run();

  for (const device of payload.devices || []) {
    await saveDevice(env, userName, device, now);
  }

  const sessionIds = new Set();
  const readingRows = groupSensorReadings(payload.sensorReadings || [], userName);
  for (const reading of readingRows) {
    sessionIds.add(reading.sessionId);
    await saveRingReading(env, reading);
  }

  const mediaUrls = {};
  for (const media of payload.mediaUploads || []) {
    const saved = await saveBase64Media(env, userName, media);
    if (saved) mediaUrls[saved.mediaType] = saved.publicUrl;
  }

  for (const event of payload.wellnessEvents || []) {
    const timestamp = toMillis(event.startedAt);
    const sessionId = sessionIdFor(userName, timestamp);
    sessionIds.add(sessionId);
    await saveEvent(env, userName, sessionId, event, timestamp);
  }

  for (const dashboard of payload.therapistDashboard || []) {
    const timestamp = toMillis(dashboard.recordedAt);
    sessionIds.add(sessionIdFor(userName, timestamp));
  }

  for (const sessionId of sessionIds) {
    const date = sessionId.split("-").slice(-3).join("-");
    await env.DB.prepare(
      `INSERT INTO sessions (session_id, user_name, session_date, started_at, ended_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET ended_at = excluded.ended_at`
    )
      .bind(sessionId, userName, date, now, now)
      .run();
  }

  return json({
    status: "ok",
    requestId: `${now}`,
    userId: 1,
    dashboardCount: (payload.therapistDashboard || []).length,
    sensorCount: (payload.sensorReadings || []).length,
    wellnessCount: (payload.wellnessEvents || []).length,
    deviceCount: (payload.devices || []).length,
    mediaCount: (payload.mediaUploads || []).length,
    mediaUrls
  }, 201);
}

async function saveDevice(env, userName, device, now) {
  const metadata = device.metadata || {};
  await env.DB.prepare(
    `INSERT INTO devices (
      external_device_id, user_name, device_type, display_name, manufacturer, model,
      connected, mock_enabled, last_seen_at, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(external_device_id) DO UPDATE SET
      display_name = excluded.display_name,
      connected = excluded.connected,
      mock_enabled = excluded.mock_enabled,
      last_seen_at = excluded.last_seen_at,
      metadata_json = excluded.metadata_json`
  )
    .bind(
      device.externalDeviceId || `${device.deviceType}-${safeName(userName)}`,
      userName,
      device.deviceType || "unknown",
      device.displayName || null,
      device.manufacturer || null,
      device.model || null,
      boolToInt(metadata.connected),
      boolToInt(metadata.mockEnabled),
      toMillis(device.lastSeenAt) || now,
      JSON.stringify(metadata)
    )
    .run();
}

function groupSensorReadings(readings, userName) {
  const byTimestamp = new Map();
  for (const reading of readings) {
    const timestamp = toMillis(reading.recordedAt);
    const key = `${userName}-${timestamp}`;
    const row = byTimestamp.get(key) || {
      userName,
      sessionId: sessionIdFor(userName, timestamp),
      recordedAt: timestamp,
      heartRate: null,
      spo2: null,
      steps: null,
      movementLevel: null,
      accelerometerX: null,
      accelerometerY: null,
      accelerometerZ: null,
      ringConnected: reading.quality === "connected",
      glassesConnected: false,
      raw: []
    };
    row.raw.push(reading);
    if (reading.sensorType === "heart_rate") row.heartRate = numberOrNull(reading.value);
    if (reading.sensorType === "spo2") row.spo2 = numberOrNull(reading.value);
    if (reading.sensorType === "steps") row.steps = numberOrNull(reading.value);
    if (reading.sensorType === "movement") {
      const metadata = reading.metadata || {};
      row.movementLevel = String(reading.value || "");
      row.accelerometerX = numberOrNull(metadata.accelerometerX);
      row.accelerometerY = numberOrNull(metadata.accelerometerY);
      row.accelerometerZ = numberOrNull(metadata.accelerometerZ);
    }
    byTimestamp.set(key, row);
  }
  return [...byTimestamp.values()];
}

async function saveRingReading(env, row) {
  await env.DB.prepare(
    `INSERT INTO ring_readings (
      user_name, session_id, recorded_at, heart_rate, spo2, steps, movement_level,
      accelerometer_x, accelerometer_y, accelerometer_z, ring_connected, glasses_connected, raw_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      row.userName,
      row.sessionId,
      row.recordedAt,
      row.heartRate,
      row.spo2,
      row.steps,
      row.movementLevel,
      row.accelerometerX,
      row.accelerometerY,
      row.accelerometerZ,
      boolToInt(row.ringConnected),
      boolToInt(row.glassesConnected),
      JSON.stringify(row.raw)
    )
    .run();
}

async function saveBase64Media(env, userName, media) {
  if (!media.externalMediaId || !media.base64Data) return null;
  const capturedAt = toMillis(media.capturedAt);
  const mediaType = media.mediaType || "capture";
  const extension = extensionFor(media.fileName, media.contentType);
  const r2Key = `${safeName(userName)}/${mediaType}/${capturedAt}-${safeName(media.externalMediaId)}.${extension}`;
  const bytes = base64ToUint8Array(media.base64Data);

  await env.MEDIA_BUCKET.put(r2Key, bytes, {
    httpMetadata: { contentType: media.contentType || "application/octet-stream" }
  });

  const publicUrl = publicUrlFor(env, r2Key);
  await env.DB.prepare(
    `INSERT INTO media_assets (
      media_id, user_name, session_id, media_type, file_name, content_type, r2_key,
      public_url, captured_at, uploaded_at, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(media_id) DO UPDATE SET
      r2_key = excluded.r2_key,
      public_url = excluded.public_url,
      uploaded_at = excluded.uploaded_at`
  )
    .bind(
      media.externalMediaId,
      userName,
      sessionIdFor(userName, capturedAt),
      mediaType,
      media.fileName || `${mediaType}.${extension}`,
      media.contentType || "application/octet-stream",
      r2Key,
      publicUrl,
      capturedAt,
      Date.now(),
      "android"
    )
    .run();

  return { mediaType, publicUrl, r2Key };
}

async function uploadMedia(request, env) {
  await ensureSchema(env);
  const form = await request.formData();
  const file = form.get("file");
  if (!file || typeof file === "string") return json({ error: "file is required" }, 400);

  const userName = safeUserName(form.get("user_name") || form.get("user_id") || "Myndraya User");
  const mediaType = String(form.get("media_type") || "video");
  const capturedAt = Number(form.get("captured_at")) || Date.now();
  const mediaId = String(form.get("media_id") || `${mediaType}-${capturedAt}`);
  const extension = extensionFor(file.name, file.type);
  const r2Key = `${safeName(userName)}/${mediaType}/${capturedAt}-${safeName(mediaId)}.${extension}`;

  await env.MEDIA_BUCKET.put(r2Key, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type || "application/octet-stream" }
  });

  const publicUrl = publicUrlFor(env, r2Key);
  await env.DB.prepare(
    `INSERT INTO media_assets (
      media_id, user_name, session_id, media_type, file_name, content_type, r2_key,
      public_url, captured_at, uploaded_at, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(media_id) DO UPDATE SET
      r2_key = excluded.r2_key,
      public_url = excluded.public_url,
      uploaded_at = excluded.uploaded_at`
  )
    .bind(mediaId, userName, sessionIdFor(userName, capturedAt), mediaType, file.name, file.type, r2Key, publicUrl, capturedAt, Date.now(), "hardware")
    .run();

  return json({ status: "ok", mediaId, r2Key, publicUrl }, 201);
}

async function getMedia(request, env, r2Key) {
  const object = await env.MEDIA_BUCKET.get(decodeURIComponent(r2Key));
  if (!object) return json({ error: "Media not found" }, 404);
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("Access-Control-Allow-Origin", "*");
  return new Response(object.body, { headers });
}

async function saveEvent(env, userName, sessionId, event, timestamp) {
  await env.DB.prepare(
    `INSERT INTO events (
      event_id, user_name, session_id, event_type, severity, summary, started_at, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(event_id) DO UPDATE SET
      summary = excluded.summary,
      metadata_json = excluded.metadata_json`
  )
    .bind(event.externalEventId || `event-${timestamp}`, userName, sessionId, event.eventType || "event", event.severity || null, event.summary || null, timestamp, JSON.stringify(event.metadata || {}))
    .run();
}

async function saveAiResult(request, env) {
  await ensureSchema(env);
  const body = await request.json();
  const now = Date.now();
  const resultId = body.result_id || `ai-${now}`;
  const userName = safeUserName(body.user_name || body.user_id || "Myndraya User");

  await env.DB.prepare(
    `INSERT INTO ai_results (
      result_id, user_name, media_id, r2_key, model_name, result_label,
      confidence, result_json, processed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(result_id) DO UPDATE SET
      result_label = excluded.result_label,
      confidence = excluded.confidence,
      result_json = excluded.result_json,
      processed_at = excluded.processed_at`
  )
    .bind(
      resultId,
      userName,
      body.media_id || null,
      body.r2_key || null,
      body.model_name || null,
      body.result_label || null,
      numberOrNull(body.confidence),
      JSON.stringify(body.result || body),
      toMillis(body.processed_at) || now
    )
    .run();

  return json({ status: "ok", resultId }, 201);
}

async function dataset(request, env) {
  await ensureSchema(env);
  const url = new URL(request.url);
  const userName = url.searchParams.get("user_name") || url.searchParams.get("user_id");
  const limit = Math.min(Number(url.searchParams.get("limit") || 100), 500);
  const where = userName ? "WHERE rr.user_name = ?" : "";
  const bindings = userName ? [userName, limit] : [limit];

  const readings = await env.DB.prepare(
    `SELECT rr.*, u.gender
     FROM ring_readings rr
     JOIN users u ON u.user_name = rr.user_name
     ${where}
     ORDER BY rr.recorded_at DESC
     LIMIT ?`
  ).bind(...bindings).all();

  const media = await env.DB.prepare(
    `SELECT * FROM media_assets ${userName ? "WHERE user_name = ?" : ""}
     ORDER BY captured_at DESC LIMIT ?`
  ).bind(...bindings).all();

  const ai = await env.DB.prepare(
    `SELECT * FROM ai_results ${userName ? "WHERE user_name = ?" : ""}
     ORDER BY processed_at DESC LIMIT ?`
  ).bind(...bindings).all();

  return json({ readings: readings.results || [], media: media.results || [], aiResults: ai.results || [] });
}

async function exportCsv(request, env, userNameFromPath = null) {
  await ensureSchema(env);
  const url = new URL(request.url);
  const userName = userNameFromPath || url.searchParams.get("user_name") || url.searchParams.get("user_id");
  const where = userName ? "WHERE rr.user_name = ?" : "";
  const query = `
    SELECT rr.*, u.gender,
      MAX(CASE WHEN ma.media_type = 'snapshot' THEN 1 ELSE 0 END) AS snapshot_captured,
      MAX(CASE WHEN ma.media_type = 'audio' THEN 1 ELSE 0 END) AS audio_recorded,
      MAX(CASE WHEN ma.media_type = 'video' THEN 1 ELSE 0 END) AS video_captured,
      MAX(CASE WHEN ma.media_type = 'snapshot' THEN ma.public_url END) AS snapshot_url,
      MAX(CASE WHEN ma.media_type = 'audio' THEN ma.public_url END) AS audio_url,
      MAX(CASE WHEN ma.media_type = 'video' THEN ma.public_url END) AS video_url
    FROM ring_readings rr
    JOIN users u ON u.user_name = rr.user_name
    LEFT JOIN media_assets ma ON ma.user_name = rr.user_name
      AND ABS(ma.captured_at - rr.recorded_at) <= 120000
    ${where}
    GROUP BY rr.id
    ORDER BY rr.recorded_at DESC
  `;
  const result = userName ? await env.DB.prepare(query).bind(userName).all() : await env.DB.prepare(query).all();
  const csv = rowsToCsv((result.results || []).map(csvRow));
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv",
      "Content-Disposition": `attachment; filename="myndraya-${userName || "all"}-dataset.csv"`,
      "Access-Control-Allow-Origin": "*"
    }
  });
}

function csvRow(row) {
  const { date, time } = indiaDateTime(row.recorded_at);
  return {
    date,
    time,
    user_name: row.user_name,
    gender: row.gender,
    heart_rate: row.heart_rate,
    spo2: row.spo2,
    accelerometer_x: row.accelerometer_x,
    accelerometer_y: row.accelerometer_y,
    accelerometer_z: row.accelerometer_z,
    movement_level: row.movement_level,
    steps: row.steps,
    snapshot_captured: row.snapshot_captured || 0,
    audio_recorded: row.audio_recorded || 0,
    video_captured: row.video_captured || 0,
    snapshot_url: row.snapshot_url || "",
    audio_url: row.audio_url || "",
    video_url: row.video_url || "",
    ring_connected: row.ring_connected || 0,
    glasses_connected: row.glasses_connected || 0
  };
}

function rowsToCsv(rows) {
  const lines = [CSV_COLUMNS.join(",")];
  for (const row of rows) {
    lines.push(CSV_COLUMNS.map((column) => csvValue(row[column])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function csvValue(value) {
  if (value === null || value === undefined) return "";
  return `"${String(value).replaceAll('"', '""')}"`;
}

function indiaDateTime(ms) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(new Date(Number(ms)));
  const value = (type) => parts.find((part) => part.type === type)?.value || "";
  return {
    date: `${value("day")}-${value("month")}-${value("year")}`,
    time: `${value("hour")}:${value("minute")}:${value("second")}`
  };
}

function toMillis(value) {
  if (!value) return Date.now();
  if (typeof value === "number") return value;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function sessionIdFor(userName, timestamp) {
  return `${safeName(userName)}-${new Date(timestamp).toISOString().slice(0, 10)}`;
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function boolToInt(value) {
  return value ? 1 : 0;
}

function shortUserId(value) {
  const text = String(value || "01a");
  if (text.length <= 6) return text;
  let sum = 0;
  for (const char of text) sum += char.charCodeAt(0);
  return `${String((sum % 99) + 1).padStart(2, "0")}${String.fromCharCode(97 + (sum % 26))}`;
}

function extensionFor(fileName = "", contentType = "") {
  const fromName = String(fileName).split(".").pop();
  if (fromName && fromName.length <= 5 && fromName !== fileName) return fromName.toLowerCase();
  if (contentType.includes("jpeg")) return "jpg";
  if (contentType.includes("png")) return "png";
  if (contentType.includes("wav")) return "wav";
  if (contentType.includes("mp4")) return "mp4";
  if (contentType.includes("webm")) return "webm";
  return "bin";
}

function safeName(value) {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 80);
}

function safeUserName(value) {
  const text = String(value || "Myndraya User").trim();
  return text || "Myndraya User";
}

function publicUrlFor(env, r2Key) {
  const base = env.PUBLIC_MEDIA_BASE_URL;
  if (!base || base.includes("REPLACE_WITH")) return `/media/${encodeURIComponent(r2Key)}`;
  return `${base.replace(/\/$/, "")}/${r2Key}`;
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function ensureSchema(env) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS users (
      user_name TEXT PRIMARY KEY,
      age INTEGER,
      gender TEXT,
      source TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS devices (
      external_device_id TEXT PRIMARY KEY,
      user_name TEXT NOT NULL,
      device_type TEXT NOT NULL,
      display_name TEXT,
      manufacturer TEXT,
      model TEXT,
      connected INTEGER DEFAULT 0,
      mock_enabled INTEGER DEFAULT 0,
      last_seen_at INTEGER,
      metadata_json TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      user_name TEXT NOT NULL,
      session_date TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS ring_readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_name TEXT NOT NULL,
      session_id TEXT NOT NULL,
      recorded_at INTEGER NOT NULL,
      heart_rate INTEGER,
      spo2 INTEGER,
      steps INTEGER,
      movement_level TEXT,
      accelerometer_x REAL,
      accelerometer_y REAL,
      accelerometer_z REAL,
      ring_connected INTEGER DEFAULT 0,
      glasses_connected INTEGER DEFAULT 0,
      raw_json TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS media_assets (
      media_id TEXT PRIMARY KEY,
      user_name TEXT NOT NULL,
      session_id TEXT,
      media_type TEXT NOT NULL,
      file_name TEXT,
      content_type TEXT,
      r2_key TEXT NOT NULL,
      public_url TEXT,
      captured_at INTEGER NOT NULL,
      uploaded_at INTEGER NOT NULL,
      source TEXT DEFAULT 'myndraya'
    )`,
    `CREATE TABLE IF NOT EXISTS events (
      event_id TEXT PRIMARY KEY,
      user_name TEXT NOT NULL,
      session_id TEXT,
      event_type TEXT NOT NULL,
      severity TEXT,
      summary TEXT,
      started_at INTEGER NOT NULL,
      metadata_json TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS ai_results (
      result_id TEXT PRIMARY KEY,
      user_name TEXT NOT NULL,
      media_id TEXT,
      r2_key TEXT,
      model_name TEXT,
      result_label TEXT,
      confidence REAL,
      result_json TEXT,
      processed_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ring_user_time ON ring_readings(user_name, recorded_at)`,
    `CREATE INDEX IF NOT EXISTS idx_media_user_time ON media_assets(user_name, captured_at)`,
    `CREATE INDEX IF NOT EXISTS idx_events_user_time ON events(user_name, started_at)`,
    `CREATE INDEX IF NOT EXISTS idx_ai_user_time ON ai_results(user_name, processed_at)`
  ];

  for (const statement of statements) {
    await env.DB.prepare(statement).run();
  }
}

function normalizePath(pathname) {
  return pathname.length > 1 ? pathname.replace(/\/$/, "") : pathname;
}

function json(data, status = 200) {
  return corsResponse(JSON.stringify(data), status, { "Content-Type": "application/json" });
}

function corsResponse(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,Authorization",
      ...headers
    }
  });
}
