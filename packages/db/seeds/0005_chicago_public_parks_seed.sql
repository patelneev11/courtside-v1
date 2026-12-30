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

-- Outdoor coordinates are court-group centroids from Chicago facility dataset eix4-gf83.
-- Grant Park South counts tennis courts only. Waveland has 10 lighted courts out of 20.
INSERT INTO app.public_parks (slug, name, neighborhood, address, latitude, longitude, court_count,
  surface, venue_type, has_lights, source_url, verified_at) VALUES
  ('maggie-daley-tennis-courts', 'Maggie Daley Park Tennis Courts', 'Loop', '337 E. Randolph St.',
    41.883941, -87.615953, 10, 'hard', 'outdoor', true,
    'https://www.maggiedaleypark.com/things-to-do-see/tennis-courts/', '2026-12-29 00:00:00+00'),
  ('lincoln-park-waveland-tennis-court', 'Lincoln Park Waveland Tennis Courts', 'Lake View',
    '3700 N. Recreation Drive', 41.951416, -87.643147, 20, 'hard', 'outdoor', true,
    'https://www.chicagoparkdistrict.com/parks-facilities/lincoln-park-waveland-tennis-court', '2026-12-29 00:00:00+00'),
  ('oz-tennis-court', 'Oz Park Tennis Courts', 'Lincoln Park', '2021 N. Burling St.',
    41.920371, -87.644458, 4, 'hard', 'outdoor', false,
    'https://www.chicagoparkdistrict.com/parks-facilities/oz-tennis-court', '2026-12-29 00:00:00+00'),
  ('grant-park-south-tennis-courts', 'Grant Park South Tennis Courts', 'Loop', '900 S. Columbus Drive',
    41.870995, -87.621440, 6, 'hard', 'outdoor', true,
    'https://www.chicagoparkdistrict.com/facilities/tennis-courts', '2026-12-29 00:00:00+00'),
  ('diversey-tennis-center', 'Lincoln Park Diversey Tennis Center', 'Lincoln Park', '140 W. Diversey Pkwy.',
    41.934044, -87.632978, 10, 'clay', 'outdoor', false,
    'https://www.diverseytenniscenter.com/about-us', '2026-12-29 00:00:00+00')
ON CONFLICT (slug) DO NOTHING;

UPDATE app.public_parks SET surface = 'hard', has_lights = true
WHERE slug = 'mcfetridge-indoor' AND surface IS NULL AND has_lights IS NULL;

INSERT INTO app.public_park_courts (park_id, court_number, surface, venue_type, has_lights)
SELECT p.id, n::text, p.surface, p.venue_type, n <= directory.lit_courts
FROM (VALUES ('maggie-daley-tennis-courts', 10, 10), ('lincoln-park-waveland-tennis-court', 20, 10),
  ('oz-tennis-court', 4, 0), ('grant-park-south-tennis-courts', 6, 6), ('mcfetridge-indoor', 6, 6),
  ('diversey-tennis-center', 10, 0)) AS directory (slug, court_count, lit_courts)
JOIN app.public_parks p USING (slug)
CROSS JOIN LATERAL generate_series(1, directory.court_count) AS courts(n)
WHERE p.surface IS NOT NULL AND p.venue_type IN ('outdoor', 'indoor')
ON CONFLICT (park_id, court_number) DO NOTHING;

COMMIT;
