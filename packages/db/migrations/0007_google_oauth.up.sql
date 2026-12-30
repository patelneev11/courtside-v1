BEGIN;

ALTER TABLE app.users
  ADD COLUMN terms_version text,
  ADD COLUMN accepted_terms_at timestamptz,
  ADD CONSTRAINT users_terms_acceptance_check CHECK (
    (terms_version IS NULL) = (accepted_terms_at IS NULL)
    AND char_length(terms_version) BETWEEN 1 AND 64
  );

ALTER TABLE app.accounts
  ADD CONSTRAINT accounts_id_user_id_key UNIQUE (id, user_id);

ALTER TABLE app.sessions
  ADD COLUMN oauth_account_id uuid,
  ADD CONSTRAINT sessions_oauth_account_fk FOREIGN KEY (oauth_account_id, user_id)
    REFERENCES app.accounts (id, user_id) ON DELETE CASCADE;

CREATE INDEX sessions_oauth_account_idx ON app.sessions (oauth_account_id, user_id)
  WHERE oauth_account_id IS NOT NULL;

COMMIT;
