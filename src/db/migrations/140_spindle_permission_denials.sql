CREATE TABLE extension_permission_denials (
  extension_id TEXT NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  scope TEXT NOT NULL,
  PRIMARY KEY (extension_id, permission, scope)
);
