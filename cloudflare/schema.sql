CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  owner_token_hash TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  idea TEXT NOT NULL DEFAULT '',
  genre TEXT NOT NULL DEFAULT 'Pop',
  mood TEXT NOT NULL DEFAULT 'Emotional',
  vocal TEXT NOT NULL DEFAULT 'Female',
  duration TEXT NOT NULL DEFAULT 'Standard',
  bpm INTEGER NOT NULL DEFAULT 120,
  lyrics TEXT NOT NULL,
  lyrics_language TEXT NOT NULL DEFAULT 'English',
  lyrics_approved INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('awaiting_approval','approved','processing','generated','failed')),
  audio_key TEXT,
  audio_filename TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  approved_at TEXT,
  started_at TEXT,
  generated_at TEXT
);
CREATE INDEX IF NOT EXISTS jobs_queue_idx ON jobs(status, created_at);
CREATE INDEX IF NOT EXISTS jobs_ip_created_idx ON jobs(ip_hash, created_at);
CREATE TABLE IF NOT EXISTS worker_status (
  id INTEGER PRIMARY KEY CHECK(id=1),
  state TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);