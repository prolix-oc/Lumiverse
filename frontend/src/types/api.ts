// ---- Character ----
export type CharacterLibraryScope = 'mine' | 'shared';

export interface Character {
  id: string;
  name: string;
  avatar_path: string | null;
  image_id: string | null;
  description: string;
  personality: string;
  scenario: string;
  first_mes: string;
  mes_example: string;
  creator: string;
  creator_notes: string;
  system_prompt: string;
  post_history_instructions: string;
  folder: string;
  library_scope: CharacterLibraryScope;
  tags: string[];
  alternate_greetings: string[];
  talkativeness: number; // 0.0–1.0, default 0.5
  extensions: Record<string, any>;
  created_at: number;
  updated_at: number;
}

export interface CharacterPerspectiveLayer {
  id: string;
  image_id: string;
  label?: string;
  intensity: number;
}

export type CharacterIndexItem = Pick<Character, 'id' | 'name' | 'avatar_path' | 'image_id' | 'creator' | 'folder' | 'library_scope' | 'tags' | 'created_at' | 'updated_at'> & { avatar_crop_image_id?: string | null };

export interface CreateCharacterInput {
  name: string;
  description?: string;
  personality?: string;
  scenario?: string;
  first_mes?: string;
  mes_example?: string;
  creator?: string;
  creator_notes?: string;
  system_prompt?: string;
  post_history_instructions?: string;
  folder?: string;
  library_scope?: CharacterLibraryScope;
  tags?: string[];
  alternate_greetings?: string[];
  talkativeness?: number;
  extensions?: Record<string, any>;
}

export type UpdateCharacterInput = Partial<CreateCharacterInput>;

export interface CharacterSummary {
  id: string;
  name: string;
  description: string;
  preview_description: string;
  creator: string;
  folder: string;
  tags: string[];
  image_id: string | null;
  library_scope: CharacterLibraryScope;
  created_at: number;
  updated_at: number;
  has_alternate_greetings: boolean;
}

export interface CharacterPreview {
  character: CharacterSummary;
  lorebooks: { id: string; name: string }[];
  last_chat: {
    id: string;
    name: string;
    updated_at: number;
    last_message_preview: string;
  } | null;
  open_chat_id: string | null;
}

export interface CharacterFolderMutationResponse {
  updated: Character[];
  count: number;
}

export interface TagCount {
  tag: string;
  count: number;
}

// ---- Chat ----
export interface Chat {
  id: string;
  /** Null for temporary character-less chats (metadata.temporary). */
  character_id: string | null;
  name: string;
  metadata: Record<string, any>;
  created_at: number;
  updated_at: number;
  character_display_owner?: string | null;
}

export interface CreateChatInput {
  character_id: string;
  name?: string;
  metadata?: Record<string, any>;
  greeting_index?: number;
}

export interface RecentChat {
  id: string;
  character_id: string;
  name: string;
  metadata: Record<string, any>;
  created_at: number;
  updated_at: number;
  character_name: string;
  character_avatar_path: string | null;
  character_image_id: string | null;
  /** Total messages in the chat; rides along so list UIs avoid per-row fetches. */
  message_count: number;
  /** First 280 chars of the newest message, for list previews. */
  last_message_preview: string;
}

export interface GroupedRecentChat {
  character_id: string;
  character_name: string;
  character_avatar_path: string | null;
  character_image_id: string | null;
  character_perspective_layers?: CharacterPerspectiveLayer[];
  latest_chat_id: string;
  latest_chat_name: string;
  updated_at: number;
  chat_count: number;
  is_group: boolean;
  group_character_ids?: string[];
  group_name?: string;
  multiplayer?: boolean;
}

export interface HiddenRecentChat {
  id: string;
  character_id: string;
  name: string;
  character_name: string;
  character_avatar_path: string | null;
  character_image_id: string | null;
  updated_at: number;
  is_group: boolean;
}

export interface ChatSummary {
  id: string;
  name: string;
  message_count: number;
  created_at: number;
  updated_at: number;
  /** Truncated (<=280 chars) content of the most recent message, for list previews. */
  last_message_preview: string;
  multiplayer?: boolean;
}

// ---- Chat Branch Tree ----
export interface ChatTreeNode {
  id: string;
  name: string;
  created_at: number;
  updated_at: number;
  message_count: number;
  branch_at_message: string | null;
  branch_message_index: number | null;
  branch_message_preview: string | null;
  children: ChatTreeNode[];
}

// ---- Group Chat ----
export interface CreateGroupChatInput {
  character_ids: string[];
  name?: string;
  greeting_character_id?: string;
  greeting_index?: number;
}

export interface GroupChatMetadata {
  group: true;
  character_ids: string[];
  talkativeness_overrides?: Record<string, number>;
  concatenation_mode?: boolean;
  /**
   * Per-chat voice overrides. `narrator` overrides the global narration voice
   * for this chat; `characters[characterId]` overrides that member's speech
   * voice for this chat. Either field absent → fall back to character default
   * → global default.
   */
  voiceOverrides?: {
    narrator?: VoiceRef;
    characters?: Record<string, VoiceRef>;
  };
}

/**
 * Documented shape for `Character.extensions.ttsVoice`. The extensions field
 * is free-form JSON, so this is a soft contract — readers always null-check
 * and validate at runtime.
 */
export interface CharacterTtsExtension {
  ttsVoice?: VoiceRef;
}

// ---- Message Attachment ----
export interface MessageAttachment {
  type: "image" | "audio" | "video";
  image_id: string;
  mime_type: string;
  original_filename: string;
  width?: number;
  height?: number;
  /** Image-only: bounded WebP data URL for multiplayer peers that cannot fetch the host's image row. */
  relay_preview_url?: string;
  /**
   * Audio-only: the message swipe this audio was generated for. The
   * player is only visible when `message.swipe_id` matches. Undefined
   * on legacy audio (saved before this field existed) and on images —
   * interpreted as "applies to all swipes" so pre-existing recordings
   * aren't lost across the migration window.
   */
  swipe_id?: number;
}

// ---- Message ----
export interface MessageExtra {
  persona_id?: string;
  /** Set by the backend prompt assembler when a user_append or assistant_append
   *  Loom block injects content into this message. Messages with this tag are
   *  hidden from the chat list but still included in prompt assembly. */
  _loom_inject?: import('@/lib/loom/types').LoomInjectTag;
  _loom_block_id?: string;
  attachments?: MessageAttachment[];
  associative_regex_action_usage?: Record<string, {
    script_id: string;
    action_id: string;
    used_at: number;
    source_instance_id?: string;
  }>;
  [key: string]: any;
}

export interface Message {
  id: string;
  chat_id: string;
  index_in_chat: number;
  is_user: boolean;
  name: string;
  content: string;
  send_date: number;
  swipe_id: number;
  /**
   * List endpoints deliver a light projection: only the active swipe's text
   * is populated, non-active slots are null (length is preserved for the n/m
   * indicator and at-first/at-last checks). Swipe actions and single-message
   * fetches return fully populated arrays.
   */
  swipes: (string | null)[];
  swipe_dates: number[];
  extra: MessageExtra;
  parent_message_id: string | null;
  branch_id: string | null;
  created_at: number;
  /** Optimistic-concurrency token from messages.revision (server default 1). */
  revision?: number;
}

export interface ChatMessageSearchMatch {
  id: string;
  index_in_chat: number;
  offset: number;
}

export interface ChatMessageSearchResult {
  data: ChatMessageSearchMatch[];
  total: number;
  message_total: number;
  truncated: boolean;
}

export interface CreateMessageInput {
  is_user: boolean;
  name: string;
  content: string;
  extra?: Record<string, any>;
  parent_message_id?: string;
  branch_id?: string;
}

export interface UpdateMessageInput {
  content?: string;
  name?: string;
  extra?: Record<string, any>;
}

// ---- Connection Profile ----
export interface ConnectionProfile {
  id: string;
  name: string;
  provider: string;
  api_url: string;
  model: string;
  preset_id: string | null;
  is_default: boolean;
  has_api_key: boolean;
  metadata: Record<string, any>;
  created_at: number;
  updated_at: number;
}

export interface CreateConnectionProfileInput {
  name: string;
  provider: string;
  api_url?: string;
  api_key?: string;
  model?: string;
  preset_id?: string;
  is_default?: boolean;
  metadata?: Record<string, any>;
}

export type UpdateConnectionProfileInput = Partial<CreateConnectionProfileInput>;

export interface ProviderInfo {
  id: string
  name: string
  default_url: string
  capabilities?: {
    parameters?: Record<string, unknown>
  }
}

export interface ConnectionTestResult {
  success: boolean
  message: string
  provider: string
}

export interface ConnectionModelsResult {
  models: string[]
  model_labels?: Record<string, string>
  provider: string
  error?: string
}

export interface EmbeddingModelsPreviewInput {
  profile_id?: string
  provider?: EmbeddingConfig['provider']
  api_url?: string
  api_key?: string
}

export interface NanoGptUsageWindow {
  used: number
  remaining: number
  percentUsed: number
  resetAt: number | null
  limit: number | null
}

export interface NanoGptSubscriptionUsage {
  active: boolean
  allowOverage: boolean
  dailyInputTokens: NanoGptUsageWindow | null
  weeklyInputTokens: NanoGptUsageWindow | null
  dailyImages: NanoGptUsageWindow | null
  period: {
    currentPeriodEnd: string | null
  }
  state: string | null
  graceUntil: string | null
}

export interface ConnectionModelsPreviewInput {
  connection_id?: string;
  provider: string;
  api_url?: string;
  metadata?: Record<string, any>;
  api_key?: string;
  output_modalities?: string;
}

export interface PollinationsAuthUrlRequest {
  redirect_url: string;
  models?: string;
  budget?: number;
  expiry?: number;
  permissions?: string;
}

export interface PollinationsAuthUrlResponse {
  auth_url: string;
}

// ---- Image Gen Connection Profile ----
export interface ImageGenConnectionProfile {
  id: string;
  name: string;
  provider: string;
  api_url: string;
  model: string;
  is_default: boolean;
  has_api_key: boolean;
  default_parameters: Record<string, any>;
  metadata: Record<string, any>;
  created_at: number;
  updated_at: number;
}

export interface CreateImageGenConnectionInput {
  name: string;
  provider: string;
  api_url?: string;
  model?: string;
  is_default?: boolean;
  default_parameters?: Record<string, any>;
  metadata?: Record<string, any>;
  api_key?: string;
}

export type UpdateImageGenConnectionInput = Partial<CreateImageGenConnectionInput>;

export interface ImageGenConnectionTestResult {
  success: boolean;
  message: string;
  provider: string;
}

export interface ImageGenConnectionModelsResult {
  models: Array<{ id: string; label: string }>;
  provider: string;
  error?: string;
}

export interface ImageGenConnectionModelsPreviewInput {
  connection_id?: string;
  provider: string;
  api_url?: string;
  api_key?: string;
}

export interface ImageGenParameterSchema {
  type: 'number' | 'integer' | 'boolean' | 'string' | 'select' | 'image_array';
  default?: any;
  min?: number;
  max?: number;
  step?: number;
  description: string;
  required?: boolean;
  options?: Array<{ id: string; label: string }>;
  group?: string;
  /** Optional model-id prefixes that control when this parameter is shown. */
  modelPrefixes?: string[];
  /** When set, the UI fetches models from GET /image-gen-connections/:id/models/:modelSubtype */
  modelSubtype?: string;
}

export interface ImageGenProviderCapabilities {
  parameters: Record<string, ImageGenParameterSchema>;
  apiKeyRequired: boolean;
  modelListStyle: 'static' | 'dynamic' | 'google';
  staticModels?: Array<{ id: string; label: string }>;
  defaultUrl: string;
}

export interface ImageGenProviderInfo {
  id: string;
  name: string;
  capabilities: ImageGenProviderCapabilities;
}

// ---- Decision Connection ----
export type DecisionConnectionProfile = import('lumiverse-spindle-types').DecisionConnectionProfileDTO;

export interface CreateDecisionConnectionInput {
  name: string;
  provider: string;
  api_url?: string;
  model?: string;
  is_default?: boolean;
  default_parameters?: Record<string, any>;
  metadata?: Record<string, any>;
  api_key?: string;
}

export type UpdateDecisionConnectionInput = Partial<CreateDecisionConnectionInput>;

export interface DecisionConnectionTestResult {
  success: boolean;
  message: string;
  provider: string;
}

export interface DecisionConnectionModelsResult {
  models: DecisionModelInfo[];
  provider: string;
  error?: string;
}

export type DecisionProviderInfo = import('lumiverse-spindle-types').DecisionProviderDTO;
export type DecisionProviderCapabilities = DecisionProviderInfo['capabilities'];
export type DecisionModelInfo = import('lumiverse-spindle-types').DecisionModelDTO;

// ---- STT Connection ----
export interface SttConnectionProfile {
  id: string;
  name: string;
  provider: string;
  api_url: string;
  model: string;
  is_default: boolean;
  has_api_key: boolean;
  default_parameters: Record<string, any>;
  metadata: Record<string, any>;
  created_at: number;
  updated_at: number;
}

export interface CreateSttConnectionInput {
  name: string;
  provider: string;
  api_url?: string;
  model?: string;
  is_default?: boolean;
  default_parameters?: Record<string, any>;
  metadata?: Record<string, any>;
  api_key?: string;
}

export type UpdateSttConnectionInput = Partial<CreateSttConnectionInput>;

export interface SttConnectionTestResult {
  success: boolean;
  message: string;
  provider: string;
}

export interface SttConnectionModelsResult {
  models: Array<{ id: string; label: string }>;
  provider: string;
  error?: string;
}

export interface SttProviderCapabilities {
  apiKeyRequired: boolean;
  modelListStyle: 'static' | 'dynamic';
  staticModels?: Array<{ id: string; label: string }>;
  defaultUrl: string;
}

export interface SttProviderInfo {
  id: string;
  name: string;
  capabilities: SttProviderCapabilities;
}

// ---- TTS Connection ----
export interface TtsConnectionProfile {
  id: string;
  name: string;
  provider: string;
  api_url: string;
  model: string;
  voice: string;
  is_default: boolean;
  has_api_key: boolean;
  default_parameters: Record<string, any>;
  metadata: Record<string, any>;
  created_at: number;
  updated_at: number;
}

export interface CreateTtsConnectionInput {
  name: string;
  provider: string;
  api_url?: string;
  model?: string;
  voice?: string;
  is_default?: boolean;
  default_parameters?: Record<string, any>;
  metadata?: Record<string, any>;
  api_key?: string;
}

export type UpdateTtsConnectionInput = Partial<CreateTtsConnectionInput>;

export interface TtsConnectionTestResult {
  success: boolean;
  message: string;
  provider: string;
}

export interface TtsConnectionModelsResult {
  models: Array<{ id: string; label: string }>;
  provider: string;
  error?: string;
}

export interface TtsVoice {
  id: string;
  name: string;
  language?: string;
  gender?: string;
  description?: string;
  previewUrl?: string;
}

export interface TtsConnectionVoicesResult {
  voices: TtsVoice[];
  provider: string;
  error?: string;
}

export interface TtsLibraryVoice extends TtsVoice {
  accent?: string;
  age?: string;
  useCase?: string;
  rate?: number;
  noticePeriod?: number;
  liveModeration?: boolean;
}

export interface TtsVoiceLibraryOptions {
  page?: number;
  page_size?: number;
  search?: string;
  language?: string;
  gender?: 'male' | 'female' | 'neutral';
  sort?: 'trending' | 'created_date' | 'cloned_by_count' | 'usage_character_count_1y';
}

export interface TtsVoiceLibraryResult {
  voices: TtsLibraryVoice[];
  has_more: boolean;
  total_count?: number;
  provider: string;
  error?: string;
}

export interface TtsConnectionVoicesPreviewInput {
  connection_id?: string;
  provider: string;
  api_url?: string;
  api_key?: string;
  model?: string;
  metadata?: Record<string, any>;
}

export interface TtsConnectionModelsPreviewInput {
  connection_id?: string;
  provider: string;
  api_url?: string;
  api_key?: string;
  metadata?: Record<string, any>;
}

export interface QwenCustomVoice {
  id: string;
  name: string;
  prompt_id: string;
  transcript?: string;
  source_filename?: string;
  created_at: number;
}

export interface QwenCustomVoiceCreateResult {
  profile: TtsConnectionProfile;
  voice: QwenCustomVoice;
}

export interface QwenCustomVoiceDeleteResult {
  success: boolean;
  profile: TtsConnectionProfile | null;
}

/**
 * Reference to a specific TTS voice on a specific connection. Used wherever
 * a "voice choice" needs to persist beyond the global default: a character's
 * default voice (characters.extensions.ttsVoice), per-chat overrides
 * (chat.metadata.voiceOverrides), and the global narrator voice
 * (voiceSettings.narrationVoice).
 *
 * `voice` is the provider-side voice id (empty string falls back to the
 * connection's default voice). `parameters` holds synthesis overrides; speed overrides
 * the global speed for this voice when set.
 */
export interface VoiceRef {
  connectionId: string
  voice: string
  parameters?: Record<string, unknown> & { speed?: number }
}

export interface TtsParameterSchema {
  type: 'number' | 'integer' | 'boolean' | 'string' | 'select';
  label?: string;
  default?: any;
  min?: number;
  max?: number;
  step?: number;
  description: string;
  required?: boolean;
  options?: Array<{ id: string; label: string }>;
  group?: string;
  models?: string[];
  formats?: string[];
}

export interface TtsProviderCapabilities {
  parameters: Record<string, TtsParameterSchema>;
  apiKeyRequired: boolean;
  voiceListStyle: 'static' | 'dynamic';
  staticVoices?: TtsVoice[];
  supportsVoiceLibrary?: boolean;
  modelListStyle: 'static' | 'dynamic';
  staticModels?: Array<{ id: string; label: string }>;
  supportsStreaming: boolean;
  supportedFormats: string[];
  defaultUrl: string;
  defaultFormat: string;
}

export interface TtsProviderInfo {
  id: string;
  name: string;
  capabilities: TtsProviderCapabilities;
}

// ---- Persona ----
export interface PersonaAddon {
  id: string
  label: string
  content: string
  enabled: boolean
  sort_order: number
  /** When set, content is exposed as {{persona_outlet::name}} instead of {{persona}}. */
  outlet_name?: string | null
  /** Persona-specific artwork shown while this add-on is active. */
  avatar_image_id?: string
  /** Optional square crop of avatar_image_id, preferred for avatar surfaces. */
  avatar_crop_image_id?: string
}

export interface GlobalAddon {
  id: string
  label: string
  content: string
  sort_order: number
  metadata: Record<string, any>
  created_at: number
  updated_at: number
}

export interface AttachedGlobalAddon {
  id: string
  enabled: boolean
  /** Avatar overrides belong to the persona attachment, not the shared add-on. */
  avatar_image_id?: string
  avatar_crop_image_id?: string
}

export interface CharacterPersonaBinding {
  personaId: string
  addonStates?: Record<string, boolean>
}

export interface Persona {
  id: string;
  name: string;
  title: string;
  description: string;
  subjective_pronoun: string;
  objective_pronoun: string;
  possessive_pronoun: string;
  reflexive_pronoun: string;
  possessive_pronoun_standalone: string;
  avatar_path: string | null;
  image_id: string | null;
  attached_world_book_id: string | null;
  folder: string;
  is_default: boolean;
  is_narrator: boolean;
  metadata: Record<string, any>;
  created_at: number;
  updated_at: number;
}

export interface CreatePersonaInput {
  name: string;
  title?: string;
  description?: string;
  subjective_pronoun?: string;
  objective_pronoun?: string;
  possessive_pronoun?: string;
  reflexive_pronoun?: string;
  possessive_pronoun_standalone?: string;
  folder?: string;
  is_default?: boolean;
  is_narrator?: boolean;
  attached_world_book_id?: string | null;
  metadata?: Record<string, any>;
}

export type UpdatePersonaInput = Partial<CreatePersonaInput>;

export interface RenamePersonaFolderResponse {
  updated: Persona[];
  count: number;
}

export interface DeletePersonaFolderResponse {
  updated: Persona[];
  count: number;
}

// ---- Preset ----
export interface Preset {
  id: string;
  name: string;
  provider: string;
  parameters: Record<string, any>;
  prompt_order: any[];
  prompts: Record<string, any>;
  metadata: Record<string, any>;
  created_at: number;
  updated_at: number;
  /** Monotonic persisted revision used for conditional preset updates. */
  cache_revision?: number;
}

export interface CreatePresetInput {
  name: string;
  provider: string;
  parameters?: Record<string, any>;
  prompt_order?: any[];
  prompts?: Record<string, any>;
  metadata?: Record<string, any>;
}

export type UpdatePresetInput = Partial<CreatePresetInput> & {
  /** Transport-only precondition for an atomic cache revision check. */
  expected_cache_revision?: number;
};

export interface PresetRegistryItem {
  cache_revision?: number;
  id: string;
  name: string;
  provider: string;
  block_count: number;
  cover_url?: string | null;
  updated_at: number;
}

// ---- Character Gallery ----
export interface CharacterGalleryItem {
  id: string;
  image_id: string;
  /** Portable source for Markdown image embeds, preserved across CharX installs. */
  reference: string;
  caption: string;
  sort_order: number;
  created_at: number;
  width: number | null;
  height: number | null;
  mime_type: string;
}

export interface TagLibraryImportResult {
  tagDefinitions: number;
  characterMappings: number;
  matchedCharacters: number;
  updatedCharacters: number;
  unchangedCharacters: number;
  unmatchedMappings: number;
  addedTags: number;
  matchedBy: {
    source_filename: number;
    image_original_filename: number;
    normalized_name: number;
  };
  unmatchedFilenames: string[];
}

// ---- Image ----
export interface Image {
  id: string;
  filename: string;
  original_filename: string;
  mime_type: string;
  byte_size: number;
  width: number | null;
  height: number | null;
  has_thumbnail: boolean;
  created_at: number;
}

export interface ThemeAsset {
  id: string;
  bundle_id: string;
  slug: string;
  storage_type: 'image' | 'file';
  image_id: string | null;
  file_name: string | null;
  original_filename: string;
  mime_type: string;
  byte_size: number;
  tags: string[];
  metadata: Record<string, any>;
  created_at: number;
  updated_at: number;
}

// ---- World Book ----
export interface WorldBook {
  id: string;
  name: string;
  description: string;
  folder: string;
  metadata: Record<string, any>;
  created_at: number;
  updated_at: number;
}

export type WorldBookVectorIndexStatus = 'not_enabled' | 'pending' | 'indexed' | 'error'

export interface WorldBookEntry {
  folder: string;
  tags: string[];
  id: string;
  world_book_id: string;
  uid: string;
  outlet_name: string | null;
  wi_marker: string | null;
  wi_marker_side: "before" | "after" | null;
  key: string[];
  keysecondary: string[];
  content: string;
  comment: string;
  position: number;
  depth: number;
  role: string | null;
  order_value: number;
  selective: boolean;
  constant: boolean;
  disabled: boolean;
  group_name: string;
  group_override: boolean;
  group_weight: number;
  probability: number;
  scan_depth: number | null;
  case_sensitive: boolean;
  match_whole_words: boolean;
  automation_id: string | null;
  use_regex: boolean;
  prevent_recursion: boolean;
  exclude_recursion: boolean;
  delay_until_recursion: boolean;
  priority: number;
  sticky: number;
  cooldown: number;
  delay: number;
  selective_logic: number;
  use_probability: boolean;
  vectorized: boolean;
  vector_index_status: WorldBookVectorIndexStatus;
  vector_indexed_at: number | null;
  vector_index_error: string | null;
  revision: number;
  extensions: Record<string, any>;
  created_at: number;
  updated_at: number;
}
export interface WorldBookEntryConflict {
  id: string
  current: WorldBookEntry | null
}

export interface WorldBookEntryConflictPayload {
  error: 'world_book_entry_conflict'
  code: 'WORLD_BOOK_ENTRY_CONFLICT'
  conflicts: WorldBookEntryConflict[]
}

export interface WorldBookEntryPreconditionErrorPayload {
  error: string
  code: string
  field: string
  message: string
}

export interface WorldBookVectorSummary {
  total: number;
  enabled: number;
  non_empty: number;
  enabled_non_empty: number;
  not_enabled: number;
  pending: number;
  indexed: number;
  error: number;
}

export interface WorldBookReindexProgress {
  total: number;
  current: number;
  eligible: number;
  indexed: number;
  removed: number;
  skipped_not_enabled: number;
  skipped_disabled_or_empty: number;
  failed: number;
}

export interface WorldBookReindexResult extends WorldBookReindexProgress {
  success?: boolean;
}

export interface WorldBookDiagnostics {
  book_id: string;
  chat_id: string;
  attachment_sources: {
    character: boolean;
    persona: boolean;
    global: boolean;
    chat: boolean;
  };
  embeddings: {
    enabled: boolean;
    has_api_key: boolean;
    dimensions: number | null;
    vectorize_world_books: boolean;
    similarity_threshold: number;
    rerank_cutoff: number;
    ready: boolean;
  };
  vector_summary: WorldBookVectorSummary;
  query_preview: string;
  query_scope: {
    configured_scan_depth: number | null;
    visible_messages_available: number;
    vector_messages_selected: number;
    max_tokens: number;
    token_truncated: boolean;
  };
  lexical_query_previews: Array<{
    kind: 'anchors' | 'mixed' | 'topical';
    text: string;
  }>;
  eligible_entries: number;
  retrieval: {
    top_k: number;
    hits_before_threshold: number;
    hits_after_threshold: number;
    threshold_rejected: number;
    hits_after_rerank_cutoff: number;
    rerank_rejected: number;
    timings_ms: {
      query_build: number;
      query_embed: number;
      search: number;
      ranking: number;
      merge: number;
      total: number;
    };
  };
  keyword_hits: Array<{
    entry_id: string;
    comment: string;
  }>;
  vector_hits: Array<{
    entry_id: string;
    comment: string;
    score: number;
    distance: number;
    final_score: number;
    lexical_candidate_score: number | null;
    matched_primary_keys: string[];
    matched_secondary_keys: string[];
    matched_comment: string | null;
    score_breakdown: {
      vectorSimilarity: number;
      lexicalContentBoost: number;
      primaryExact: number;
      primaryPartial: number;
      secondaryExact: number;
      secondaryPartial: number;
      commentExact: number;
      commentPartial: number;
      focusBoost: number;
      supportingContextBoost: number;
      priority: number;
      broadPenalty: number;
      focusMissPenalty: number;
    };
    search_text_preview: string;
    rerank_rank: number | null;
    final_outcome_code:
      | 'injected_vector'
      | 'already_keyword'
      | 'blocked_by_group'
      | 'blocked_by_min_priority'
      | 'blocked_by_max_entries'
      | 'blocked_by_token_budget'
      | 'deduplicated'
      | 'blocked_during_final_assembly'
      | 'trimmed_by_top_k'
      | 'rejected_by_rerank_cutoff'
      | 'rejected_by_similarity_threshold';
    final_outcome_label: string;
    final_outcome_reason: string;
  }>;
  vector_trace: Array<{
    entry_id: string;
    comment: string;
    score: number;
    distance: number;
    final_score: number;
    lexical_candidate_score: number | null;
    matched_primary_keys: string[];
    matched_secondary_keys: string[];
    matched_comment: string | null;
    score_breakdown: {
      vectorSimilarity: number;
      lexicalContentBoost: number;
      primaryExact: number;
      primaryPartial: number;
      secondaryExact: number;
      secondaryPartial: number;
      commentExact: number;
      commentPartial: number;
      focusBoost: number;
      supportingContextBoost: number;
      priority: number;
      broadPenalty: number;
      focusMissPenalty: number;
    };
    search_text_preview: string;
    rerank_rank: number | null;
    final_outcome_code:
      | 'injected_vector'
      | 'already_keyword'
      | 'blocked_by_group'
      | 'blocked_by_min_priority'
      | 'blocked_by_max_entries'
      | 'blocked_by_token_budget'
      | 'deduplicated'
      | 'blocked_during_final_assembly'
      | 'trimmed_by_top_k'
      | 'rejected_by_rerank_cutoff'
      | 'rejected_by_similarity_threshold';
    final_outcome_label: string;
    final_outcome_reason: string;
  }>;
  blocker_messages: string[];
  stats: WorldInfoStats;
}

export interface CreateWorldBookInput {
  name: string;
  description?: string;
  folder?: string;
  metadata?: Record<string, any>;
}

export type UpdateWorldBookInput = Partial<CreateWorldBookInput>;

export interface RenameWorldBookFolderResponse {
  updated: WorldBook[];
  count: number;
}

export interface DeleteWorldBookFolderResponse {
  updated: WorldBook[];
  count: number;
}

export interface CreateWorldBookEntryInput {
  folder?: string;
  tags?: string[];
  outlet_name?: string | null;
  wi_marker?: string | null;
  wi_marker_side?: "before" | "after" | null;
  key?: string[];
  keysecondary?: string[];
  content?: string;
  comment?: string;
  position?: number;
  depth?: number;
  role?: string;
  order_value?: number;
  selective?: boolean;
  constant?: boolean;
  disabled?: boolean;
  group_name?: string;
  group_override?: boolean;
  group_weight?: number;
  probability?: number;
  scan_depth?: number;
  case_sensitive?: boolean;
  match_whole_words?: boolean;
  automation_id?: string;
  use_regex?: boolean;
  prevent_recursion?: boolean;
  exclude_recursion?: boolean;
  delay_until_recursion?: boolean;
  priority?: number;
  sticky?: number;
  cooldown?: number;
  delay?: number;
  selective_logic?: number;
  use_probability?: boolean;
  vectorized?: boolean;
  extensions?: Record<string, any>;
}

export interface UpdateWorldBookEntryInput extends CreateWorldBookEntryInput {
  expected_revision?: number;
}

export interface DuplicateWorldBookEntryInput {
  target_book_id?: string | null
  expected_revision?: number
}

export interface ReorderWorldBookEntriesInput {
  ordered_ids: string[];
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkDeleteInput {
  action: 'delete';
  entry_ids: string[];
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkMoveInput {
  action: 'move';
  entry_ids: string[];
  target_book_id: string;
  target_folder?: string;
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkRenumberInput {
  action: 'renumber';
  entry_ids: string[];
  start?: number | null;
  step?: number;
  direction?: 'asc' | 'desc';
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkAddKeywordInput {
  action: 'add_keyword';
  entry_ids: string[];
  keyword: string;
  target?: 'primary' | 'secondary';
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkSetPositionInput {
  action: 'set_position';
  entry_ids: string[];
  position: number;
  depth?: number;
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkSetActivationInput {
  action: 'set_activation';
  entry_ids: string[];
  activation: 'trigger' | 'constant' | 'vector';
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkSetTriggerInput {
  action: 'set_trigger';
  entry_ids: string[];
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkSetPriorityInput {
  action: 'set_priority';
  entry_ids: string[];
  priority: number;
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkSetDepthInput {
  action: 'set_depth';
  entry_ids: string[];
  depth: number;
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkSetEnabledInput {
  action: 'set_enabled';
  entry_ids: string[];
  enabled: boolean;
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkSetFieldsInput {
  action: 'set_fields';
  entry_ids: string[];
  fields: Partial<CreateWorldBookEntryInput>;
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkCopyInput {
  action: 'copy';
  entry_ids: string[];
  target_book_id: string;
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryBulkTagsInput {
  action: "add_tags" | "remove_tags";
  entry_ids: string[];
  tags: string[];
  expected_revisions?: Record<string, number>;
}

export interface WorldBookEntryFolderActionInput {
  action: "rename" | "remove" | "move";
  folder: string;
  target_folder?: string;
  target_book_id?: string;
}

export interface WorldBookEntryOrganizationSummary {
  total: number;
  unfiled: number;
  folders: Array<{ name: string; count: number }>;
  tags: Array<{ name: string; count: number }>;
}

export type WorldBookEntryBulkActionInput =
  | WorldBookEntryBulkTagsInput
  | WorldBookEntryBulkDeleteInput
  | WorldBookEntryBulkMoveInput
  | WorldBookEntryBulkRenumberInput
  | WorldBookEntryBulkAddKeywordInput
  | WorldBookEntryBulkSetPositionInput
  | WorldBookEntryBulkSetActivationInput
  | WorldBookEntryBulkSetTriggerInput
  | WorldBookEntryBulkSetPriorityInput
  | WorldBookEntryBulkSetDepthInput
  | WorldBookEntryBulkSetEnabledInput
  | WorldBookEntryBulkSetFieldsInput
  | WorldBookEntryBulkCopyInput;

export interface WorldBookEntryBulkActionResult {
  action: WorldBookEntryBulkActionInput['action'];
  affected: number;
  target_book_id?: string;
}

export type EmbeddingProvider = 'openai-compatible' | 'openai' | 'mistral' | 'cohere' | 'openrouter' | 'electronhub' | 'bananabread' | 'nanogpt' | 'nvidia-nim' | 'google' | 'google_vertex';

export interface EmbeddingProviderProfile {
  api_url: string;
  model: string;
  dimensions: number | null;
  send_dimensions: boolean;
  retrieval_top_k: number;
  hybrid_weight_mode: 'keyword_first' | 'balanced' | 'vector_first';
  preferred_context_size: number;
  batch_size: number;
  similarity_threshold: number;
  rerank_cutoff: number;
  vectorize_world_books: boolean;
  vectorize_chat_messages: boolean;
  vectorize_chat_documents: boolean;
  chat_memory_mode: 'conservative' | 'balanced' | 'aggressive';
  request_timeout: number;
  vertex_region?: string;
  has_api_key: boolean;
}

export interface EmbeddingConfig {
  enabled: boolean;
  provider: EmbeddingProvider;
  api_url: string;
  model: string;
  dimensions: number | null;
  send_dimensions: boolean;
  retrieval_top_k: number;
  hybrid_weight_mode: 'keyword_first' | 'balanced' | 'vector_first';
  preferred_context_size: number;
  batch_size: number;
  similarity_threshold: number;
  rerank_cutoff: number;
  vectorize_world_books: boolean;
  vectorize_chat_messages: boolean;
  vectorize_chat_documents: boolean;
  chat_memory_mode: 'conservative' | 'balanced' | 'aggressive';
  request_timeout: number;
  has_api_key: boolean;
  provider_profiles?: Partial<Record<EmbeddingProvider, EmbeddingProviderProfile>>;
  /** True when the server owner has enabled a shared embedding config and the
   *  current user is a non-owner inheriting it. The form should be read-only
   *  and the config is not user-editable while this flag is set. */
  inherited?: boolean;
}

export interface ChatMemorySettings {
  autoWarmup: boolean
  chunkTargetTokens: number
  chunkMaxTokens: number
  chunkOverlapTokens: number
  exclusionWindow: number
  queryContextSize: number
  retrievalTopK: number
  similarityThreshold: number
  queryStrategy: 'recent_messages' | 'last_user_message' | 'weighted_recent'
  queryMaxTokens: number
  memoryHeaderTemplate: string
  chunkTemplate: string
  chunkSeparator: string
  splitOnSceneBreaks: boolean
  splitOnTimeGapMinutes: number
  maxMessagesPerChunk: number
  quickMode: 'conservative' | 'balanced' | 'aggressive' | null
  injectionStrategy: 'fallback' | 'macro_only' | 'disabled'
}

export interface WorldInfoSettings {
  forceCaseSensitive: boolean;
  forceMatchWholeWords: boolean;
  globalScanDepth: number | null;
  maxRecursionPasses: number;
  maxActivatedEntries: number;
  maxTokenBudget: number;
  minPriority: number;
}

export interface WorldInfoStats {
  totalCandidates: number;
  activatedBeforeBudget: number;
  activatedAfterBudget: number;
  evictedByBudget: number;
  evictedByMinPriority: number;
  estimatedTokens: number;
  recursionPassesUsed: number;
  keywordActivated: number;
  vectorActivated: number;
  totalActivated: number;
  queryPreview: string;
}

export interface ActivatedWorldInfoEntry {
  id: string;
  comment: string;
  keys: string[];
  source: 'keyword' | 'vector';
  activationType: 'constant' | 'sticky' | 'keyword' | 'vector';
  score?: number;
  bookSource?: 'character' | 'persona' | 'chat' | 'global' | 'peer';
  bookId?: string;
  bookName?: string;
  activationOrder: number;
  firstTriggeredForBook: boolean;
  estimatedTokens: number;
  priority: number;
  position: number;
  depth: number;
  preventRecursion: boolean;
  triggerPhrase?: string;
  matchedPhrase?: string;
  matchedKey?: string;
  matchedTrigger?: string;
  trigger?: string;
  matchedPrimaryKeys?: string[];
  matchedSecondaryKeys?: string[];
  matchedBecause?: string;
  matchReason?: string;
  matchedContentPreview?: string;
  contentPreview?: string;
  whyActivated?: string;
  triggeringSentence?: string;
  messageExcerpt?: string;
  contextExcerpt?: string;
}

// ---- Pack ----
export interface Pack {
  id: string;
  user_id: string;
  name: string;
  author: string;
  cover_url: string | null;
  version: string;
  is_custom: boolean;
  source_url: string | null;
  extras: Record<string, any>;
  created_at: number;
  updated_at: number;
}

export interface LumiaItem {
  id: string;
  pack_id: string;
  name: string;
  avatar_url: string | null;
  author_name: string;
  definition: string;
  personality: string;
  behavior: string;
  gender_identity: 0 | 1 | 2 | 3;
  version: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export type LoomItemCategory = 'narrative_style' | 'loom_utility' | 'retrofit';

export interface LoomItem {
  id: string;
  pack_id: string;
  name: string;
  content: string;
  category: LoomItemCategory;
  author_name: string;
  version: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface LoomTool {
  id: string;
  pack_id: string;
  tool_name: string;
  display_name: string;
  description: string;
  prompt: string;
  input_schema: Record<string, any>;
  result_variable: string;
  store_in_deliberation: boolean;
  author_name: string;
  version: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface PackWithItems extends Pack {
  lumia_items: LumiaItem[];
  loom_items: LoomItem[];
  loom_tools: LoomTool[];
}

export interface CreatePackInput {
  name: string;
  author?: string;
  cover_url?: string;
  version?: string;
  is_custom?: boolean;
  source_url?: string;
  extras?: Record<string, any>;
}

export type UpdatePackInput = Partial<CreatePackInput>;

export interface CreateLumiaItemInput {
  name: string;
  avatar_url?: string;
  author_name?: string;
  definition?: string;
  personality?: string;
  behavior?: string;
  gender_identity?: 0 | 1 | 2 | 3;
  version?: string;
  sort_order?: number;
}

export type UpdateLumiaItemInput = Partial<CreateLumiaItemInput>;

export interface CreateLoomItemInput {
  name: string;
  content?: string;
  category?: LoomItemCategory;
  author_name?: string;
  version?: string;
  sort_order?: number;
}

export type UpdateLoomItemInput = Partial<CreateLoomItemInput>;

export interface CreateLoomToolInput {
  tool_name: string;
  display_name?: string;
  description?: string;
  prompt?: string;
  input_schema?: Record<string, any>;
  result_variable?: string;
  store_in_deliberation?: boolean;
  author_name?: string;
  version?: string;
  sort_order?: number;
}

export type UpdateLoomToolInput = Partial<CreateLoomToolInput>;

// ---- Import / Batch ----
/**
 * Portable LoRA hint embedded on a character card (extensions.lumiverse_image_gen_lora).
 * Surfaced on import so the UI can show "this character expects <file>" — never
 * used to auto-create a binding (the runtime binding is per-user).
 */
export interface PortableLoraReference {
  version: 1
  lora_filename: string
  weight: number
  base_tags?: string
  source_url?: string
}

export interface ImportResult {
  character: Character
  message?: string
  lumiverse_lora?: PortableLoraReference
}

export type CardMatchReason = 'source_filename' | 'name_and_creator' | 'name'

export interface CharacterUpdateMatchCandidate {
  id: string
  name: string
  creator: string
  image_id: string | null
  updated_at: number
  matchReason: CardMatchReason
}

export interface CardUpdateExtrasSummary {
  embeddedLorebookEntries: number
  lumiverseWorldBookCount: number
  regexScriptCount: number
  expressionCount: number
  expressionGroupCount: number
  galleryCount: number
  alternateAvatarCount: number
  alternateFieldKeys: string[]
  landingPerspectiveLayerCount: number
}

export interface CardUpdatePreview {
  format: 'json' | 'png' | 'charx' | 'jpeg_polyglot'
  filename: string
  incoming: {
    name: string
    description: string
    personality: string
    scenario: string
    first_mes: string
    mes_example: string
    creator: string
    creator_notes: string
    system_prompt: string
    post_history_instructions: string
    tags: string[]
    alternate_greetings: string[]
    extensions: Record<string, any>
  }
  hasAvatar: boolean
  avatarPreviewUrl: string | null
  extras: CardUpdateExtrasSummary
  matches?: CharacterUpdateMatchCandidate[]
}

export type CardScalarField =
  | 'name'
  | 'description'
  | 'personality'
  | 'scenario'
  | 'mes_example'
  | 'creator'
  | 'creator_notes'
  | 'system_prompt'
  | 'post_history_instructions'

export type FirstMesUpdateMode = 'keep' | 'replace' | 'replace_and_demote'
export type AlternateGreetingsUpdateMode = 'keep' | 'append_new' | 'replace_all' | 'select'
export type GreetingNamesUpdateMode = 'keep' | 'merge_missing' | 'overwrite'
export type TagsUpdateMode = 'keep' | 'merge' | 'replace'
export type AvatarUpdateMode = 'keep' | 'replace_primary' | 'add_alternate'
export type ExtensionsUpdateMode = 'keep' | 'merge_portable' | 'replace_portable'
export type WorldBookUpdateMode = 'keep' | 'import_new'
export type RegexUpdateMode = 'keep' | 'merge_new' | 'replace_character_bound'
export type CharxAssetsUpdateMode = 'keep' | 'merge' | 'replace'

export interface CardUpdateSelection {
  fields?: CardScalarField[]
  firstMesMode?: FirstMesUpdateMode
  alternateGreetingsMode?: AlternateGreetingsUpdateMode
  keepExistingGreetingIndices?: number[]
  selectedIncomingGreetingIndices?: number[]
  greetingNamesMode?: GreetingNamesUpdateMode
  tagsMode?: TagsUpdateMode
  avatarMode?: AvatarUpdateMode
  extensionsMode?: ExtensionsUpdateMode
  worldBookMode?: WorldBookUpdateMode
  regexMode?: RegexUpdateMode
  charxAssetsMode?: CharxAssetsUpdateMode
}

export interface CardUpdateApplySummary {
  updatedFields: string[]
  addedAlternateGreetings: number
  demotedFirstMes: boolean
  avatarUpdated: AvatarUpdateMode
  worldBooksImported: number
  regexScriptsImported: number
  charxAssetsApplied: boolean
}

export interface CardUpdateApplyResult {
  character: Character
  summary: CardUpdateApplySummary
}

export interface BulkImportResultItem {
  filename: string
  success: boolean
  character?: Character
  lorebook?: { name: string; entryCount: number }
  lumiverse_lora?: PortableLoraReference
  error?: string
  skipped?: boolean
}

export interface BulkImportResult {
  results: BulkImportResultItem[]
  summary: { total: number; imported: number; skipped: number; failed: number }
}

export type CharacterImportJobStatus = 'accepting' | 'processing' | 'complete' | 'cancelled' | 'error'

export interface CharacterImportJob {
  jobId: string
  status: CharacterImportJobStatus
  total: number
  uploaded: number
  processed: number
  results: BulkImportResultItem[]
  summary: { total: number; imported: number; skipped: number; failed: number }
  error?: string
}

export interface BulkPersonaImportResult {
  imported: Persona[]
  count: number
  failed: number
  errors: Array<{ index: number; name: string; error: string }>
  warnings: {
    detached_world_books: number
    skipped_asset_references: number
  }
}

export interface BatchDeleteResult {
  deleted: string[]
  failed: string[]
}
export interface BulkTagResult {
  updated: number;
  unchanged: number;
}

export interface LumiModule {
  key: string;
  name: string;
  enabled: boolean;
  prompt: string;
}


export interface LumiPipeline {
  key: string;
  name: string;
  enabled: boolean;
  modules: LumiModule[];
}

export interface LumiSidecarConfig {
  connectionProfileId: string | null;
  model: string | null;
  temperature: number;
  topP: number;
  maxTokensPerModule: number;
  contextWindow: number;
}

export interface BlockGroupConfig {
  name: string;
  mode: 'radio' | 'checkbox';
  order: number;
  collapsed?: boolean;
}

export interface LumiPresetMetadata {
  pipelines: LumiPipeline[];
  sidecar: LumiSidecarConfig;
  blockGroups?: BlockGroupConfig[];
}

export interface LumiFileFormat {
  version: 2;
  name: string;
  provider: string;
  pipelines: LumiPipeline[];
  sidecar: LumiSidecarConfig;
  blockGroups?: BlockGroupConfig[];
  parameters: Record<string, any>;
  prompts: Record<string, any>;
  prompt_order: any[];
}

// ---- Pagination ----
export interface PaginatedResult<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
}
