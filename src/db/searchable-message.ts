// Shared projection for both find-in-chat and history search. Keep large swipe
// arrays and generation metadata inside SQLite. The empty string is a valid swipe.
const selectedSwipe = "'$[' || CASE WHEN typeof(m.swipe_id)='integer' THEN m.swipe_id ELSE 0 END || ']'";
const activeText = `CASE
  WHEN m.swipes='[]' OR NOT json_valid(m.swipes) THEN m.content
  WHEN json_type(m.swipes)!='array' OR (typeof(m.swipe_id)='integer' AND m.swipe_id<0) THEN m.content
  WHEN json_type(m.swipes, ${selectedSwipe})='text' THEN json_extract(m.swipes, ${selectedSwipe})
  ELSE m.content END`;

// Mirror the JS truthiness of extra._loom_inject, including legacy marker forms.
const injected = `CASE WHEN m.extra='{}' OR NOT json_valid(m.extra) THEN 0
  ELSE CASE json_type(m.extra,'$._loom_inject')
    WHEN 'object' THEN 1 WHEN 'array' THEN 1 WHEN 'true' THEN 1
    WHEN 'text' THEN json_extract(m.extra,'$._loom_inject')!=''
    WHEN 'integer' THEN json_extract(m.extra,'$._loom_inject')!=0
    WHEN 'real' THEN json_extract(m.extra,'$._loom_inject')!=0
    ELSE 0 END END`;

export const searchableMessageText = `CASE WHEN ${injected} THEN NULL ELSE ${activeText} END`;
