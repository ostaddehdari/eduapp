SET LOCAL search_path = pg_catalog;
SET LOCAL ROLE eduapp_sites_content_owner;

ALTER TABLE sites_content.domains
  ADD COLUMN challenge text,
  ADD COLUMN reserved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  ADD COLUMN verified_at timestamptz,
  ADD COLUMN tls_checked_at timestamptz,
  ADD CONSTRAINT domain_proof_state CHECK (proof_status IN ('reserved','verified','revoked')),
  ADD CONSTRAINT domain_challenge CHECK (challenge ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT domain_host_shape CHECK (char_length(host_normalized) BETWEEN 4 AND 253
    AND host_normalized ~ '^[a-z0-9][a-z0-9.-]*[a-z0-9]$'),
  ADD CONSTRAINT verified_domain_checks CHECK (proof_status <> 'verified'
    OR (verified_at IS NOT NULL AND tls_checked_at IS NOT NULL));
CREATE UNIQUE INDEX domain_host_reserved_globally ON sites_content.domains(host_normalized);
REVOKE UPDATE, DELETE ON sites_content.domains FROM eduapp_sites_api;
GRANT INSERT (tenant_id,site_id,host_normalized,proof_status,challenge)
  ON sites_content.domains TO eduapp_sites_api;
GRANT UPDATE (proof_status,verified_at,tls_checked_at) ON sites_content.domains TO eduapp_sites_api;
RESET ROLE;
