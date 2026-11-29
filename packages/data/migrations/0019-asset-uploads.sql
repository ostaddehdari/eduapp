SET LOCAL search_path = pg_catalog;
SET LOCAL ROLE eduapp_assets_owner;

ALTER TABLE assets.upload_sessions
  ADD COLUMN object_key text NOT NULL DEFAULT '',
  ADD COLUMN sha256 text NOT NULL DEFAULT '',
  ADD COLUMN mime_type text NOT NULL DEFAULT '',
  ADD COLUMN size_bytes bigint NOT NULL DEFAULT 0,
  ADD COLUMN asset_id uuid,
  ADD COLUMN created_by uuid,
  ADD CONSTRAINT upload_status CHECK (status IN ('pending','complete')),
  ADD CONSTRAINT upload_size CHECK (size_bytes BETWEEN 1 AND 10485760),
  ADD CONSTRAINT upload_hash CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT upload_key CHECK (object_key ~ '^tenants/[a-f0-9-]{36}/[a-f0-9]{48}$'),
  ADD CONSTRAINT upload_asset_fk FOREIGN KEY (tenant_id,asset_id)
    REFERENCES assets.media_assets(tenant_id,id);
-- There were no operational upload writers before this migration. Empty historical
-- placeholder rows fail the new constraints intentionally and need review.
ALTER TABLE assets.media_assets
  ADD COLUMN mime_type text,
  ADD COLUMN storage_provider text,
  ADD CONSTRAINT asset_privacy CHECK (privacy = 'private'),
  ADD CONSTRAINT asset_scan CHECK (scan_status = 'clean'),
  ADD CONSTRAINT asset_hash CHECK (sha256 ~ '^[a-f0-9]{64}$');
CREATE UNIQUE INDEX asset_object_key_global ON assets.media_assets(object_key);
CREATE INDEX pending_upload_quota ON assets.upload_sessions(tenant_id,expires_at)
  WHERE status = 'pending';
REVOKE UPDATE, DELETE ON assets.media_assets, assets.upload_sessions
  FROM eduapp_assets_api, eduapp_assets_worker;
GRANT INSERT (tenant_id,id,object_key,sha256,privacy,scan_status,size_bytes,mime_type,storage_provider)
  ON assets.media_assets TO eduapp_assets_api;
GRANT INSERT (tenant_id,id,expires_at,status,object_key,sha256,mime_type,size_bytes,created_by)
  ON assets.upload_sessions TO eduapp_assets_api;
GRANT UPDATE (status,asset_id) ON assets.upload_sessions TO eduapp_assets_api;
RESET ROLE;
