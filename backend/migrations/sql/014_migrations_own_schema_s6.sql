-- 014_migrations_own_schema_s6.sql
-- DATABASE_PLAN.md, phase S6: migration files are the only thing that changes the schema.
--
-- Production got 001-008 from the startup code in database.py, which recorded them
-- only in _schema_migrations. Record them here, so the runner never replays them,
-- and drop the old marker table: schema_migrations (with checksums) is the record.
--
-- 002-004 create rate_limit_log, refresh_tokens, tags, pin_tags and notifications.
-- No code uses them and production never had them, so they stay uncreated.

INSERT INTO schema_migrations (version, filename, checksum) VALUES
    ('001', '001_backfill_timestamps.sql', '42c46171ced489cca733bff5c5aca314'),
    ('002', '002_rate_limit_log.sql', '85674732eaf9b3a49571fa8c48874ecf'),
    ('003', '003_refresh_tokens.sql', '364bf6c91c0b7cf7a73a3d0b703f1084'),
    ('004', '004_tags_notifications.sql', '63098af4c0b1443b6b6a6e038081bc62'),
    ('005', '005_user_onboarding_lifecycle.sql', 'c2dd4180fda9a6e33c753b8dcd67f904'),
    ('006', '006_pin_photos_thumbnail_url.sql', 'fc5dd1b59e5029d873036453066f2293'),
    ('007', '007_performance_indexes.sql', 'a8d1554db0cfa2579ab46ea93788c413'),
    ('008', '008_photo_performance_indexes.sql', '5751c10e22404bb60ddabf52cd08af48')
ON CONFLICT (version) DO NOTHING;

DROP TABLE IF EXISTS _schema_migrations;
