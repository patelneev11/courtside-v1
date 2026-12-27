BEGIN;
CREATE ROLE mvp_auth LOGIN PASSWORD 'local-auth' IN ROLE courtside_auth;
CREATE ROLE mvp_app LOGIN PASSWORD 'local-app' IN ROLE courtside_app;
CREATE ROLE mvp_service LOGIN PASSWORD 'local-service' IN ROLE courtside_service;
COMMIT;
