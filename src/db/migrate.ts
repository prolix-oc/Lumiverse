import { Database } from "bun:sqlite";
import { readdirSync, existsSync, statSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { healCorruptDatabase } from "./maintenance";

/**
 * All migration files that are baked into baseline.sql.
 * The baseline replaces replaying these individually on fresh databases.
 */
const BASELINE_MIGRATIONS: readonly string[] = [
  "137_character_content_search.sql",
  "136_spindle_live_activities.sql",
  "001_settings.sql",
  "002_characters.sql",
  "003_chats.sql",
  "004_personas.sql",
  "005_world_books.sql",
  "006_secrets.sql",
  "007_presets.sql",
  "008_connection_profiles.sql",
  "009_preset_prompts.sql",
  "010_persona_world_book.sql",
  "011_images.sql",
  "012_world_book_entry_fields.sql",
  "013_connection_api_keys.sql",
  "014_extensions.sql",
  "015_auth_tables.sql",
  "016_add_user_id.sql",
  "017_packs.sql",
  "018_character_gallery.sql",
  "019_world_book_entry_vectorized.sql",
  "020_extension_ownership.sql",
  "021_performance_indexes.sql",
  "022_tokenizers.sql",
  "023_breakdown_user_scope.sql",
  "024_persona_title_folder.sql",
  "025_chat_chunks.sql",
  "026_query_cache_unique_constraint.sql",
  "027_fix_settings_secrets_pk.sql",
  "028_preset_engine.sql",
  "029_extension_branches.sql",
  "030_swipe_dates.sql",
  "031_regex_scripts.sql",
  "032_character_fts.sql",
  "033_world_book_vector_index_status.sql",
  "034_lumihub_link.sql",
  "035_push_subscriptions.sql",
  "036_regex_script_folder.sql",
  "037_image_gen_connections.sql",
  "038_memory_entities.sql",
  "039_memory_mentions.sql",
  "040_memory_relations.sql",
  "041_memory_salience.sql",
  "042_memory_consolidations.sql",
  "043_chat_chunks_cortex.sql",
  "044_chat_chunks_message_range.sql",
  "045_font_color_map.sql",
  "046_cortex_edge_enhancements.sql",
  "047_cortex_entity_enhancements.sql",
  "048_chat_memory_cache.sql",
  "048_dream_weaver_sessions.sql",
  "049_regex_script_id.sql",
  "050_cortex_vaults.sql",
  "051_tts_connections.sql",
  "052_cortex_perf_indexes.sql",
  "053_mcp_servers.sql",
  "054_normalize_usernames.sql",
  "055_databank.sql",
  "056_global_addons.sql",
  "056_saved_prompts.sql",
  "057_regex_script_pack_id.sql",
  "058_persona_pronouns.sql",
  "059_regex_script_preset_id.sql",
  "060_world_book_entries_fts.sql",
  "061_cortex_vault_chunks.sql",
  "062_fts_trigram_tokenizer.sql",
  "063_lumia_gender_default_any.sql",
  "064_theme_assets.sql",
  "065_regex_script_character_id.sql",
  "066_chat_chunks_cortex_warmup.sql",
  "066_dream_weaver_messages.sql",
  "066_spindle_image_ownership.sql",
  "068_migrate_dream_weaver_from_1_0.sql",
  "069_stt_connections.sql",
  "070_cortex_user_edits.sql",
  "071_import_consumed_tickets.sql",
  "072_world_books_folder.sql",
  "073_cortex_relation_user_edits.sql",
  "074_audio_files.sql",
  "075_persona_is_narrator.sql",
  "076_cortex_salience_peak.sql",
  "077_regex_target_array.sql",
  "078_chats_character_id_nullable.sql",
  "079_weaver_studio_tables.sql",
  "080_weaver_interview_lifecycle.sql",
  "081_weaver_bible_review.sql",
  "082_weaver_dynamic_lane.sql",
  "083_weaver_session_build_type.sql",
  "084_weaver_cast.sql",
  "085_weaver_people_rename.sql",
  "086_weaver_narration_mode.sql",
  "087_weaver_persona_plan.sql",
  "088_lumihub_share_usage_stats.sql",
  "088_multiplayer.sql",
  "089_sso_providers.sql",
  "090_sso_account_indexes.sql",
  "091_images_byte_size.sql",
  "092_characters_deleting_flag.sql",
  "093_preset_cache_revision.sql",
  "094_regex_actions.sql",
  "095_lumihub_link_user_scope.sql",
  "096_character_folders.sql",
  "097_persona_extended_pronouns.sql",
  "098_world_book_entry_exclude_greeting.sql",
  "098_world_book_entry_revision.sql",
  "099_character_library_scope.sql",
  "100_stream_deck_tokens.sql",
  "101_regex_script_extension_ownership.sql",
  "102_character_source_filename_index.sql",
  "102_spindle_provider_scope.sql",
  "103_character_fts_update_columns.sql",
  "103_edit_and_send_outbox.sql",
  "104_world_book_source_filename_index.sql",
  "104_extension_grants_scoped_unique.sql",
  "105_st_migration_source_indexes.sql",
  "106_image_processing_queue.sql",
  "107_world_book_entry_order_index.sql",
  "108_images_skip_thumbnail_processing.sql",
  "109_illarin_instance.sql",
  "110_illarin_delivery_receipts.sql",
  "111_generation_outbox_connection_id.sql",
  "112_weaver_session_taste.sql",
  "113_better_auth_1_7_accounts.sql",
  "114_cleanup_stale_message_breakdowns.sql",
  "117_desktop_notification_destinations.sql",
  "118_desktop_oauth_provider.sql",
  "120_illarin_receipts_per_installation.sql",
  "122_world_book_entry_organization.sql",
  "123_character_library_migration.sql",
  "124_decision_connections.sql",
  "125_deletion_operations.sql",
  "126_image_references.sql",
  "127_ios_push_destinations.sql",
  "128_ios_live_activities.sql",
  "129_ios_activity_stage_sounds.sql",
  "130_android_push_destinations.sql",
  "131_ios_notification_delivery.sql",
  "132_ios_widgets.sql",
  "133_android_notification_relay.sql",
  "134_better_auth_provider_account_identity.sql",
  "135_auth_session_impersonation.sql",
  "138_cortex_live_ingestion_attempts.sql",
  "139_world_book_vector_retries.sql",
  "140_spindle_permission_denials.sql",
  "141_world_book_entries_fts_deferred.sql",
];

const BASELINE_SET = new Set(BASELINE_MIGRATIONS);

function isInsideGitRepo(startPath: string): boolean {
  let current = startPath;
  while (true) {
    if (existsSync(join(current, ".git"))) return true;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return false;
}

function shouldAllowCleanup(migrationsDir: string): boolean {
  // The extracted application is shared by every instance of this build.
  if (process.env.LUMIVERSE_BUNDLE_ID) return false;
  // Never prune if the app is running from a git checkout — developers
  // need the files, and a dirty worktree is dangerous.
  if (isInsideGitRepo(migrationsDir)) {
    return false;
  }
  // Respect explicit opt-in / opt-out env vars.
  if (process.env.LUMIVERSE_PRUNE_MIGRATIONS === "true") return true;
  if (process.env.LUMIVERSE_PRUNE_MIGRATIONS === "false") return false;
  // Default: allow cleanup when not inside a git repo (release installs).
  return true;
}

function cleanupOldMigrations(migrationsDir: string, db: Database): void {
  if (!shouldAllowCleanup(migrationsDir)) return;

  // Only prune if every baseline migration is recorded in _migrations.
  const applied = new Set(
    db.query("SELECT name FROM _migrations").all().map((r: any) => r.name)
  );
  for (const name of BASELINE_MIGRATIONS) {
    if (!applied.has(name)) return; // Baseline not fully applied — unsafe.
  }

  let removed = 0;
  for (const file of readdirSync(migrationsDir)) {
    if (!file.endsWith(".sql")) continue;
    if (!BASELINE_SET.has(file)) continue; // Keep post-baseline migrations.
    const path = join(migrationsDir, file);
    try {
      unlinkSync(path);
      removed++;
    } catch {
      // Ignore permission errors silently.
    }
  }

  if (removed > 0) {
    console.log(`[db] Pruned ${removed} squashed migration file(s).`);
  }
}

function repairDreamWeaverBaselineDrift(db: Database): void {
  const table = db
    .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dream_weaver_sessions'")
    .get();
  if (!table) return;

  const columns = db.query("PRAGMA table_info('dream_weaver_sessions')").all() as Array<{ name: string }>;
  const hasModel = columns.some((column) => column.name === "model");
  if (hasModel) return;

  console.log("[db] Repairing Dream Weaver baseline schema drift: adding missing model column.");
  db.run("ALTER TABLE dream_weaver_sessions ADD COLUMN model TEXT");
}

// The shipped baseline.sql was regenerated from a DB that already had
// migrations 072, 075, and 076 applied, so their schema changes are
// present after baseline bootstrap. Returns true when the migration's
// effect is already in place and the runner should record it as applied
// without re-running.
function isBaselineDriftAlreadyApplied(db: Database, file: string): boolean {
  if (file === "135_auth_session_impersonation.sql") {
    const columns = db.query("PRAGMA table_info('session')").all() as Array<{ name: string }>;
    return columns.some((column) => column.name === "impersonatedBy");
  }
  if (file === "072_world_books_folder.sql") {
    const columns = db.query("PRAGMA table_info('world_books')").all() as Array<{ name: string }>;
    return columns.some((column) => column.name === "folder");
  }
  if (file === "075_persona_is_narrator.sql") {
    const columns = db.query("PRAGMA table_info('personas')").all() as Array<{ name: string }>;
    return columns.some((column) => column.name === "is_narrator");
  }
  if (file === "076_cortex_salience_peak.sql") {
    const columns = db.query("PRAGMA table_info('memory_entities')").all() as Array<{ name: string }>;
    return columns.some((column) => column.name === "salience_peak");
  }
  if (file === "078_chats_character_id_nullable.sql") {
    const columns = db.query("PRAGMA table_info('chats')").all() as Array<{ name: string; notnull: number }>;
    const characterId = columns.find((column) => column.name === "character_id");
    return !!characterId && characterId.notnull === 0;
  }
  return false;
}

// Migrations that rebuild a table with child FKs (drop + recreate) must run
// with foreign-key enforcement off: with it on, DROP TABLE performs an
// implicit DELETE that fires ON DELETE CASCADE into every child table.
// PRAGMA foreign_keys is a no-op inside a transaction, so the runner flips
// it around the transaction instead of the .sql file doing it itself.
const FOREIGN_KEYS_OFF_MIGRATIONS = new Set([
  "078_chats_character_id_nullable.sql",
  // Table rebuild (drop + recreate) of extension_grants, which carries a child
  // FK into extensions with ON DELETE CASCADE.
  "104_extension_grants_scoped_unique.sql",
  // Better Auth 1.7 makes account.issuer required and adds a compound unique
  // identity index, which requires rebuilding SQLite's account table.
  "113_better_auth_1_7_accounts.sql",
]);

function applyMigrationWithForeignKeysOff(db: Database, file: string, sql: string): void {
  db.run("PRAGMA foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.run(sql);
      db.run("INSERT INTO _migrations (name) VALUES (?)", [file]);
    })();
    const violations = db.query("PRAGMA foreign_key_check").all();
    if (violations.length > 0) {
      console.warn(
        `[db] WARNING: ${violations.length} foreign key violation(s) present after ${file} ` +
          `(database-wide check; orphaned rows may pre-date this migration). First:`,
        violations[0],
      );
    }
  } finally {
    db.run("PRAGMA foreign_keys = ON");
  }
}

function assertBetterAuthAccountMigrationReady(db: Database): void {
  const providerIds = db.query("SELECT DISTINCT providerId FROM account").all() as Array<{
    providerId: string;
  }>;
  const unsupported = providerIds
    .map((row) => row.providerId)
    .filter((providerId) =>
      providerId !== "credential"
      && providerId !== "siwe"
      && (!providerId || encodeURIComponent(providerId) !== providerId)
    );
  if (unsupported.length > 0) {
    throw new Error(
      "Better Auth 1.7 account migration cannot safely encode legacy provider IDs: "
        + unsupported.map((providerId) => JSON.stringify(providerId)).join(", ")
        + ". Rename or migrate these providers before restarting.",
    );
  }

  const collision = db.query(`
    SELECT
      CASE
        WHEN providerId = 'credential' THEN 'local:credential'
        WHEN providerId = 'siwe' THEN 'local:siwe'
        ELSE 'local:oauth:' || providerId
      END AS issuer,
      CASE WHEN providerId = 'credential' THEN userId ELSE accountId END AS accountId,
      COUNT(*) AS accountCount,
      COUNT(DISTINCT userId) AS userCount
    FROM account
    GROUP BY 1, 2
    HAVING COUNT(*) > 1
    LIMIT 1
  `).get() as {
    issuer: string;
    accountId: string;
    accountCount: number;
    userCount: number;
  } | null;
  if (collision) {
    throw new Error(
      `Better Auth 1.7 account identity collision for (${collision.issuer}, ${collision.accountId}): `
        + `${collision.accountCount} account rows across ${collision.userCount} user(s). `
        + "Resolve the duplicate account links before restarting.",
    );
  }
}

function assertProviderAccountIdentityReady(db: Database): void {
  const collision = db.query(`
    SELECT COUNT(*) AS accountCount, COUNT(DISTINCT userId) AS userCount
    FROM account
    GROUP BY providerId, accountId
    HAVING COUNT(*) > 1
    LIMIT 1
  `).get() as { accountCount: number; userCount: number } | null;
  if (collision) {
    // Never guess which user's login should win or silently discard tokens.
    // Do not log provider subjects or credentials in a startup diagnostic.
    throw new Error(
      "Better Auth account migration found duplicate provider/account links "
      + `(${collision.accountCount} rows across ${collision.userCount} users). `
      + "The account table has not been changed. Resolve the duplicate links before restarting.",
    );
  }
}

export async function runMigrations(db: Database, migrationsDir?: string): Promise<void> {
  const dir = migrationsDir || join(import.meta.dir, "migrations");

  try {
    db.run(`
      CREATE TABLE IF NOT EXISTS _migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        applied_at INTEGER NOT NULL DEFAULT (unixepoch())
      )
    `);
    // Quick sanity check to surface corruption immediately
    db.query("SELECT name FROM _migrations LIMIT 1").all();
  } catch (err: any) {
    if (err?.code && typeof err.code === "string" && err.code.startsWith("SQLITE_CORRUPT")) {
      console.warn(`[db] WARNING: SQLite database disk image is malformed (${err.code}) during migration init. Entering recovery path...`);
      healCorruptDatabase(db);

      // Retry table creation
      db.run(`
        CREATE TABLE IF NOT EXISTS _migrations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          applied_at INTEGER NOT NULL DEFAULT (unixepoch())
        )
      `);
    } else {
      throw err;
    }
  }

  // ── Baseline bootstrap for brand-new databases ────────────────────────────
  const migrationCount = db.query("SELECT COUNT(*) as c FROM _migrations").get() as { c: number };
  if (migrationCount.c === 0) {
    const baselinePath = join(import.meta.dir, "baseline.sql");
    if (existsSync(baselinePath) && statSync(baselinePath).isFile()) {
      console.log("[db] Applying baseline schema (fresh database)...");
      const baselineSql = await Bun.file(baselinePath).text();
      db.run(baselineSql);

      // Record every squashed migration so future runners skip them.
      const insert = db.prepare("INSERT OR IGNORE INTO _migrations (name) VALUES (?)");
      for (const name of BASELINE_MIGRATIONS) {
        insert.run(name);
      }
      insert.finalize();

      console.log(`[db] Baseline applied (${BASELINE_MIGRATIONS.length} migrations squashed).`);
    }
  }

  const applied = new Set(
    db.query("SELECT name FROM _migrations").all().map((r: any) => r.name)
  );

  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  // Build a set of base names (without numeric prefix) for already-applied migrations
  // so we can detect renumbered files and skip re-execution.
  const appliedBaseNames = new Set(
    [...applied].map((a) => a.replace(/^\d+_/, ""))
  );

  for (const file of files) {
    if (applied.has(file)) continue;

    const baseName = file.replace(/^\d+_/, "");
    if (appliedBaseNames.has(baseName)) {
      // Same migration was already applied under a different number — just record it
      console.log(`Skipping renumbered migration: ${file} (already applied)`);
      db.run("INSERT INTO _migrations (name) VALUES (?)", [file]);
      continue;
    }

    if (file === "068_migrate_dream_weaver_from_1_0.sql") {
      repairDreamWeaverBaselineDrift(db);
    }

    if (isBaselineDriftAlreadyApplied(db, file)) {
      console.log(`Skipping migration: ${file} (already present from baseline)`);
      db.run("INSERT INTO _migrations (name) VALUES (?)", [file]);
      continue;
    }

    const sql = await Bun.file(join(dir, file)).text();
    console.log(`Applying migration: ${file}`);

    if (file === "113_better_auth_1_7_accounts.sql") {
      assertBetterAuthAccountMigrationReady(db);
    }

    if (file === "134_better_auth_provider_account_identity.sql") {
      assertProviderAccountIdentityReady(db);
    }

    if (FOREIGN_KEYS_OFF_MIGRATIONS.has(file)) {
      applyMigrationWithForeignKeysOff(db, file, sql);
      continue;
    }

    db.transaction(() => {
      db.run(sql);
      db.run("INSERT INTO _migrations (name) VALUES (?)", [file]);
    })();
  }

  // ── Clean up squashed migration files on release installs ─────────────────
  cleanupOldMigrations(dir, db);
}
