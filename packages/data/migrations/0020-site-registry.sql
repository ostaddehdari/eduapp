SET LOCAL search_path = pg_catalog;
SET LOCAL ROLE eduapp_tenancy_organization_owner;
GRANT USAGE ON SCHEMA tenancy_organization TO eduapp_sites_content_owner;
GRANT REFERENCES (tenant_id,id) ON tenancy_organization.org_units TO eduapp_sites_content_owner;
RESET ROLE;
SET LOCAL ROLE eduapp_sites_content_owner;

ALTER TABLE sites_content.sites
  ADD COLUMN brand_owner_id uuid,
  ADD COLUMN brand_label text,
  ADD COLUMN owner_version integer NOT NULL DEFAULT 1 CHECK (owner_version > 0),
  ADD CONSTRAINT site_brand_label CHECK (brand_label IS NULL OR char_length(brand_label) BETWEEN 1 AND 120),
  ADD CONSTRAINT site_org_ref FOREIGN KEY (tenant_id,org_unit_id)
    REFERENCES tenancy_organization.org_units(tenant_id,id);

CREATE TABLE sites_content.owner_transfer_requests (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL,
  from_owner_id uuid NOT NULL,
  to_owner_id uuid NOT NULL,
  expected_version integer NOT NULL CHECK (expected_version > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  requested_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decided_at timestamptz,
  decided_by uuid,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,site_id) REFERENCES sites_content.sites(tenant_id,id),
  CHECK (from_owner_id <> to_owner_id),
  CHECK ((status = 'pending' AND decided_at IS NULL AND decided_by IS NULL)
    OR (status <> 'pending' AND decided_at IS NOT NULL AND decided_by IS NOT NULL))
);
CREATE UNIQUE INDEX one_pending_site_transfer ON sites_content.owner_transfer_requests(tenant_id,site_id)
  WHERE status = 'pending';
ALTER TABLE sites_content.owner_transfer_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE sites_content.owner_transfer_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_guard ON sites_content.owner_transfer_requests AS RESTRICTIVE
  USING (tenant_id = NULLIF(pg_catalog.current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(pg_catalog.current_setting('app.tenant_id',true),'')::uuid);
CREATE POLICY granted_operation ON sites_content.owner_transfer_requests USING (true) WITH CHECK (true);
GRANT SELECT ON sites_content.owner_transfer_requests TO eduapp_sites_api;
GRANT INSERT (tenant_id,site_id,from_owner_id,to_owner_id,expected_version)
  ON sites_content.owner_transfer_requests TO eduapp_sites_api;
GRANT UPDATE (status,decided_at,decided_by) ON sites_content.owner_transfer_requests TO eduapp_sites_api;
REVOKE DELETE ON sites_content.sites FROM eduapp_sites_api;
GRANT UPDATE (brand_owner_id,brand_label,owner_version) ON sites_content.sites TO eduapp_sites_api;
RESET ROLE;
