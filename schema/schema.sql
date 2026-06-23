DROP TABLE IF EXISTS ai_results;
DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS media_assets;
DROP TABLE IF EXISTS ring_readings;
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS devices;
DROP TABLE IF EXISTS users;

CREATE TABLE IF NOT EXISTS users (
  user_name TEXT PRIMARY KEY,
  age INTEGER,
  gender TEXT,
  source TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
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
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  user_name TEXT NOT NULL,
  session_date TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ring_readings (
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
);

CREATE TABLE IF NOT EXISTS media_assets (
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
);

CREATE TABLE IF NOT EXISTS events (
  event_id TEXT PRIMARY KEY,
  user_name TEXT NOT NULL,
  session_id TEXT,
  event_type TEXT NOT NULL,
  severity TEXT,
  summary TEXT,
  started_at INTEGER NOT NULL,
  metadata_json TEXT
);

CREATE TABLE IF NOT EXISTS ai_results (
  result_id TEXT PRIMARY KEY,
  user_name TEXT NOT NULL,
  media_id TEXT,
  r2_key TEXT,
  model_name TEXT,
  result_label TEXT,
  confidence REAL,
  result_json TEXT,
  processed_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ring_user_time ON ring_readings(user_name, recorded_at);
CREATE INDEX IF NOT EXISTS idx_media_user_time ON media_assets(user_name, captured_at);
CREATE INDEX IF NOT EXISTS idx_events_user_time ON events(user_name, started_at);
CREATE INDEX IF NOT EXISTS idx_ai_user_time ON ai_results(user_name, processed_at);
