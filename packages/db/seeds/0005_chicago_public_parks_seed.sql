BEGIN;

INSERT INTO app.public_court_cities (slug, name, state, timezone, rollout_status) VALUES
  ('chicago', 'Chicago', 'IL', 'America/Chicago', 'active'),
  ('new-york-city', 'New York', 'NY', 'America/New_York', 'coming_soon'),
  ('san-francisco', 'San Francisco', 'CA', 'America/Los_Angeles', 'coming_soon')
ON CONFLICT (slug) DO NOTHING;

-- City facility dataset eix4-gf83: California outdoor courts 1130–1133; Athletic Field courts 898–899.
INSERT INTO app.public_parks (id, slug, name, neighborhood, address, latitude, longitude, court_count,
  venue_type, access, source_url, verified_at) VALUES
  ('46510000-0000-4000-8000-000000000001', 'mcfetridge-indoor', 'McFetridge Sports Center',
    'Irving Park', '3843 N. California Ave.', 41.9517076, -87.6970874, 6, 'indoor', 'reservation_required',
    'https://www.chicagoparkdistrict.com/parks-facilities/mcfetridge-tennis-court-indoor', '2026-12-29 00:00:00+00'),
  ('46510000-0000-4000-8000-000000000002', 'california-park-outdoor', 'California Park',
    'Irving Park', '3843 N. California Ave.', 41.950048502356, -87.697624303401, 4, 'outdoor', NULL,
    'https://www.chicagoparkdistrict.com/parks-facilities/california-tennis-court-outdoor', '2026-12-29 00:00:00+00'),
  ('46510000-0000-4000-8000-000000000003', 'athletic-field-park', 'Athletic Field Park',
    'Irving Park', '3546 W. Addison St.', 41.947241024167, -87.716734791175, 2, 'outdoor', NULL,
    'https://www.chicagoparkdistrict.com/parks-facilities/athletic-field-tennis-courts', '2026-12-29 00:00:00+00')
ON CONFLICT (slug) DO NOTHING;

COMMIT;
