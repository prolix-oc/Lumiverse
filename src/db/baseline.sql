-- Lumiverse Database Baseline Schema
-- Includes schema changes through migration 137.
-- Fresh databases bootstrap from this file instead of replaying the full
-- migration stack. All squashed migration names are recorded in _migrations
-- so the runner treats them as already applied.

CREATE TABLE "account" (
  id TEXT PRIMARY KEY NOT NULL,
  accountId TEXT NOT NULL,
  providerId TEXT NOT NULL,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  accessToken TEXT,
  refreshToken TEXT,
  idToken TEXT,
  accessTokenExpiresAt INTEGER,
  refreshTokenExpiresAt INTEGER,
  scope TEXT,
  password TEXT,
  createdAt INTEGER NOT NULL DEFAULT (unixepoch()),
  updatedAt INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE audio_files (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  filename      TEXT NOT NULL,
  original_filename TEXT NOT NULL DEFAULT '',
  mime_type     TEXT NOT NULL DEFAULT '',
  size_bytes    INTEGER NOT NULL DEFAULT 0,
  duration_ms   INTEGER,
  created_at    INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE character_gallery (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  character_id  TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  image_id      TEXT NOT NULL REFERENCES images(id) ON DELETE CASCADE,
  caption       TEXT DEFAULT '',
  sort_order    INTEGER DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE characters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar_path TEXT,
  description TEXT NOT NULL DEFAULT '',
  personality TEXT NOT NULL DEFAULT '',
  scenario TEXT NOT NULL DEFAULT '',
  first_mes TEXT NOT NULL DEFAULT '',
  mes_example TEXT NOT NULL DEFAULT '',
  creator TEXT NOT NULL DEFAULT '',
  creator_notes TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  post_history_instructions TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  alternate_greetings TEXT NOT NULL DEFAULT '[]',
  extensions TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
, image_id TEXT REFERENCES images(id) ON DELETE SET NULL, user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE, deleting INTEGER NOT NULL DEFAULT 0, folder TEXT NOT NULL DEFAULT '', library_scope TEXT NOT NULL DEFAULT 'mine' CHECK(library_scope IN ('mine', 'shared')));

CREATE VIRTUAL TABLE characters_fts USING fts5(
  name, creator, tags,
  content='characters',
  content_rowid='rowid',
  tokenize='trigram'
);

CREATE TABLE chat_chunks (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  start_message_id TEXT NOT NULL,
  end_message_id TEXT NOT NULL,
  message_ids TEXT NOT NULL,
  content TEXT NOT NULL,
  token_count INTEGER NOT NULL,
  vectorized_at INTEGER,
  vector_model TEXT,
  retrieval_count INTEGER DEFAULT 0,
  last_retrieved_at INTEGER,
  avg_similarity_score REAL,
  has_dialogue INTEGER DEFAULT 1,
  has_action INTEGER DEFAULT 0,
  message_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, salience_score REAL DEFAULT NULL, emotional_tags TEXT DEFAULT NULL, entity_ids TEXT DEFAULT NULL, consolidation_id TEXT DEFAULT NULL, message_range_start INTEGER DEFAULT NULL, message_range_end INTEGER DEFAULT NULL, cortex_warmup_signature TEXT DEFAULT NULL, cortex_warmup_completed_at INTEGER DEFAULT NULL,
  cortex_live_attempted INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);

CREATE TABLE chat_memory_cache (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  settings_key TEXT NOT NULL,
  source_message_count INTEGER NOT NULL DEFAULT 0,
  query_preview TEXT NOT NULL DEFAULT '',
  chunks_json TEXT NOT NULL DEFAULT '[]',
  formatted TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  settings_source TEXT NOT NULL DEFAULT 'global',
  chunks_available INTEGER NOT NULL DEFAULT 0,
  chunks_pending INTEGER NOT NULL DEFAULT 0,
  retrieval_mode TEXT NOT NULL DEFAULT 'empty',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(chat_id, settings_key)
);

CREATE TABLE "chats" (
  id TEXT PRIMARY KEY,
  character_id TEXT REFERENCES characters(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE TABLE connection_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  api_url TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  preset_id TEXT REFERENCES presets(id) ON DELETE SET NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
, has_api_key INTEGER NOT NULL DEFAULT 0, user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE);

CREATE TABLE cortex_chat_links (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  chat_id         TEXT NOT NULL,
  link_type       TEXT NOT NULL CHECK(link_type IN ('vault', 'interlink')),
  vault_id        TEXT,
  target_chat_id  TEXT,
  label           TEXT DEFAULT '',
  enabled         INTEGER DEFAULT 1,
  priority        INTEGER DEFAULT 0,
  created_at      INTEGER NOT NULL,
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
  FOREIGN KEY (vault_id) REFERENCES cortex_vaults(id) ON DELETE CASCADE,
  FOREIGN KEY (target_chat_id) REFERENCES chats(id) ON DELETE CASCADE
);

CREATE TABLE cortex_vault_chunks (
  id                  TEXT PRIMARY KEY,
  vault_id            TEXT NOT NULL,
  source_chunk_id     TEXT NOT NULL,
  content             TEXT NOT NULL,
  salience_score      REAL,
  emotional_tags      TEXT DEFAULT '[]',
  entity_names        TEXT DEFAULT '[]',
  source_created_at   INTEGER NOT NULL,
  copied_at           INTEGER NOT NULL,
  FOREIGN KEY (vault_id) REFERENCES cortex_vaults(id) ON DELETE CASCADE
);

CREATE TABLE cortex_vault_entities (
  id                TEXT PRIMARY KEY,
  vault_id          TEXT NOT NULL,
  name              TEXT NOT NULL,
  entity_type       TEXT NOT NULL,
  aliases           TEXT DEFAULT '[]',
  description       TEXT DEFAULT '',
  status            TEXT DEFAULT 'active',
  facts             TEXT DEFAULT '[]',
  emotional_valence TEXT DEFAULT '{}',
  salience_avg      REAL DEFAULT 0.0,
  FOREIGN KEY (vault_id) REFERENCES cortex_vaults(id) ON DELETE CASCADE
);

CREATE TABLE cortex_vault_relations (
  id                  TEXT PRIMARY KEY,
  vault_id            TEXT NOT NULL,
  source_entity_name  TEXT NOT NULL,
  target_entity_name  TEXT NOT NULL,
  relation_type       TEXT NOT NULL,
  relation_label      TEXT,
  strength            REAL DEFAULT 0.5,
  sentiment           REAL DEFAULT 0.0,
  status              TEXT DEFAULT 'active',
  FOREIGN KEY (vault_id) REFERENCES cortex_vaults(id) ON DELETE CASCADE
);

CREATE TABLE cortex_vaults (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  source_chat_id  TEXT,
  name            TEXT NOT NULL,
  description     TEXT DEFAULT '',
  entity_count    INTEGER DEFAULT 0,
  relation_count  INTEGER DEFAULT 0,
  created_at      INTEGER NOT NULL, chunk_count INTEGER DEFAULT 0,
  FOREIGN KEY (source_chat_id) REFERENCES chats(id) ON DELETE SET NULL
);

CREATE TABLE databank_chunks (
  id            TEXT PRIMARY KEY,
  document_id   TEXT NOT NULL,
  databank_id   TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  chunk_index   INTEGER NOT NULL,
  content       TEXT NOT NULL,
  token_count   INTEGER NOT NULL DEFAULT 0,
  vectorized_at INTEGER,
  vector_model  TEXT,
  metadata      TEXT NOT NULL DEFAULT '{}',
  created_at    INTEGER NOT NULL,
  FOREIGN KEY (document_id) REFERENCES databank_documents(id) ON DELETE CASCADE,
  FOREIGN KEY (databank_id) REFERENCES databanks(id) ON DELETE CASCADE
);

CREATE TABLE databank_documents (
  id            TEXT PRIMARY KEY,
  databank_id   TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  slug          TEXT NOT NULL,
  file_path     TEXT NOT NULL,
  mime_type     TEXT NOT NULL DEFAULT '',
  file_size     INTEGER NOT NULL DEFAULT 0,
  content_hash  TEXT NOT NULL DEFAULT '',
  total_chunks  INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing', 'ready', 'error')),
  error_message TEXT,
  metadata      TEXT NOT NULL DEFAULT '{}',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  FOREIGN KEY (databank_id) REFERENCES databanks(id) ON DELETE CASCADE
);

CREATE TABLE databanks (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  scope       TEXT NOT NULL CHECK(scope IN ('global', 'character', 'chat')),
  scope_id    TEXT,
  enabled     INTEGER NOT NULL DEFAULT 1,
  metadata    TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE desktop_notification_destinations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'Lumiverse Desktop',
  platform TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen_at INTEGER
);

CREATE TABLE dream_weaver_messages (
  id            TEXT PRIMARY KEY,
  session_id    TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  seq           INTEGER NOT NULL,
  kind          TEXT NOT NULL,
  payload       TEXT NOT NULL,
  tool_name     TEXT,
  status        TEXT,
  supersedes_id TEXT,
  FOREIGN KEY (session_id) REFERENCES dream_weaver_sessions(id) ON DELETE CASCADE
);

CREATE TABLE dream_weaver_saved_prompts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '',
  negative_prompt TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE TABLE dream_weaver_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_number INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  dream_text TEXT NOT NULL DEFAULT '',
  tone TEXT,
  constraints TEXT,
  dislikes TEXT,
  persona_id TEXT,
  connection_id TEXT,
  model TEXT,
  draft TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  workspace_kind TEXT NOT NULL DEFAULT 'character',
  character_id TEXT,
  launch_chat_id TEXT,
  FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
  FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE SET NULL,
  FOREIGN KEY (connection_id) REFERENCES connection_profiles(id) ON DELETE SET NULL,
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE SET NULL
);

CREATE TABLE extension_grants (
  id TEXT PRIMARY KEY,
  extension_id TEXT NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  granted_at INTEGER NOT NULL DEFAULT (unixepoch()),
  scope TEXT NOT NULL DEFAULT 'system',
  UNIQUE(extension_id, permission, scope)
);

CREATE TABLE extension_permission_denials (
  extension_id TEXT NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  scope TEXT NOT NULL,
  PRIMARY KEY (extension_id, permission, scope)
);

CREATE TABLE extensions (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  author TEXT NOT NULL,
  description TEXT DEFAULT '',
  github TEXT NOT NULL,
  homepage TEXT DEFAULT '',
  permissions TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  installed_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  metadata TEXT DEFAULT '{}'
, install_scope TEXT NOT NULL DEFAULT 'operator', installed_by_user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE, branch TEXT DEFAULT NULL);

CREATE TABLE generation_outbox (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  branch_chat_id TEXT NOT NULL,
  edited_message_id TEXT NOT NULL,
  target_message_id TEXT,
  target_swipe_index INTEGER,
  expected_version INTEGER NOT NULL,
  generation_id TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK(mode IN ('normal', 'swipe')),
  status TEXT NOT NULL CHECK(status IN ('pending', 'claimed', 'running', 'completed', 'failed', 'cancelled')),
  lease_owner TEXT,
  lease_expires_at INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  last_error_code TEXT,
  terminal_reason TEXT,
  dispatched_at INTEGER,
  completed_at INTEGER,
  cancelled_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- Added by migrations/111_generation_outbox_connection_id.sql. MUST stay the
  -- LAST column: `ALTER TABLE ADD COLUMN` appends at the highest `cid`, and
  -- `src/db/migrate.baseline-sync.test.ts` compares raw `PRAGMA table_info`
  -- output (cid included) between a fresh-from-baseline database and a fully
  -- migrated one.
  connection_id TEXT
);

CREATE TABLE global_addons (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  label       TEXT NOT NULL DEFAULT '',
  content     TEXT NOT NULL DEFAULT '',
  sort_order  INTEGER NOT NULL DEFAULT 0,
  metadata    TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at  INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE illarin_instance (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  illarin_url TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  instance_name TEXT NOT NULL,
  application_name TEXT NOT NULL,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  access_token_encrypted TEXT NOT NULL,
  access_token_iv TEXT NOT NULL,
  access_token_tag TEXT NOT NULL,
  access_token_expires_at TEXT NOT NULL,
  refresh_token_encrypted TEXT NOT NULL,
  refresh_token_iv TEXT NOT NULL,
  refresh_token_tag TEXT NOT NULL,
  last_declaration_json TEXT,
  linked_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_refresh_at TEXT
);

CREATE TABLE illarin_delivery_receipt (
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  content_generation INTEGER NOT NULL,
  installed_at TEXT NOT NULL DEFAULT (datetime('now')),
  acknowledged_at TEXT,
  PRIMARY KEY (user_id, instance_id, delivery_id)
);

CREATE TABLE image_gen_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  api_url TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  has_api_key INTEGER NOT NULL DEFAULT 0,
  default_parameters TEXT NOT NULL DEFAULT '{}',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE image_processing_queue (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  image_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (image_id) REFERENCES images(id) ON DELETE CASCADE,
  UNIQUE (image_id, kind)
);

CREATE TABLE images (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  original_filename TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT '',
  width INTEGER,
  height INTEGER,
  has_thumbnail INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
, user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE, owner_extension_identifier TEXT, owner_character_id TEXT REFERENCES characters(id) ON DELETE SET NULL, owner_chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL, byte_size INTEGER NOT NULL DEFAULT 0, skip_thumbnail_processing INTEGER NOT NULL DEFAULT 0);

CREATE TABLE import_consumed_tickets (
  archive_id  TEXT PRIMARY KEY,
  consumed_at INTEGER NOT NULL,
  user_id     TEXT REFERENCES "user"(id) ON DELETE CASCADE,
  uses        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE loom_items (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'narrative_style',
  author_name TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '1.0.0',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE loom_tools (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL DEFAULT '',
  input_schema TEXT NOT NULL DEFAULT '{}',
  result_variable TEXT NOT NULL DEFAULT '',
  store_in_deliberation INTEGER NOT NULL DEFAULT 0,
  author_name TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '1.0.0',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE lumia_items (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  avatar_url TEXT,
  author_name TEXT NOT NULL DEFAULT '',
  definition TEXT NOT NULL DEFAULT '',
  personality TEXT NOT NULL DEFAULT '',
  behavior TEXT NOT NULL DEFAULT '',
  gender_identity INTEGER NOT NULL DEFAULT 3,
  version TEXT NOT NULL DEFAULT '1.0.0',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE lumihub_link (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  lumihub_url TEXT NOT NULL,
  ws_url TEXT NOT NULL,
  instance_name TEXT NOT NULL DEFAULT 'My Lumiverse',
  link_token_encrypted TEXT NOT NULL,
  link_token_iv TEXT NOT NULL,
  link_token_tag TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  linked_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_connected_at TEXT
, share_usage_stats INTEGER NOT NULL DEFAULT 0, user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE);

CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  transport_type TEXT NOT NULL DEFAULT 'streamable_http',
  url TEXT NOT NULL DEFAULT '',
  command TEXT NOT NULL DEFAULT '',
  args TEXT NOT NULL DEFAULT '[]',
  env TEXT NOT NULL DEFAULT '{}',
  has_headers INTEGER NOT NULL DEFAULT 0,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  auto_connect INTEGER NOT NULL DEFAULT 1,
  metadata TEXT NOT NULL DEFAULT '{}',
  last_connected_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE memory_consolidations (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    tier INTEGER NOT NULL DEFAULT 1,
    title TEXT,
    summary TEXT NOT NULL,
    source_chunk_ids TEXT DEFAULT '[]',
    source_consolidation_ids TEXT DEFAULT '[]',
    entity_ids TEXT DEFAULT '[]',
    message_range_start INTEGER,
    message_range_end INTEGER,
    time_range_start INTEGER,
    time_range_end INTEGER,
    salience_avg REAL DEFAULT 0.0,
    emotional_tags TEXT DEFAULT '[]',
    token_count INTEGER DEFAULT 0,
    vectorized_at INTEGER,
    vector_model TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);

CREATE TABLE memory_entities (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    name TEXT NOT NULL,
    entity_type TEXT NOT NULL DEFAULT 'character',
    aliases TEXT DEFAULT '[]',
    description TEXT DEFAULT '',
    first_seen_chunk_id TEXT,
    last_seen_chunk_id TEXT,
    first_seen_at INTEGER,
    last_seen_at INTEGER,
    mention_count INTEGER DEFAULT 0,
    salience_avg REAL DEFAULT 0.0,
    status TEXT DEFAULT 'active',
    status_changed_at INTEGER,
    facts TEXT DEFAULT '[]',
    emotional_valence TEXT DEFAULT '{}',
    metadata TEXT DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL, fact_extraction_status TEXT DEFAULT 'never', fact_extraction_last_attempt INTEGER, salience_breakdown TEXT DEFAULT '{"mentionComponent":0,"arcComponent":0,"graphComponent":0,"total":0}', last_mention_timestamp INTEGER, recent_mention_count INTEGER DEFAULT 0, confidence TEXT DEFAULT 'confirmed', user_edited_at INTEGER, salience_peak REAL DEFAULT 0.0,
    FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);

CREATE TABLE memory_font_colors (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    entity_id TEXT,
    hex_color TEXT NOT NULL,
    usage_type TEXT DEFAULT 'unknown',
    confidence REAL DEFAULT 0.0,
    sample_count INTEGER DEFAULT 0,
    sample_excerpt TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
    FOREIGN KEY (entity_id) REFERENCES memory_entities(id) ON DELETE SET NULL
);

CREATE TABLE memory_mentions (
    id TEXT PRIMARY KEY,
    entity_id TEXT NOT NULL,
    chunk_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    role TEXT DEFAULT 'present',
    excerpt TEXT,
    sentiment REAL DEFAULT 0.0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (entity_id) REFERENCES memory_entities(id) ON DELETE CASCADE,
    FOREIGN KEY (chunk_id) REFERENCES chat_chunks(id) ON DELETE CASCADE
);

CREATE TABLE memory_relations (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    source_entity_id TEXT NOT NULL,
    target_entity_id TEXT NOT NULL,
    relation_type TEXT NOT NULL,
    relation_label TEXT,
    strength REAL DEFAULT 0.5,
    sentiment REAL DEFAULT 0.0,
    evidence_chunk_ids TEXT DEFAULT '[]',
    first_established_at INTEGER,
    last_reinforced_at INTEGER,
    status TEXT DEFAULT 'active',
    metadata TEXT DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL, contradiction_flag TEXT DEFAULT 'none', contradiction_peer_id TEXT, sentiment_range TEXT, superseded_by TEXT, arc_ids TEXT DEFAULT '[]', first_seen_arc_id TEXT, last_seen_arc_id TEXT, last_evidence_timestamp INTEGER, decay_rate REAL DEFAULT 0.05, edge_salience REAL DEFAULT 0.0, label_aliases TEXT DEFAULT '[]', canonical_edge_id TEXT, merged_into TEXT, user_edited_at INTEGER,
    FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
    FOREIGN KEY (source_entity_id) REFERENCES memory_entities(id) ON DELETE CASCADE,
    FOREIGN KEY (target_entity_id) REFERENCES memory_entities(id) ON DELETE CASCADE
);

CREATE TABLE memory_salience (
    id TEXT PRIMARY KEY,
    chunk_id TEXT NOT NULL UNIQUE,
    chat_id TEXT NOT NULL,
    score REAL NOT NULL DEFAULT 0.0,
    score_source TEXT DEFAULT 'heuristic',
    emotional_tags TEXT DEFAULT '[]',
    status_changes TEXT DEFAULT '[]',
    narrative_flags TEXT DEFAULT '[]',
    has_dialogue INTEGER DEFAULT 0,
    has_action INTEGER DEFAULT 0,
    has_internal_thought INTEGER DEFAULT 0,
    word_count INTEGER DEFAULT 0,
    scored_at INTEGER NOT NULL,
    scored_by TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (chunk_id) REFERENCES chat_chunks(id) ON DELETE CASCADE
);

CREATE TABLE message_breakdowns (
  message_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
, user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  index_in_chat INTEGER NOT NULL,
  is_user INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  send_date INTEGER NOT NULL DEFAULT (unixepoch()),
  swipe_id INTEGER NOT NULL DEFAULT 0,
  swipes TEXT NOT NULL DEFAULT '[]',
  extra TEXT NOT NULL DEFAULT '{}',
  parent_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  branch_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
, swipe_dates TEXT NOT NULL DEFAULT '[]'
, revision INTEGER NOT NULL DEFAULT 1);

CREATE TABLE edit_and_send_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  branch_chat_id TEXT NOT NULL,
  edited_message_id TEXT NOT NULL,
  target_message_id TEXT,
  target_swipe_index INTEGER,
  generation_id TEXT NOT NULL,
  response TEXT NOT NULL,
  cursor TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, chat_id, request_id)
);

CREATE TABLE multiplayer_bans (
  id            TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL REFERENCES multiplayer_rooms(id) ON DELETE CASCADE,
  identity_kind TEXT NOT NULL,                                        -- mirrors participants
  identity_ref  TEXT NOT NULL,
  display_name  TEXT NOT NULL DEFAULT '',
  reason        TEXT NOT NULL DEFAULT '',
  banned_at     INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE multiplayer_participants (
  id               TEXT PRIMARY KEY,                                  -- participant id; also the author key stamped on messages.extra.mp
  room_id          TEXT NOT NULL REFERENCES multiplayer_rooms(id) ON DELETE CASCADE,
  role             TEXT NOT NULL DEFAULT 'peer',                      -- 'host' | 'peer'
  identity_kind    TEXT NOT NULL,                                     -- 'user' | 'token'
  identity_ref     TEXT NOT NULL,                                     -- user_id (local account) OR token subject (remote peer)
  display_name     TEXT NOT NULL DEFAULT '',                          -- peer-supplied, validated, UNTRUSTED
  persona_snapshot TEXT NOT NULL DEFAULT '{}',                        -- JSON frozen copy {name, description, pronouns?, avatarUrl?}
  status           TEXT NOT NULL DEFAULT 'active',                    -- 'active' | 'left' | 'kicked'
  joined_at        INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen        INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE multiplayer_rooms (
  id                          TEXT PRIMARY KEY,
  chat_id                     TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  host_user_id                TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  status                      TEXT NOT NULL DEFAULT 'open',          -- 'open' | 'locked' | 'closed'
  turn_strategy               TEXT NOT NULL DEFAULT 'round_robin',   -- 'round_robin' | 'freeform'
  freeform_deadline           INTEGER,                                -- unixepoch sec; null unless a freeform window is open
  turn_order                  TEXT NOT NULL DEFAULT '[]',            -- JSON array of participant ids (host-managed sequence)
  current_turn_participant_id TEXT,                                   -- round_robin: whose turn (always = turn_order[turn_index])
  turn_index                  INTEGER NOT NULL DEFAULT 0,
  round_counter               INTEGER NOT NULL DEFAULT 0,
  settings                    TEXT NOT NULL DEFAULT '{}',            -- JSON: maxPeers (<=8), freeformWindowSec, ...
  created_at                  INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at                  INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE packs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  cover_url TEXT,
  version TEXT NOT NULL DEFAULT '1.0.0',
  is_custom INTEGER NOT NULL DEFAULT 1,
  source_url TEXT,
  extras TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE personas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  avatar_path TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
, attached_world_book_id TEXT REFERENCES world_books(id) ON DELETE SET NULL, image_id TEXT REFERENCES images(id) ON DELETE SET NULL, user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE, title TEXT NOT NULL DEFAULT '', folder TEXT NOT NULL DEFAULT '', subjective_pronoun TEXT NOT NULL DEFAULT '', objective_pronoun TEXT NOT NULL DEFAULT '', possessive_pronoun TEXT NOT NULL DEFAULT '', is_narrator INTEGER NOT NULL DEFAULT 0, reflexive_pronoun TEXT NOT NULL DEFAULT '', possessive_pronoun_standalone TEXT NOT NULL DEFAULT '');

CREATE TABLE presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  parameters TEXT NOT NULL DEFAULT '{}',
  prompt_order TEXT NOT NULL DEFAULT '[]',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
, prompts TEXT NOT NULL DEFAULT '{}', user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE, engine TEXT NOT NULL DEFAULT 'classic', cache_revision INTEGER NOT NULL DEFAULT 0);

CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE query_vector_cache (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  query_hash TEXT NOT NULL,
  query_text TEXT NOT NULL,
  vector_json TEXT NOT NULL,
  hit_count INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE regex_scripts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  find_regex TEXT NOT NULL,
  replace_string TEXT NOT NULL DEFAULT '',
  flags TEXT NOT NULL DEFAULT 'gi',
  placement TEXT NOT NULL DEFAULT '["ai_output"]',
  scope TEXT NOT NULL DEFAULT 'global',
  scope_id TEXT,
  target TEXT NOT NULL DEFAULT 'response',
  min_depth INTEGER,
  max_depth INTEGER,
  trim_strings TEXT NOT NULL DEFAULT '[]',
  run_on_edit INTEGER NOT NULL DEFAULT 0,
  substitute_macros TEXT NOT NULL DEFAULT 'none',
  disabled INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
, folder TEXT NOT NULL DEFAULT '', script_id TEXT NOT NULL DEFAULT '', pack_id TEXT, preset_id TEXT, character_id TEXT, actions TEXT NOT NULL DEFAULT '[]', owner_extension_identifier TEXT);

CREATE TABLE "secrets" (
  key TEXT NOT NULL,
  encrypted_value TEXT NOT NULL,
  iv TEXT NOT NULL,
  tag TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE,
  PRIMARY KEY (key, user_id)
);

CREATE TABLE "session" (
  id TEXT PRIMARY KEY NOT NULL,
  expiresAt INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  createdAt INTEGER NOT NULL DEFAULT (unixepoch()),
  updatedAt INTEGER NOT NULL DEFAULT (unixepoch()),
  ipAddress TEXT,
  userAgent TEXT,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  impersonatedBy TEXT
);

CREATE TABLE "settings" (
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE,
  PRIMARY KEY (key, user_id)
);

CREATE TABLE sso_providers (
  id                      TEXT PRIMARY KEY,
  provider_kind           TEXT NOT NULL, -- 'authelia' | 'authentik' | 'keycloak' | 'custom_oidc'
  name                    TEXT NOT NULL,
  slug                    TEXT NOT NULL UNIQUE,
  enabled                 INTEGER NOT NULL DEFAULT 0,
  issuer_url              TEXT NOT NULL DEFAULT '',
  discovery_url           TEXT NOT NULL DEFAULT '',
  client_id               TEXT NOT NULL DEFAULT '',
  encrypted_client_secret TEXT,
  client_secret_iv        TEXT,
  client_secret_tag       TEXT,
  scopes                  TEXT NOT NULL DEFAULT '["openid","profile","email"]',
  pkce                    INTEGER NOT NULL DEFAULT 1,
  allow_signup            INTEGER NOT NULL DEFAULT 0,
  metadata                TEXT NOT NULL DEFAULT '{}',
  created_at              INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at              INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE stream_deck_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT '["characters:read","chats:read"]',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  expires_at INTEGER
);

CREATE TABLE stt_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  api_url TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  has_api_key INTEGER NOT NULL DEFAULT 0,
  default_parameters TEXT NOT NULL DEFAULT '{}',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE theme_assets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  bundle_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  storage_type TEXT NOT NULL,
  image_id TEXT REFERENCES images(id) ON DELETE CASCADE,
  file_name TEXT,
  original_filename TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT '',
  byte_size INTEGER NOT NULL DEFAULT 0,
  tags_json TEXT NOT NULL DEFAULT '[]',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE tokenizer_configs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  is_built_in INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE tokenizer_model_patterns (
  id TEXT PRIMARY KEY,
  tokenizer_id TEXT NOT NULL REFERENCES tokenizer_configs(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  is_built_in INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE tts_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  api_url TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  voice TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  has_api_key INTEGER NOT NULL DEFAULT 0,
  default_parameters TEXT NOT NULL DEFAULT '{}',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE "user" (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  emailVerified INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  createdAt INTEGER NOT NULL DEFAULT (unixepoch()),
  updatedAt INTEGER NOT NULL DEFAULT (unixepoch()),
  username TEXT UNIQUE,
  displayUsername TEXT,
  role TEXT DEFAULT 'user',
  banned INTEGER DEFAULT 0,
  banReason TEXT,
  banExpires INTEGER
);

CREATE TABLE "verification" (
  id TEXT PRIMARY KEY NOT NULL,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expiresAt INTEGER NOT NULL,
  createdAt INTEGER DEFAULT (unixepoch()),
  updatedAt INTEGER DEFAULT (unixepoch())
);

CREATE TABLE weaver_bible (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  spine TEXT NOT NULL DEFAULT '{}',            -- JSON: VEJA + links + contradiction + stance
  status TEXT NOT NULL DEFAULT 'pending',      -- pending|gated|flagged
  gated_at INTEGER, gate TEXT NOT NULL DEFAULT '{}', token_usage TEXT NOT NULL DEFAULT '{}', updated_at INTEGER,
  FOREIGN KEY (session_id) REFERENCES weaver_sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE TABLE weaver_extraction (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  committed_facts TEXT NOT NULL DEFAULT '[]', -- JSON, slot-tagged
  gaps TEXT NOT NULL DEFAULT '[]',            -- JSON
  edited_at INTEGER NOT NULL DEFAULT (unixepoch()), dynamic_questions TEXT NOT NULL DEFAULT '[]',
  FOREIGN KEY (session_id) REFERENCES weaver_sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE TABLE weaver_fields (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  field_name TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',      -- pending|streaming|passed|flagged|stale|manually_edited
  provenance TEXT NOT NULL DEFAULT '{}',       -- JSON: link back to bible
  token_usage TEXT NOT NULL DEFAULT '{}',      -- JSON
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (session_id) REFERENCES weaver_sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE TABLE weaver_interview_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  slot TEXT NOT NULL,
  axis TEXT NOT NULL DEFAULT '{}',            -- JSON: the spread offered
  response_kind TEXT,                          -- pick|blend|redirect|typed|inferred
  response TEXT NOT NULL DEFAULT '{}',         -- JSON
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (session_id) REFERENCES weaver_sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE TABLE "weaver_people" (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,                   -- the world session
  name TEXT NOT NULL,
  hook TEXT NOT NULL DEFAULT '',              -- the one-line hook
  origin TEXT NOT NULL DEFAULT 'proposed',    -- proposed|manual
  tier TEXT NOT NULL DEFAULT 'unfleshed',     -- unfleshed|extra|named
  interview TEXT NOT NULL DEFAULT '[]',       -- JSON: Named-weave Q&A, provenance-kinded
  npc_entry_id TEXT,                          -- the NPC-book entry once fleshed
  promoted_session_id TEXT,                   -- the character session promotion opened
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (session_id) REFERENCES weaver_sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE TABLE weaver_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_number INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  seed_type TEXT NOT NULL DEFAULT 'dream',
  seed_text TEXT NOT NULL DEFAULT '',
  seed_provenance TEXT NOT NULL DEFAULT '{}', -- JSON

  -- Studio flow
  stage TEXT NOT NULL DEFAULT 'dream',        -- dream|readback|interview|bible|render|finalize
  status TEXT NOT NULL DEFAULT 'draft',        -- draft|interviewing|bible|rendering|finalized

  -- Generation context
  connection_id TEXT,
  model TEXT,
  persona_id TEXT,

  -- Output (set on finalize)
  character_id TEXT,
  launch_chat_id TEXT, interview_started_at INTEGER, interview_completed_at INTEGER, build_type TEXT NOT NULL DEFAULT 'character', narration_mode TEXT, persona_plan TEXT,
  taste_profile TEXT NOT NULL DEFAULT '{}',

  FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
  FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE SET NULL,
  FOREIGN KEY (connection_id) REFERENCES connection_profiles(id) ON DELETE SET NULL,
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE SET NULL
);

CREATE TABLE weaver_taste (
  user_id TEXT PRIMARY KEY,
  profile TEXT NOT NULL DEFAULT '{}',          -- JSON
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE TABLE world_book_entries (
  id TEXT PRIMARY KEY,
  world_book_id TEXT NOT NULL REFERENCES world_books(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  key TEXT NOT NULL DEFAULT '[]',
  keysecondary TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  depth INTEGER NOT NULL DEFAULT 4,
  role TEXT,
  order_value INTEGER NOT NULL DEFAULT 100,
  selective INTEGER NOT NULL DEFAULT 0,
  constant INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  group_name TEXT NOT NULL DEFAULT '',
  group_override INTEGER NOT NULL DEFAULT 0,
  group_weight INTEGER NOT NULL DEFAULT 100,
  probability INTEGER NOT NULL DEFAULT 100,
  scan_depth INTEGER,
  case_sensitive INTEGER NOT NULL DEFAULT 0,
  match_whole_words INTEGER NOT NULL DEFAULT 0,
  automation_id TEXT,
  extensions TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
, use_regex INTEGER NOT NULL DEFAULT 0, prevent_recursion INTEGER NOT NULL DEFAULT 0, exclude_recursion INTEGER NOT NULL DEFAULT 0, delay_until_recursion INTEGER NOT NULL DEFAULT 0, priority INTEGER NOT NULL DEFAULT 10, sticky INTEGER NOT NULL DEFAULT 0, cooldown INTEGER NOT NULL DEFAULT 0, delay INTEGER NOT NULL DEFAULT 0, selective_logic INTEGER NOT NULL DEFAULT 0, use_probability INTEGER NOT NULL DEFAULT 1, vectorized INTEGER NOT NULL DEFAULT 0, vector_index_status TEXT NOT NULL DEFAULT 'not_enabled', vector_indexed_at INTEGER, vector_index_error TEXT, exclude_greeting INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1);

CREATE VIRTUAL TABLE world_book_entries_fts USING fts5(
  comment, content, key, keysecondary,
  content='world_book_entries',
  content_rowid='rowid',
  tokenize='trigram'
);

CREATE TABLE world_books (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
, user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE, folder TEXT NOT NULL DEFAULT '');

CREATE TABLE world_book_vector_retries (
  entry_id TEXT PRIMARY KEY NOT NULL REFERENCES world_book_entries(id) ON DELETE CASCADE,
  attempts INTEGER NOT NULL,
  retry_at INTEGER
);

CREATE TRIGGER world_book_vector_retries_reset AFTER UPDATE OF vector_index_status ON world_book_entries
WHEN OLD.vector_index_status = 'error' AND NEW.vector_index_status <> 'error' BEGIN
  DELETE FROM world_book_vector_retries WHERE entry_id = NEW.id;
END;

CREATE INDEX idx_account_provider_account
  ON account(providerId, accountId);

CREATE UNIQUE INDEX account_provider_accountId_uidx
  ON "account"(providerId, accountId);

CREATE INDEX idx_account_userId ON "account"(userId);

CREATE INDEX idx_account_user_provider
  ON account(userId, providerId);

CREATE INDEX idx_audio_files_user ON audio_files(user_id);

CREATE INDEX idx_cc_chat_cortex_warmup
  ON chat_chunks(chat_id, cortex_warmup_signature, created_at);

CREATE INDEX idx_cc_chat_created_desc
  ON chat_chunks(chat_id, created_at DESC);

CREATE INDEX idx_cc_chat_range ON chat_chunks(chat_id, message_range_start, message_range_end);

CREATE INDEX idx_cc_cortex_live_pending ON chat_chunks(chat_id)
  WHERE cortex_warmup_signature IS NULL AND cortex_live_attempted = 0;

CREATE INDEX idx_cc_chat_salience ON chat_chunks(chat_id, salience_score DESC);

CREATE INDEX idx_cc_chat_vectorized_created_desc
  ON chat_chunks(chat_id, created_at DESC)
  WHERE vectorized_at IS NOT NULL;

CREATE INDEX idx_cc_consolidation ON chat_chunks(consolidation_id);

CREATE INDEX idx_ccl_chat ON cortex_chat_links(chat_id);

CREATE INDEX idx_ccl_user ON cortex_chat_links(user_id);

CREATE INDEX idx_character_gallery_lookup
  ON character_gallery(user_id, character_id);

CREATE INDEX idx_characters_image_id ON characters(image_id);

CREATE INDEX idx_characters_user_id ON characters(user_id);

CREATE INDEX idx_characters_user_library_scope
  ON characters(user_id, library_scope);

CREATE INDEX idx_characters_user_library_scope_updated
  ON characters(user_id, library_scope, updated_at DESC);

CREATE INDEX idx_characters_user_source_filename
  ON characters(user_id, json_extract(extensions, '$._lumiverse_source_filename'));

CREATE INDEX idx_characters_user_updated ON characters(user_id, updated_at DESC);

CREATE INDEX idx_chat_chunks_chat ON chat_chunks(chat_id);

CREATE INDEX idx_chat_chunks_end_message ON chat_chunks(end_message_id);

CREATE INDEX idx_chat_chunks_vectorized ON chat_chunks(chat_id, vectorized_at);

CREATE INDEX idx_chats_character_id ON chats(character_id);

CREATE INDEX idx_chats_user_character ON chats(user_id, character_id, updated_at DESC);

CREATE INDEX idx_chats_user_id ON chats(user_id);

CREATE INDEX idx_chats_user_source_filename
  ON chats(user_id, json_extract(metadata, '$._lumiverse_source_filename'));

CREATE INDEX idx_chats_user_updated ON chats(user_id, updated_at DESC);

CREATE INDEX idx_cmc_chat_updated ON chat_memory_cache(chat_id, updated_at DESC);

CREATE INDEX idx_cmc_user_chat ON chat_memory_cache(user_id, chat_id);

CREATE INDEX idx_connection_profiles_user_id ON connection_profiles(user_id);

CREATE INDEX idx_connection_profiles_user_updated ON connection_profiles(user_id, updated_at DESC);

CREATE INDEX idx_cortex_vaults_user ON cortex_vaults(user_id);

CREATE INDEX idx_cvc_salience ON cortex_vault_chunks(vault_id, salience_score DESC);

CREATE INDEX idx_cvc_vault ON cortex_vault_chunks(vault_id);

CREATE INDEX idx_cve_vault ON cortex_vault_entities(vault_id);

CREATE INDEX idx_cvr_vault ON cortex_vault_relations(vault_id);

CREATE INDEX idx_databank_chunks_bank ON databank_chunks(databank_id);

CREATE INDEX idx_databank_chunks_doc ON databank_chunks(document_id);

CREATE INDEX idx_databank_chunks_user ON databank_chunks(user_id);

CREATE INDEX idx_databank_docs_bank ON databank_documents(databank_id);

CREATE INDEX idx_databank_docs_slug ON databank_documents(user_id, slug);

CREATE INDEX idx_databank_docs_user ON databank_documents(user_id);

CREATE INDEX idx_databanks_scope ON databanks(user_id, scope, scope_id);

CREATE INDEX idx_databanks_user ON databanks(user_id);

CREATE UNIQUE INDEX idx_desktop_notification_token
  ON desktop_notification_destinations(token_hash);

CREATE INDEX idx_desktop_notification_user
  ON desktop_notification_destinations(user_id, created_at DESC);

CREATE UNIQUE INDEX idx_desktop_notification_user_device
  ON desktop_notification_destinations(user_id, device_id);

CREATE INDEX idx_dw_saved_prompts_user
  ON dream_weaver_saved_prompts(user_id, updated_at DESC);

CREATE INDEX idx_dw_sessions_status
  ON dream_weaver_sessions(user_id, status);

CREATE INDEX idx_dw_sessions_user
  ON dream_weaver_sessions(user_id, created_at DESC);

CREATE UNIQUE INDEX idx_dw_sessions_user_number
  ON dream_weaver_sessions(user_id, session_number);

CREATE INDEX idx_dwm_session_seq
  ON dream_weaver_messages(session_id, seq);

CREATE INDEX idx_dwm_session_status
  ON dream_weaver_messages(session_id, status)
  WHERE kind = 'tool_card';

CREATE INDEX idx_extension_grants_scope
  ON extension_grants(extension_id, scope);

CREATE INDEX idx_extensions_install_scope ON extensions(install_scope);

CREATE INDEX idx_extensions_installed_by_user_id ON extensions(installed_by_user_id);

CREATE INDEX idx_generation_outbox_request
  ON generation_outbox(user_id, chat_id, request_id);

CREATE INDEX idx_generation_outbox_status_next
  ON generation_outbox(status, next_attempt_at);

CREATE INDEX idx_global_addons_user ON global_addons(user_id);

CREATE INDEX idx_ict_user_consumed
  ON import_consumed_tickets(user_id, consumed_at DESC);

CREATE INDEX idx_igc_default ON image_gen_connections(user_id, is_default);

CREATE INDEX idx_igc_user ON image_gen_connections(user_id);

CREATE INDEX idx_image_processing_queue_user_created
  ON image_processing_queue(user_id, created_at);

CREATE INDEX idx_images_user_id ON images(user_id);

CREATE INDEX idx_images_user_owner_character
  ON images(user_id, owner_character_id, created_at DESC);

CREATE INDEX idx_images_user_owner_chat
  ON images(user_id, owner_chat_id, created_at DESC);

CREATE INDEX idx_images_user_owner_extension
  ON images(user_id, owner_extension_identifier, created_at DESC);

CREATE UNIQUE INDEX idx_illarin_instance_user_id
ON illarin_instance(user_id);

CREATE INDEX idx_illarin_delivery_receipt_pending
ON illarin_delivery_receipt(user_id, instance_id, acknowledged_at);

CREATE INDEX idx_loom_items_pack_id ON loom_items(pack_id);

CREATE INDEX idx_loom_tools_pack_id ON loom_tools(pack_id);

CREATE INDEX idx_lumia_items_pack_id ON lumia_items(pack_id);

CREATE UNIQUE INDEX idx_lumihub_link_user_id
ON lumihub_link(user_id);

CREATE INDEX idx_mc_chat_range ON memory_consolidations(chat_id, message_range_start, message_range_end);

CREATE INDEX idx_mc_chat_tier ON memory_consolidations(chat_id, tier);

CREATE INDEX idx_mc_vectorized ON memory_consolidations(chat_id, vectorized_at);

CREATE INDEX idx_mcp_servers_enabled ON mcp_servers(user_id, is_enabled);

CREATE INDEX idx_mcp_servers_user ON mcp_servers(user_id);

CREATE INDEX idx_me_chat ON memory_entities(chat_id);

CREATE INDEX idx_me_chat_active_mentions_desc
  ON memory_entities(chat_id, mention_count DESC)
  WHERE status != 'inactive';

CREATE INDEX idx_me_chat_mentions_desc
  ON memory_entities(chat_id, mention_count DESC);

CREATE INDEX idx_me_chat_name ON memory_entities(chat_id, name COLLATE NOCASE);

CREATE INDEX idx_me_chat_type ON memory_entities(chat_id, entity_type);

CREATE INDEX idx_me_confidence ON memory_entities(chat_id, confidence);

CREATE INDEX idx_me_fact_status ON memory_entities(chat_id, fact_extraction_status, salience_avg);

CREATE INDEX idx_me_status ON memory_entities(chat_id, status);

CREATE INDEX idx_me_user_edited ON memory_entities(chat_id)
  WHERE user_edited_at IS NOT NULL;

CREATE INDEX idx_message_breakdowns_chat ON message_breakdowns(chat_id);

CREATE INDEX idx_message_breakdowns_user ON message_breakdowns(user_id);

CREATE INDEX idx_messages_chat_id ON messages(chat_id);

CREATE INDEX idx_messages_chat_index ON messages(chat_id, index_in_chat);

CREATE INDEX idx_messages_last_assistant ON messages(chat_id, is_user, index_in_chat DESC);

CREATE INDEX idx_messages_parent ON messages(parent_message_id);

CREATE INDEX idx_mfc_chat ON memory_font_colors(chat_id);

CREATE INDEX idx_mfc_chat_color ON memory_font_colors(chat_id, hex_color);

CREATE INDEX idx_mfc_entity ON memory_font_colors(entity_id);

CREATE INDEX idx_mm_chat_entity ON memory_mentions(chat_id, entity_id);

CREATE INDEX idx_mm_chunk ON memory_mentions(chunk_id);

CREATE INDEX idx_mm_entity ON memory_mentions(entity_id);

CREATE UNIQUE INDEX idx_mm_entity_chunk ON memory_mentions(entity_id, chunk_id);

CREATE UNIQUE INDEX idx_mp_bans_identity
  ON multiplayer_bans(room_id, identity_kind, identity_ref);

CREATE UNIQUE INDEX idx_mp_participants_identity
  ON multiplayer_participants(room_id, identity_kind, identity_ref);

CREATE INDEX idx_mp_participants_room ON multiplayer_participants(room_id, status);

CREATE UNIQUE INDEX idx_mp_rooms_chat ON multiplayer_rooms(chat_id);

CREATE INDEX idx_mp_rooms_host ON multiplayer_rooms(host_user_id);

CREATE INDEX idx_mr_active_source_salience
  ON memory_relations(chat_id, source_entity_id, edge_salience DESC, strength DESC)
  WHERE status = 'active' AND superseded_by IS NULL AND merged_into IS NULL AND contradiction_flag != 'suspect';

CREATE INDEX idx_mr_active_target_salience
  ON memory_relations(chat_id, target_entity_id, edge_salience DESC, strength DESC)
  WHERE status = 'active' AND superseded_by IS NULL AND merged_into IS NULL AND contradiction_flag != 'suspect';

CREATE INDEX idx_mr_chat ON memory_relations(chat_id);

CREATE INDEX idx_mr_contradiction ON memory_relations(chat_id, contradiction_flag);

CREATE INDEX idx_mr_edge_salience ON memory_relations(chat_id, edge_salience);

CREATE INDEX idx_mr_merged ON memory_relations(merged_into);

CREATE UNIQUE INDEX idx_mr_pair_type ON memory_relations(source_entity_id, target_entity_id, relation_type);

CREATE INDEX idx_mr_source ON memory_relations(source_entity_id);

CREATE INDEX idx_mr_target ON memory_relations(target_entity_id);

CREATE INDEX idx_mr_user_edited ON memory_relations(chat_id)
  WHERE user_edited_at IS NOT NULL;

CREATE INDEX idx_ms_chat ON memory_salience(chat_id);

CREATE INDEX idx_ms_chat_score ON memory_salience(chat_id, score DESC);

CREATE INDEX idx_ms_chunk ON memory_salience(chunk_id);

CREATE INDEX idx_packs_user_id ON packs(user_id);

CREATE INDEX idx_packs_user_updated ON packs(user_id, updated_at DESC);

CREATE INDEX idx_personas_attached_wb ON personas(attached_world_book_id);

CREATE INDEX idx_personas_image_id ON personas(image_id);

CREATE INDEX idx_personas_user_id ON personas(user_id);

CREATE INDEX idx_personas_user_source_filename
  ON personas(user_id, json_extract(metadata, '$._lumiverse_source_filename'));

CREATE INDEX idx_personas_user_updated ON personas(user_id, updated_at DESC);

CREATE INDEX idx_presets_user_id ON presets(user_id);

CREATE INDEX idx_presets_user_updated ON presets(user_id, updated_at DESC);

CREATE UNIQUE INDEX idx_push_subs_endpoint
  ON push_subscriptions(user_id, endpoint);

CREATE INDEX idx_push_subs_user
  ON push_subscriptions(user_id);

CREATE INDEX idx_query_cache_chat_hash ON query_vector_cache(chat_id, query_hash);

CREATE UNIQUE INDEX idx_query_cache_chat_hash_unique ON query_vector_cache(chat_id, query_hash);

CREATE INDEX idx_query_cache_expires ON query_vector_cache(expires_at);

CREATE INDEX idx_regex_scripts_character ON regex_scripts(character_id);

CREATE INDEX idx_regex_scripts_extension_owner
  ON regex_scripts(user_id, owner_extension_identifier)
  WHERE owner_extension_identifier IS NOT NULL;

CREATE INDEX idx_regex_scripts_pack ON regex_scripts(pack_id);

CREATE INDEX idx_regex_scripts_preset ON regex_scripts(preset_id);

CREATE INDEX idx_regex_scripts_scope
  ON regex_scripts(user_id, scope, scope_id);

CREATE UNIQUE INDEX idx_regex_scripts_script_id
  ON regex_scripts(user_id, script_id)
  WHERE script_id != '';

CREATE INDEX idx_regex_scripts_user_sort
  ON regex_scripts(user_id, sort_order ASC, created_at ASC);

CREATE INDEX idx_secrets_user_id ON secrets(user_id);

CREATE INDEX idx_session_token ON "session"(token);

CREATE INDEX idx_session_userId ON "session"(userId);

CREATE INDEX idx_settings_user_id ON settings(user_id);

CREATE INDEX idx_sso_providers_enabled ON sso_providers(enabled);

CREATE INDEX idx_stream_deck_tokens_user
ON stream_deck_tokens(user_id, created_at DESC);

CREATE INDEX idx_sttc_default ON stt_connections(user_id, is_default);

CREATE INDEX idx_sttc_user ON stt_connections(user_id);

CREATE INDEX idx_theme_assets_image_id
  ON theme_assets(image_id);

CREATE INDEX idx_theme_assets_user_bundle
  ON theme_assets(user_id, bundle_id);

CREATE UNIQUE INDEX idx_theme_assets_user_bundle_slug
  ON theme_assets(user_id, bundle_id, slug);

CREATE INDEX idx_tokenizer_model_patterns_priority ON tokenizer_model_patterns(priority DESC);

CREATE INDEX idx_tokenizer_model_patterns_tokenizer ON tokenizer_model_patterns(tokenizer_id);

CREATE INDEX idx_ttsc_default ON tts_connections(user_id, is_default);

CREATE INDEX idx_ttsc_user ON tts_connections(user_id);

CREATE INDEX idx_wbe_world_book_id ON world_book_entries(world_book_id);

CREATE INDEX idx_wbe_world_book_order
  ON world_book_entries(world_book_id, order_value, id);

CREATE INDEX idx_wbe_world_book_vector_index_status
ON world_book_entries(world_book_id, vector_index_status);

CREATE INDEX idx_wbe_world_book_vectorized ON world_book_entries(world_book_id, vectorized);

CREATE INDEX idx_weaver_fields_session ON weaver_fields(session_id, field_name);

CREATE INDEX idx_weaver_people_session ON weaver_people(user_id, session_id);

CREATE INDEX idx_weaver_sessions_status ON weaver_sessions(user_id, status);

CREATE INDEX idx_weaver_sessions_user ON weaver_sessions(user_id, updated_at DESC);

CREATE INDEX idx_weaver_turns_session ON weaver_interview_turns(session_id, seq);

CREATE INDEX idx_world_books_user_id ON world_books(user_id);

CREATE INDEX idx_world_books_user_source_filename
  ON world_books(user_id, json_extract(metadata, '$._lumiverse_source_filename'));

CREATE TRIGGER characters_fts_delete BEFORE DELETE ON characters BEGIN
  INSERT INTO characters_fts(characters_fts, rowid, name, creator, tags)
    VALUES ('delete', old.rowid, old.name, old.creator, old.tags);
END;

CREATE TRIGGER characters_fts_insert AFTER INSERT ON characters BEGIN
  INSERT INTO characters_fts(rowid, name, creator, tags)
    VALUES (new.rowid, new.name, new.creator, new.tags);
END;

CREATE TRIGGER characters_fts_update
BEFORE UPDATE OF name, creator, tags ON characters BEGIN
  INSERT INTO characters_fts(characters_fts, rowid, name, creator, tags)
    VALUES ('delete', old.rowid, old.name, old.creator, old.tags);
END;

CREATE TRIGGER characters_fts_update_after
AFTER UPDATE OF name, creator, tags ON characters BEGIN
  INSERT INTO characters_fts(rowid, name, creator, tags)
    VALUES (new.rowid, new.name, new.creator, new.tags);
END;

CREATE TRIGGER world_book_entries_fts_delete BEFORE DELETE ON world_book_entries BEGIN
  INSERT INTO world_book_entries_fts(world_book_entries_fts, rowid, comment, content, key, keysecondary)
    VALUES ('delete', old.rowid, old.comment, old.content, old.key, old.keysecondary);
END;

CREATE TRIGGER world_book_entries_fts_insert AFTER INSERT ON world_book_entries BEGIN
  INSERT INTO world_book_entries_fts(rowid, comment, content, key, keysecondary)
    VALUES (new.rowid, new.comment, new.content, new.key, new.keysecondary);
END;

CREATE TRIGGER world_book_entries_fts_update BEFORE UPDATE ON world_book_entries BEGIN
  INSERT INTO world_book_entries_fts(world_book_entries_fts, rowid, comment, content, key, keysecondary)
    VALUES ('delete', old.rowid, old.comment, old.content, old.key, old.keysecondary);
END;

CREATE TRIGGER world_book_entries_fts_update_after AFTER UPDATE ON world_book_entries BEGIN
  INSERT INTO world_book_entries_fts(rowid, comment, content, key, keysecondary)
    VALUES (new.rowid, new.comment, new.content, new.key, new.keysecondary);
END;

-- Better Auth OAuth 2.1 Provider + JWT signing schema. The desktop client is
-- public (no secret), native, PKCE-only, and restricted to the read-only
-- desktop status capability configured in src/auth/index.ts.

CREATE TABLE IF NOT EXISTS "jwks" (
  id TEXT PRIMARY KEY NOT NULL,
  publicKey TEXT NOT NULL,
  privateKey TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  expiresAt INTEGER,
  alg TEXT,
  crv TEXT
);

CREATE TABLE IF NOT EXISTS "oauthClient" (
  id TEXT PRIMARY KEY NOT NULL,
  clientId TEXT NOT NULL UNIQUE,
  clientSecret TEXT,
  clientDiscoveryId TEXT,
  disabled INTEGER DEFAULT 0,
  skipConsent INTEGER,
  enableEndSession INTEGER,
  subjectType TEXT,
  scopes TEXT,
  clientCredentialsScopes TEXT DEFAULT '[]',
  userId TEXT REFERENCES "user"(id) ON DELETE CASCADE,
  createdAt INTEGER,
  updatedAt INTEGER,
  name TEXT,
  uri TEXT,
  icon TEXT,
  contacts TEXT,
  tos TEXT,
  policy TEXT,
  softwareId TEXT,
  softwareVersion TEXT,
  softwareStatement TEXT,
  redirectUris TEXT NOT NULL,
  postLogoutRedirectUris TEXT,
  backchannelLogoutUri TEXT,
  backchannelLogoutSessionRequired INTEGER,
  tokenEndpointAuthMethod TEXT,
  applicationType TEXT,
  jwks TEXT,
  jwksUri TEXT,
  grantTypes TEXT,
  responseTypes TEXT,
  requirePKCE INTEGER,
  dpopBoundAccessTokens INTEGER DEFAULT 0,
  referenceId TEXT,
  metadata TEXT
);

CREATE INDEX IF NOT EXISTS idx_oauth_client_user ON "oauthClient"(userId);

CREATE TABLE IF NOT EXISTS "oauthResource" (
  id TEXT PRIMARY KEY NOT NULL,
  identifier TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  accessTokenTtl INTEGER,
  refreshTokenTtl INTEGER,
  signingAlgorithm TEXT,
  signingKeyId TEXT,
  allowedScopes TEXT,
  customClaims TEXT,
  dpopBoundAccessTokensRequired INTEGER DEFAULT 0,
  disabled INTEGER DEFAULT 0,
  createdAt INTEGER,
  updatedAt INTEGER,
  policyVersion INTEGER DEFAULT 1,
  metadata TEXT
);

CREATE TABLE IF NOT EXISTS "oauthClientResource" (
  id TEXT PRIMARY KEY NOT NULL,
  clientId TEXT NOT NULL REFERENCES "oauthClient"(clientId) ON DELETE CASCADE,
  resourceId TEXT NOT NULL REFERENCES "oauthResource"(identifier) ON DELETE CASCADE,
  metadata TEXT,
  createdAt INTEGER,
  UNIQUE(clientId, resourceId)
);

CREATE INDEX IF NOT EXISTS idx_oauth_client_resource_client ON "oauthClientResource"(clientId);
CREATE INDEX IF NOT EXISTS idx_oauth_client_resource_resource ON "oauthClientResource"(resourceId);

CREATE TABLE IF NOT EXISTS "oauthRefreshToken" (
  id TEXT PRIMARY KEY NOT NULL,
  token TEXT NOT NULL UNIQUE,
  clientId TEXT NOT NULL REFERENCES "oauthClient"(clientId) ON DELETE CASCADE,
  sessionId TEXT REFERENCES "session"(id) ON DELETE SET NULL,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  referenceId TEXT,
  authorizationCodeId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  expiresAt INTEGER NOT NULL,
  createdAt INTEGER NOT NULL,
  revoked INTEGER,
  rotatedAt INTEGER,
  rotationReplayResponse TEXT,
  rotationReplayExpiresAt INTEGER,
  authTime INTEGER,
  confirmation TEXT,
  scopes TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_refresh_client ON "oauthRefreshToken"(clientId);
CREATE INDEX IF NOT EXISTS idx_oauth_refresh_session ON "oauthRefreshToken"(sessionId);
CREATE INDEX IF NOT EXISTS idx_oauth_refresh_user ON "oauthRefreshToken"(userId);
CREATE INDEX IF NOT EXISTS idx_oauth_refresh_code ON "oauthRefreshToken"(authorizationCodeId);

CREATE TABLE IF NOT EXISTS "oauthAccessToken" (
  id TEXT PRIMARY KEY NOT NULL,
  token TEXT UNIQUE,
  clientId TEXT NOT NULL REFERENCES "oauthClient"(clientId) ON DELETE CASCADE,
  sessionId TEXT REFERENCES "session"(id) ON DELETE SET NULL,
  userId TEXT REFERENCES "user"(id) ON DELETE CASCADE,
  referenceId TEXT,
  authorizationCodeId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  refreshId TEXT REFERENCES "oauthRefreshToken"(id) ON DELETE CASCADE,
  expiresAt INTEGER NOT NULL,
  createdAt INTEGER NOT NULL,
  revoked INTEGER,
  confirmation TEXT,
  scopes TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_access_client ON "oauthAccessToken"(clientId);
CREATE INDEX IF NOT EXISTS idx_oauth_access_session ON "oauthAccessToken"(sessionId);
CREATE INDEX IF NOT EXISTS idx_oauth_access_user ON "oauthAccessToken"(userId);
CREATE INDEX IF NOT EXISTS idx_oauth_access_code ON "oauthAccessToken"(authorizationCodeId);
CREATE INDEX IF NOT EXISTS idx_oauth_access_refresh ON "oauthAccessToken"(refreshId);

CREATE TABLE IF NOT EXISTS "oauthConsent" (
  id TEXT PRIMARY KEY NOT NULL,
  clientId TEXT NOT NULL REFERENCES "oauthClient"(clientId) ON DELETE CASCADE,
  userId TEXT REFERENCES "user"(id) ON DELETE CASCADE,
  referenceId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  scopes TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_consent_client ON "oauthConsent"(clientId);
CREATE INDEX IF NOT EXISTS idx_oauth_consent_user ON "oauthConsent"(userId);

CREATE TABLE IF NOT EXISTS "oauthClientAssertion" (
  id TEXT PRIMARY KEY NOT NULL,
  expiresAt INTEGER NOT NULL
);

INSERT INTO "oauthClient" (
  id, clientId, disabled, skipConsent, enableEndSession, scopes,
  clientCredentialsScopes, createdAt, updatedAt, name, redirectUris,
  tokenEndpointAuthMethod, applicationType, grantTypes, responseTypes,
  requirePKCE, dpopBoundAccessTokens
) VALUES (
  'lumiverse-desktop',
  'lumiverse-desktop',
  0,
  1,
  0,
  '["openid","profile","offline_access","desktop:instance-status:read"]',
  '[]',
  unixepoch(),
  unixepoch(),
  'Lumiverse Desktop',
  '["http://127.0.0.1/callback"]',
  'none',
  'native',
  '["authorization_code","refresh_token"]',
  '["code"]',
  1,
  0
) ON CONFLICT(clientId) DO UPDATE SET
  disabled = 0,
  skipConsent = 1,
  scopes = excluded.scopes,
  redirectUris = excluded.redirectUris,
  tokenEndpointAuthMethod = 'none',
  applicationType = 'native',
  grantTypes = excluded.grantTypes,
  responseTypes = excluded.responseTypes,
  requirePKCE = 1,
  updatedAt = unixepoch();

-- 122: UI-only entry organization.
ALTER TABLE world_book_entries ADD COLUMN folder TEXT NOT NULL DEFAULT '';
ALTER TABLE world_book_entries ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';

-- 123: CharacterLibrary migration jobs and item identities.
-- Account-scoped, resumable bundle jobs. Archive paths are derived from job IDs.
CREATE TABLE cl_migration_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL,
  filename TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready',
  preview TEXT NOT NULL,
  progress TEXT NOT NULL DEFAULT '{}',
  report TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_cl_migration_jobs_user ON cl_migration_jobs(user_id, created_at DESC);

CREATE TABLE cl_migration_items (
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  source_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  destination_id TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, source_id, kind, source_key)
);

-- 124: Decision provider connections.
CREATE TABLE IF NOT EXISTS decision_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  api_url TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  has_api_key INTEGER NOT NULL DEFAULT 0,
  default_parameters TEXT NOT NULL DEFAULT '{}',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_decision_connections_user ON decision_connections(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_decision_connections_default ON decision_connections(user_id) WHERE is_default = 1;

-- 125: Durable completion receipts for background deletions.
CREATE TABLE IF NOT EXISTS deletion_operations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('accepted', 'completed', 'failed', 'unknown')),
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deletion_operations_entity ON deletion_operations(user_id, entity, entity_id);
CREATE INDEX IF NOT EXISTS idx_deletion_operations_updated ON deletion_operations(status, updated_at);

-- 126: Durable reverse image references, populated incrementally by the DB subprocess.
-- Native triggers record invalidations for all writers, including imports and extensions.
-- Do not trust negative lookups until every source is backfilled and dirty rows are refreshed.
CREATE TABLE image_references (
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  image_id TEXT NOT NULL,
  PRIMARY KEY (source_type, source_id, image_id)
) WITHOUT ROWID;
CREATE INDEX idx_image_references_lookup ON image_references(user_id, image_id);
CREATE TABLE image_reference_dirty (
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (source_type, source_id)
) WITHOUT ROWID;
CREATE INDEX idx_image_reference_dirty_user ON image_reference_dirty(user_id);
CREATE TABLE image_reference_index_state (
  source_type TEXT PRIMARY KEY,
  last_id TEXT,
  last_user_id TEXT,
  completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0, 1))
);
INSERT INTO image_reference_index_state(source_type) VALUES
  ('characters'), ('personas'), ('presets'), ('chats'), ('messages'), ('settings');
CREATE INDEX idx_character_gallery_image_reference ON character_gallery(user_id, image_id);
CREATE INDEX idx_characters_image_reference ON characters(user_id, image_id) WHERE deleting = 0;
CREATE INDEX idx_personas_image_reference ON personas(user_id, image_id);
CREATE INDEX idx_theme_assets_image_reference ON theme_assets(user_id, image_id);

CREATE TRIGGER image_refs_characters_insert AFTER INSERT ON characters
BEGIN
  DELETE FROM image_references WHERE source_type = 'characters' AND source_id = NEW.id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('characters', NEW.id, COALESCE(NEW.user_id, ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_characters_update AFTER UPDATE OF id, user_id, deleting, extensions, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, alternate_greetings ON characters
WHEN NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.deleting IS NOT OLD.deleting OR NEW.extensions IS NOT OLD.extensions OR NEW.description IS NOT OLD.description OR NEW.personality IS NOT OLD.personality OR NEW.scenario IS NOT OLD.scenario OR NEW.first_mes IS NOT OLD.first_mes OR NEW.mes_example IS NOT OLD.mes_example OR NEW.creator_notes IS NOT OLD.creator_notes OR NEW.system_prompt IS NOT OLD.system_prompt OR NEW.post_history_instructions IS NOT OLD.post_history_instructions OR NEW.alternate_greetings IS NOT OLD.alternate_greetings
BEGIN
  DELETE FROM image_references WHERE source_type = 'characters' AND source_id = OLD.id;
  DELETE FROM image_reference_dirty WHERE source_type = 'characters' AND source_id = OLD.id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('characters', NEW.id, COALESCE(NEW.user_id, ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_characters_delete AFTER DELETE ON characters
BEGIN
  DELETE FROM image_references WHERE source_type = 'characters' AND source_id = OLD.id;
  DELETE FROM image_reference_dirty WHERE source_type = 'characters' AND source_id = OLD.id;
END;

CREATE TRIGGER image_refs_personas_insert AFTER INSERT ON personas
BEGIN
  DELETE FROM image_references WHERE source_type = 'personas' AND source_id = NEW.id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('personas', NEW.id, COALESCE(NEW.user_id, ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_personas_update AFTER UPDATE OF id, user_id, metadata ON personas
WHEN NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.metadata IS NOT OLD.metadata
BEGIN
  DELETE FROM image_references WHERE source_type = 'personas' AND source_id = OLD.id;
  DELETE FROM image_reference_dirty WHERE source_type = 'personas' AND source_id = OLD.id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('personas', NEW.id, COALESCE(NEW.user_id, ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_personas_delete AFTER DELETE ON personas
BEGIN
  DELETE FROM image_references WHERE source_type = 'personas' AND source_id = OLD.id;
  DELETE FROM image_reference_dirty WHERE source_type = 'personas' AND source_id = OLD.id;
END;

CREATE TRIGGER image_refs_presets_insert AFTER INSERT ON presets
BEGIN
  DELETE FROM image_references WHERE source_type = 'presets' AND source_id = NEW.id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('presets', NEW.id, COALESCE(NEW.user_id, ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_presets_update AFTER UPDATE OF id, user_id, metadata ON presets
WHEN NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.metadata IS NOT OLD.metadata
BEGIN
  DELETE FROM image_references WHERE source_type = 'presets' AND source_id = OLD.id;
  DELETE FROM image_reference_dirty WHERE source_type = 'presets' AND source_id = OLD.id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('presets', NEW.id, COALESCE(NEW.user_id, ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_presets_delete AFTER DELETE ON presets
BEGIN
  DELETE FROM image_references WHERE source_type = 'presets' AND source_id = OLD.id;
  DELETE FROM image_reference_dirty WHERE source_type = 'presets' AND source_id = OLD.id;
END;

CREATE TRIGGER image_refs_chats_insert AFTER INSERT ON chats
BEGIN
  DELETE FROM image_references WHERE source_type = 'chats' AND source_id = NEW.id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('chats', NEW.id, COALESCE(NEW.user_id, ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    SELECT 'messages', id, COALESCE(NEW.user_id, '') FROM messages WHERE chat_id = NEW.id
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_chats_update AFTER UPDATE OF id, user_id, metadata ON chats
WHEN NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.metadata IS NOT OLD.metadata
BEGIN
  DELETE FROM image_references WHERE source_type = 'chats' AND source_id = OLD.id;
  DELETE FROM image_reference_dirty WHERE source_type = 'chats' AND source_id = OLD.id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('chats', NEW.id, COALESCE(NEW.user_id, ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    SELECT 'messages', id, COALESCE(NEW.user_id, '') FROM messages
    WHERE chat_id IN (OLD.id, NEW.id) AND (NEW.user_id IS NOT OLD.user_id OR NEW.id IS NOT OLD.id)
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_chats_delete AFTER DELETE ON chats
BEGIN
  DELETE FROM image_references WHERE source_type = 'chats' AND source_id = OLD.id;
  DELETE FROM image_reference_dirty WHERE source_type = 'chats' AND source_id = OLD.id;
END;

CREATE TRIGGER image_refs_messages_insert AFTER INSERT ON messages
BEGIN
  DELETE FROM image_references WHERE source_type = 'messages' AND source_id = NEW.id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('messages', NEW.id, COALESCE((SELECT user_id FROM chats WHERE id = NEW.chat_id), ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_messages_update AFTER UPDATE OF id, chat_id, extra, swipes, content ON messages
WHEN NEW.id IS NOT OLD.id OR NEW.chat_id IS NOT OLD.chat_id OR NEW.extra IS NOT OLD.extra OR NEW.swipes IS NOT OLD.swipes OR NEW.content IS NOT OLD.content
BEGIN
  DELETE FROM image_references WHERE source_type = 'messages' AND source_id = OLD.id;
  DELETE FROM image_reference_dirty WHERE source_type = 'messages' AND source_id = OLD.id;
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('messages', NEW.id, COALESCE((SELECT user_id FROM chats WHERE id = NEW.chat_id), ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_messages_delete AFTER DELETE ON messages
BEGIN
  DELETE FROM image_references WHERE source_type = 'messages' AND source_id = OLD.id;
  DELETE FROM image_reference_dirty WHERE source_type = 'messages' AND source_id = OLD.id;
END;

CREATE TRIGGER image_refs_settings_insert AFTER INSERT ON settings
BEGIN
  DELETE FROM image_references WHERE source_type = 'settings' AND source_id = json_array(NEW.key, NEW.user_id);
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('settings', json_array(NEW.key, NEW.user_id), COALESCE(NEW.user_id, ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_settings_update AFTER UPDATE OF key, user_id, value ON settings
WHEN NEW.key IS NOT OLD.key OR NEW.user_id IS NOT OLD.user_id OR NEW.value IS NOT OLD.value
BEGIN
  DELETE FROM image_references WHERE source_type = 'settings' AND source_id = json_array(OLD.key, OLD.user_id);
  DELETE FROM image_reference_dirty WHERE source_type = 'settings' AND source_id = json_array(OLD.key, OLD.user_id);
  INSERT INTO image_reference_dirty(source_type, source_id, user_id)
    VALUES ('settings', json_array(NEW.key, NEW.user_id), COALESCE(NEW.user_id, ''))
    ON CONFLICT(source_type, source_id) DO UPDATE SET user_id = excluded.user_id;
END;
CREATE TRIGGER image_refs_settings_delete AFTER DELETE ON settings
BEGIN
  DELETE FROM image_references WHERE source_type = 'settings' AND source_id = json_array(OLD.key, OLD.user_id);
  DELETE FROM image_reference_dirty WHERE source_type = 'settings' AND source_id = json_array(OLD.key, OLD.user_id);
END;

-- Android FCM destinations
CREATE TABLE IF NOT EXISTS android_push_destinations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL UNIQUE,
  transport TEXT NOT NULL CHECK (transport IN ('local', 'fcm')),
  device_token TEXT,
  project_id TEXT,
  server_origin TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT 'Lumiverse Android',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  registered_at INTEGER NOT NULL,
  delivery_mode TEXT NOT NULL DEFAULT 'direct' CHECK(delivery_mode IN ('direct','relay')),
  package_name TEXT NOT NULL DEFAULT 'chat.lumiverse.prototype',
  enrollment_id TEXT,
  relay_url TEXT,
  relay_credential TEXT,
  encryption_key TEXT,
  encryption_key_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_android_push_user ON android_push_destinations(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_android_push_token ON android_push_destinations(device_token) WHERE device_token IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_android_push_enrollment ON android_push_destinations(enrollment_id) WHERE enrollment_id IS NOT NULL;

-- iOS APNs destinations
CREATE TABLE IF NOT EXISTS ios_push_destinations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  device_token TEXT NOT NULL,
  bundle_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('development', 'production')),
  server_origin TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'Lumiverse iOS',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  registered_at INTEGER NOT NULL,
  delivery_mode TEXT NOT NULL DEFAULT 'direct' CHECK(delivery_mode IN ('direct', 'relay')),
  relay_credential TEXT,
  encryption_key TEXT,
  encryption_key_id TEXT,
  UNIQUE (device_token, bundle_id, environment),
  UNIQUE (user_id, device_id, bundle_id, environment)
);
CREATE INDEX IF NOT EXISTS idx_ios_push_user ON ios_push_destinations(user_id);

-- iOS Live Activities (including the persisted stage-sound high-water mark)
CREATE TABLE ios_live_activities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  generation_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  bundle_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('development', 'production')),
  server_origin TEXT NOT NULL,
  credential_hash TEXT NOT NULL,
  activity_id TEXT,
  push_token TEXT,
  token_registered_at INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  desired_phase TEXT NOT NULL,
  delivered_phase TEXT,
  last_timestamp INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  ended_at INTEGER,
  delivered_stage INTEGER NOT NULL DEFAULT -1,
  delivery_mode TEXT NOT NULL DEFAULT 'direct' CHECK(delivery_mode IN ('direct', 'relay')),
  relay_credential TEXT,
  UNIQUE(user_id, device_id, bundle_id, environment, generation_id)
);
CREATE INDEX idx_ios_live_activities_generation ON ios_live_activities(user_id, generation_id);
CREATE INDEX idx_ios_live_activities_expiry ON ios_live_activities(expires_at);

-- Removing/transferring an alert destination also revokes activities on that installation.
CREATE TRIGGER revoke_ios_destination_activities AFTER DELETE ON ios_push_destinations BEGIN
  DELETE FROM ios_live_activities WHERE user_id = OLD.user_id AND device_id = OLD.device_id
    AND bundle_id = OLD.bundle_id AND environment = OLD.environment;
END;

-- iOS widget registrations
CREATE TABLE ios_widget_registrations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  credential_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE(user_id, device_id)
);
CREATE INDEX idx_ios_widget_registrations_expiry ON ios_widget_registrations(expires_at);

CREATE TABLE spindle_live_activities (
  id TEXT PRIMARY KEY,
  extension_id TEXT REFERENCES extensions(id) ON DELETE SET NULL,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  activity_key TEXT NOT NULL,
  extension_name TEXT NOT NULL,
  content_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER NOT NULL,
  ended_at INTEGER,
  UNIQUE(extension_id, user_id, activity_key)
);
CREATE INDEX idx_spindle_live_activities_user ON spindle_live_activities(user_id, expires_at);
CREATE TABLE spindle_live_activity_clients (
  destination_id TEXT PRIMARY KEY REFERENCES ios_push_destinations(id) ON DELETE CASCADE,
  seen_at INTEGER NOT NULL
);
CREATE TABLE spindle_live_activity_devices (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES spindle_live_activities(id) ON DELETE CASCADE,
  destination_id TEXT NOT NULL REFERENCES ios_push_destinations(id) ON DELETE CASCADE,
  credential_hash TEXT NOT NULL,
  native_activity_id TEXT,
  token_epoch TEXT NOT NULL DEFAULT '',
  token_registered_at INTEGER NOT NULL DEFAULT 0,
  push_token TEXT,
  relay_credential TEXT,
  delivered_revision INTEGER NOT NULL DEFAULT 0,
  last_timestamp INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  dismissed INTEGER NOT NULL DEFAULT 0,
  UNIQUE(activity_id, destination_id)
);

-- Full-content search keeps the existing compact metadata FTS index intact.
-- Store only normalized alternate text: standard fields remain external content.
-- The FTS source view joins ordinary tables; json_each must not appear inside
-- an external-content view read internally by FTS5 (SQLITE_PREPARE_NO_VTAB).
CREATE TABLE character_search_text (
  character_id TEXT PRIMARY KEY NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  greetings TEXT NOT NULL DEFAULT '',
  variants TEXT NOT NULL DEFAULT ''
);

CREATE VIEW character_search_projection AS
SELECT c.id AS character_id,
  COALESCE((SELECT group_concat(value, char(10))
    FROM json_each(c.alternate_greetings) WHERE type = 'text'), '') AS greetings,
  COALESCE((SELECT group_concat(
      CASE WHEN json_type(document, '$.label') = 'text' THEN json_extract(document, '$.label') ELSE '' END
      || char(10) ||
      CASE WHEN json_type(document, '$.content') = 'text' THEN json_extract(document, '$.content') ELSE '' END,
      char(10))
    FROM (
      SELECT CASE WHEN v.type = 'object' THEN v.value ELSE '{}' END AS document
      FROM json_each(c.extensions, '$.alternate_fields') f
      JOIN json_each(CASE WHEN f.type = 'array' THEN f.value ELSE '[]' END) v
      WHERE f.key IN ('description', 'personality', 'scenario') AND v.type = 'object'
    )), '') AS variants
FROM characters c;

CREATE VIEW character_search_content AS
SELECT c.rowid AS rowid, c.id AS character_id,
  c.name, c.creator, c.tags, c.description, c.personality, c.scenario, c.first_mes, c.mes_example, c.creator_notes, c.system_prompt, c.post_history_instructions,
  t.greetings, t.variants
FROM characters c JOIN character_search_text t ON t.character_id = c.id;

CREATE VIRTUAL TABLE characters_content_fts USING fts5(
  name, creator, tags, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, greetings, variants,
  content='character_search_content',
  content_rowid='rowid',
  tokenize='trigram'
);

-- One transactional backfill at upgrade; a failed migration rolls back in full.
INSERT INTO character_search_text(character_id, greetings, variants)
  SELECT character_id, greetings, variants FROM character_search_projection;
INSERT INTO characters_content_fts(characters_content_fts) VALUES('rebuild');

CREATE TRIGGER characters_content_fts_insert AFTER INSERT ON characters BEGIN
  INSERT INTO character_search_text(character_id, greetings, variants)
    SELECT character_id, greetings, variants FROM character_search_projection WHERE character_id = new.id;
  INSERT INTO characters_content_fts(rowid, name, creator, tags, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, greetings, variants)
    SELECT rowid, name, creator, tags, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, greetings, variants FROM character_search_content WHERE character_id = new.id;
END;

CREATE TRIGGER characters_content_fts_delete BEFORE DELETE ON characters BEGIN
  INSERT INTO characters_content_fts(characters_content_fts, rowid, name, creator, tags, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, greetings, variants)
    SELECT 'delete', rowid, name, creator, tags, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, greetings, variants FROM character_search_content WHERE character_id = old.id;
  DELETE FROM character_search_text WHERE character_id = old.id;
END;

CREATE TRIGGER characters_content_fts_update BEFORE UPDATE OF name, creator, tags, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, alternate_greetings, extensions ON characters
WHEN old.name IS NOT new.name
  OR old.creator IS NOT new.creator
  OR old.tags IS NOT new.tags
  OR old.description IS NOT new.description
  OR old.personality IS NOT new.personality
  OR old.scenario IS NOT new.scenario
  OR old.first_mes IS NOT new.first_mes
  OR old.mes_example IS NOT new.mes_example
  OR old.creator_notes IS NOT new.creator_notes
  OR old.system_prompt IS NOT new.system_prompt
  OR old.post_history_instructions IS NOT new.post_history_instructions
  OR old.alternate_greetings IS NOT new.alternate_greetings
  OR json_extract(old.extensions, '$.alternate_fields') IS NOT json_extract(new.extensions, '$.alternate_fields')
BEGIN
  INSERT INTO characters_content_fts(characters_content_fts, rowid, name, creator, tags, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, greetings, variants)
    SELECT 'delete', rowid, name, creator, tags, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, greetings, variants FROM character_search_content WHERE character_id = old.id;
END;

CREATE TRIGGER characters_content_fts_update_after AFTER UPDATE OF name, creator, tags, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, alternate_greetings, extensions ON characters
WHEN old.name IS NOT new.name
  OR old.creator IS NOT new.creator
  OR old.tags IS NOT new.tags
  OR old.description IS NOT new.description
  OR old.personality IS NOT new.personality
  OR old.scenario IS NOT new.scenario
  OR old.first_mes IS NOT new.first_mes
  OR old.mes_example IS NOT new.mes_example
  OR old.creator_notes IS NOT new.creator_notes
  OR old.system_prompt IS NOT new.system_prompt
  OR old.post_history_instructions IS NOT new.post_history_instructions
  OR old.alternate_greetings IS NOT new.alternate_greetings
  OR json_extract(old.extensions, '$.alternate_fields') IS NOT json_extract(new.extensions, '$.alternate_fields')
BEGIN
  UPDATE character_search_text SET
    greetings = CASE WHEN old.alternate_greetings IS NOT new.alternate_greetings
      THEN (SELECT greetings FROM character_search_projection WHERE character_id = new.id) ELSE greetings END,
    variants = CASE WHEN json_extract(old.extensions, '$.alternate_fields') IS NOT json_extract(new.extensions, '$.alternate_fields')
      THEN (SELECT variants FROM character_search_projection WHERE character_id = new.id) ELSE variants END
    WHERE character_id = new.id;
  INSERT INTO characters_content_fts(rowid, name, creator, tags, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, greetings, variants)
    SELECT rowid, name, creator, tags, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, greetings, variants FROM character_search_content WHERE character_id = new.id;
END;

-- 141_message_search.sql (folded into the baseline; see migrations/ for comments)
-- Global message search: one trigram FTS index over every message's active
-- swipe text, independent of chat. Find-in-chat and history search keep their
-- scoped queries; this index answers "where did anyone say X".
--
-- The indexed text is the shared active-swipe projection from
-- src/db/searchable-message.ts: the selected swipe when it holds text, else
-- `content`, and NULL for Loom-injected messages (they are not real turns).
-- Keep this view text byte-identical to `searchableMessageText`; a unit test
-- asserts the stored view contains that expression.
--
-- FTS5 external content points at `message_search_text`, never at a view with
-- JSON table-valued functions inside (see 137 for why), so MATCH stays a pure
-- index lookup. Rows exist only for searchable messages, and the triggers keep
-- the projection and the index in lockstep for edits, swipes, and deletes.
CREATE VIEW message_search_source AS
SELECT m.id AS message_id, m.chat_id AS chat_id, m.is_user AS is_user, m.send_date AS send_date, CASE WHEN CASE WHEN m.extra='{}' OR NOT json_valid(m.extra) THEN 0
  ELSE CASE json_type(m.extra,'$._loom_inject')
    WHEN 'object' THEN 1 WHEN 'array' THEN 1 WHEN 'true' THEN 1
    WHEN 'text' THEN json_extract(m.extra,'$._loom_inject')!=''
    WHEN 'integer' THEN json_extract(m.extra,'$._loom_inject')!=0
    WHEN 'real' THEN json_extract(m.extra,'$._loom_inject')!=0
    ELSE 0 END END THEN NULL ELSE CASE
  WHEN m.swipes='[]' OR NOT json_valid(m.swipes) THEN m.content
  WHEN json_type(m.swipes)!='array' OR (typeof(m.swipe_id)='integer' AND m.swipe_id<0) THEN m.content
  WHEN json_type(m.swipes, '$[' || CASE WHEN typeof(m.swipe_id)='integer' THEN m.swipe_id ELSE 0 END || ']')='text' THEN json_extract(m.swipes, '$[' || CASE WHEN typeof(m.swipe_id)='integer' THEN m.swipe_id ELSE 0 END || ']')
  ELSE m.content END END AS text
FROM messages m;

CREATE TABLE message_search_text (
  rowid INTEGER PRIMARY KEY,
  message_id TEXT NOT NULL UNIQUE,
  chat_id TEXT NOT NULL,
  is_user INTEGER NOT NULL,
  send_date INTEGER NOT NULL,
  text TEXT NOT NULL
);

CREATE INDEX idx_message_search_text_chat ON message_search_text(chat_id);

CREATE VIRTUAL TABLE messages_fts USING fts5(
  text,
  content='message_search_text',
  content_rowid='rowid',
  tokenize='trigram'
);

-- One transactional backfill at upgrade; a failed migration rolls back in full.
INSERT INTO message_search_text(message_id, chat_id, is_user, send_date, text)
  SELECT message_id, chat_id, is_user, send_date, text FROM message_search_source
  WHERE text IS NOT NULL AND text <> '';
INSERT INTO messages_fts(messages_fts) VALUES('rebuild');

CREATE TRIGGER messages_search_insert AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text)
    SELECT 'delete', rowid, text FROM message_search_text WHERE message_id = new.id;
  DELETE FROM message_search_text WHERE message_id = new.id;
  INSERT INTO message_search_text(message_id, chat_id, is_user, send_date, text)
    SELECT message_id, chat_id, is_user, send_date, text FROM message_search_source
    WHERE message_id = new.id AND text IS NOT NULL AND text <> '';
  INSERT INTO messages_fts(rowid, text)
    SELECT rowid, text FROM message_search_text WHERE message_id = new.id;
END;

CREATE TRIGGER messages_search_delete BEFORE DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text)
    SELECT 'delete', rowid, text FROM message_search_text WHERE message_id = old.id;
  DELETE FROM message_search_text WHERE message_id = old.id;
END;

CREATE TRIGGER messages_search_update BEFORE UPDATE OF id, chat_id, send_date, content, swipes, swipe_id, extra ON messages
WHEN old.id IS NOT new.id
  OR old.chat_id IS NOT new.chat_id
  OR old.send_date IS NOT new.send_date
  OR old.content IS NOT new.content
  OR old.swipes IS NOT new.swipes
  OR old.swipe_id IS NOT new.swipe_id
  OR old.extra IS NOT new.extra
BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text)
    SELECT 'delete', rowid, text FROM message_search_text WHERE message_id = old.id;
  DELETE FROM message_search_text WHERE message_id = old.id;
END;

CREATE TRIGGER messages_search_update_after AFTER UPDATE OF id, chat_id, send_date, content, swipes, swipe_id, extra ON messages
WHEN old.id IS NOT new.id
  OR old.chat_id IS NOT new.chat_id
  OR old.send_date IS NOT new.send_date
  OR old.content IS NOT new.content
  OR old.swipes IS NOT new.swipes
  OR old.swipe_id IS NOT new.swipe_id
  OR old.extra IS NOT new.extra
BEGIN
  INSERT INTO message_search_text(message_id, chat_id, is_user, send_date, text)
    SELECT message_id, chat_id, is_user, send_date, text FROM message_search_source
    WHERE message_id = new.id AND text IS NOT NULL AND text <> '';
  INSERT INTO messages_fts(rowid, text)
    SELECT rowid, text FROM message_search_text WHERE message_id = new.id;
END;

-- Chat deletion cascades into messages; whether SQLite runs the message delete
-- trigger for foreign-key cascades depends on the pragmas in play, so clean up
-- any projection rows the cascade left behind. Idempotent when it already ran.
CREATE TRIGGER messages_search_chat_delete AFTER DELETE ON chats BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text)
    SELECT 'delete', rowid, text FROM message_search_text WHERE chat_id = old.id;
  DELETE FROM message_search_text WHERE chat_id = old.id;
END;
