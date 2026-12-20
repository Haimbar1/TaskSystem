-- "👁 מנהל פגישות" (Haim, 2026-12-20): who sees every meeting of the business. Set by the super admin in the
-- portal and copied here (by e-mail) on each members sync. Same as src/services/meetings.js (keep in sync).
CREATE TABLE IF NOT EXISTS meeting_managers (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  PRIMARY KEY (tenant_id, email)
);
