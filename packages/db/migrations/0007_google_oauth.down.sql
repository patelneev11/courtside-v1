BEGIN;

DROP INDEX app.sessions_oauth_account_idx;
ALTER TABLE app.sessions DROP COLUMN oauth_account_id;
ALTER TABLE app.accounts DROP CONSTRAINT accounts_id_user_id_key;
ALTER TABLE app.users DROP COLUMN accepted_terms_at, DROP COLUMN terms_version;

COMMIT;
