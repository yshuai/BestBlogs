CREATE TABLE IF NOT EXISTS sources (
  day TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL,
  status TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, error TEXT,
  at TEXT, windowStart TEXT, windowEnd TEXT, token TEXT, lease INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day,id)
);
CREATE TABLE IF NOT EXISTS editions (
  day TEXT NOT NULL, edition INTEGER NOT NULL DEFAULT 1, publishedAt TEXT NOT NULL,
  PRIMARY KEY(day,edition)
);
CREATE TABLE IF NOT EXISTS chunks (
  day TEXT NOT NULL, bucket TEXT NOT NULL, part INTEGER NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY(day,bucket,part)
);
CREATE TABLE IF NOT EXISTS evidence (
  authorId TEXT NOT NULL, topic TEXT NOT NULL, method TEXT NOT NULL,
  status TEXT NOT NULL, url TEXT NOT NULL, date TEXT NOT NULL,
  PRIMARY KEY(authorId,topic,method,date,url)
);
CREATE TABLE IF NOT EXISTS preferences (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS seen (day TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(day,id));
CREATE INDEX IF NOT EXISTS by_article ON seen(id,day);
CREATE TABLE IF NOT EXISTS feedback (
  day TEXT NOT NULL, articleId TEXT NOT NULL, verdict TEXT NOT NULL,
  PRIMARY KEY(day,articleId)
);

CREATE TABLE IF NOT EXISTS model_connections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK(protocol IN ('openai-chat','workers-ai')),
  base_url TEXT NOT NULL DEFAULT '',
  binding TEXT NOT NULL DEFAULT '',
  secret_ref TEXT NOT NULL DEFAULT '',
  model_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  allow_remote INTEGER NOT NULL DEFAULT 0,
  capabilities_json TEXT NOT NULL,
  timeout_ms INTEGER NOT NULL DEFAULT 30000,
  concurrency INTEGER NOT NULL DEFAULT 2,
  daily_budget_micros INTEGER,
  price_micros_per_1k INTEGER,
  data_scope_json TEXT NOT NULL,
  runner TEXT NOT NULL DEFAULT 'direct' CHECK(runner IN ('direct','mac')),
  status TEXT NOT NULL DEFAULT 'untested' CHECK(status IN ('untested','passed','failed')),
  last_test_json TEXT,
  last_test_at TEXT,
  daily_request_limit INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS model_assignments (
  task TEXT PRIMARY KEY CHECK(task IN ('filter','summary','translate')),
  connection_id TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS model_cache (
  cache_key TEXT PRIMARY KEY,
  task TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS model_jobs (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  article_id TEXT NOT NULL,
  task TEXT NOT NULL CHECK(task IN ('filter','summary','translate')),
  connection_id TEXT NOT NULL,
  model_id TEXT NOT NULL DEFAULT '',
  cache_key TEXT NOT NULL,
  input_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  lease_token TEXT,
  lease_owner TEXT,
  lease_expires_at TEXT,
  usage_day TEXT,
  billable INTEGER NOT NULL DEFAULT 0,
  price_micros_per_1k INTEGER,
  reserved_micros INTEGER NOT NULL DEFAULT 0,
  reserved_input_tokens INTEGER NOT NULL DEFAULT 0,
  reserved_output_tokens INTEGER NOT NULL DEFAULT 0,
  result_json TEXT,
  error TEXT,
  error_code TEXT,
  late INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE(day, cache_key)
);
CREATE INDEX IF NOT EXISTS model_jobs_pending ON model_jobs(day,status,available_at,connection_id);
CREATE INDEX IF NOT EXISTS model_jobs_lease ON model_jobs(status,lease_expires_at);
CREATE INDEX IF NOT EXISTS model_jobs_cache ON model_jobs(cache_key);
CREATE TABLE IF NOT EXISTS model_usage (
  day TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_micros INTEGER NOT NULL DEFAULT 0,
  reserved_micros INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day,connection_id)
);
CREATE TABLE IF NOT EXISTS model_workers (
  id TEXT PRIMARY KEY,
  last_seen_at TEXT NOT NULL,
  last_claim_at TEXT
);
