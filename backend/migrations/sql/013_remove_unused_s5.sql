-- 013_remove_unused_s5.sql
-- DATABASE_PLAN.md, phase S5: drop columns and tables that no code reads or writes.
--
-- Each column was checked with a word search of backend/app, api and frontend/src,
-- and the words too common for that search (created_by, version_number, the markup
-- fields) were checked in the files that query each table. The /api/tasks and
-- /api/subcontractors routes, the only users of the pin task columns and the
-- subcontractors table, are removed in the same change. Run after that deploy.
--
-- Production had no data in any of these columns except users.hashed_password and
-- users.full_name, which duplicate password_hash and name for all users.

-- Leftovers from another app's project model.
ALTER TABLE projects DROP COLUMN IF EXISTS org_id, DROP COLUMN IF EXISTS project_number, DROP COLUMN IF EXISTS project_type, DROP COLUMN IF EXISTS acc_project_id, DROP COLUMN IF EXISTS acc_hub_id, DROP COLUMN IF EXISTS bim360_project_id, DROP COLUMN IF EXISTS latitude, DROP COLUMN IF EXISTS longitude, DROP COLUMN IF EXISTS start_date, DROP COLUMN IF EXISTS projected_end_date, DROP COLUMN IF EXISTS actual_end_date, DROP COLUMN IF EXISTS sync_sequence, DROP COLUMN IF EXISTS offline_cache_ttl, DROP COLUMN IF EXISTS created_by, DROP COLUMN IF EXISTS updated_by, DROP COLUMN IF EXISTS deleted_at;

ALTER TABLE users DROP COLUMN IF EXISTS org_id, DROP COLUMN IF EXISTS email_verified, DROP COLUMN IF EXISTS full_name, DROP COLUMN IF EXISTS job_title, DROP COLUMN IF EXISTS hashed_password, DROP COLUMN IF EXISTS auth_provider, DROP COLUMN IF EXISTS autodesk_uid, DROP COLUMN IF EXISTS mfa_enabled, DROP COLUMN IF EXISTS mfa_secret, DROP COLUMN IF EXISTS last_login_at, DROP COLUMN IF EXISTS last_active_ip, DROP COLUMN IF EXISTS is_org_admin, DROP COLUMN IF EXISTS is_active, DROP COLUMN IF EXISTS expires_at, DROP COLUMN IF EXISTS deleted_at;

ALTER TABLE sheets DROP COLUMN IF EXISTS version_set_id, DROP COLUMN IF EXISTS org_id, DROP COLUMN IF EXISTS version_label, DROP COLUMN IF EXISTS version_number, DROP COLUMN IF EXISTS is_current_version, DROP COLUMN IF EXISTS supersedes_id, DROP COLUMN IF EXISTS original_file_id, DROP COLUMN IF EXISTS pdf_asset_id, DROP COLUMN IF EXISTS png_thumb_id, DROP COLUMN IF EXISTS vector_tile_base_url, DROP COLUMN IF EXISTS page_width_in, DROP COLUMN IF EXISTS page_height_in, DROP COLUMN IF EXISTS page_dpi, DROP COLUMN IF EXISTS sheet_number_ocr, DROP COLUMN IF EXISTS sheet_title_ocr, DROP COLUMN IF EXISTS revision_ocr, DROP COLUMN IF EXISTS revision_date_ocr, DROP COLUMN IF EXISTS scale_ocr, DROP COLUMN IF EXISTS ocr_job_id, DROP COLUMN IF EXISTS ocr_completed_at, DROP COLUMN IF EXISTS hotspot_regions, DROP COLUMN IF EXISTS publish_status, DROP COLUMN IF EXISTS publish_error, DROP COLUMN IF EXISTS published_at, DROP COLUMN IF EXISTS client_uuid, DROP COLUMN IF EXISTS sync_sequence, DROP COLUMN IF EXISTS deleted_at;

-- Markups keep only what the markups routes read and write.
ALTER TABLE markups DROP COLUMN IF EXISTS layer_id, DROP COLUMN IF EXISTS project_id, DROP COLUMN IF EXISTS org_id, DROP COLUMN IF EXISTS tool_type, DROP COLUMN IF EXISTS geometry, DROP COLUMN IF EXISTS stroke_color, DROP COLUMN IF EXISTS fill_color, DROP COLUMN IF EXISTS stroke_width, DROP COLUMN IF EXISTS opacity, DROP COLUMN IF EXISTS font_size, DROP COLUMN IF EXISTS content, DROP COLUMN IF EXISTS stamp_type, DROP COLUMN IF EXISTS z_index, DROP COLUMN IF EXISTS is_resolved, DROP COLUMN IF EXISTS resolved_by, DROP COLUMN IF EXISTS resolved_at, DROP COLUMN IF EXISTS client_uuid, DROP COLUMN IF EXISTS sync_sequence, DROP COLUMN IF EXISTS created_by, DROP COLUMN IF EXISTS updated_by, DROP COLUMN IF EXISTS deleted_at;

-- Pin columns only the removed /api/tasks routes used, and unused counters.
ALTER TABLE pins DROP COLUMN IF EXISTS task_id, DROP COLUMN IF EXISTS subcontractor_stamp, DROP COLUMN IF EXISTS assignees, DROP COLUMN IF EXISTS watchers, DROP COLUMN IF EXISTS location, DROP COLUMN IF EXISTS root_cause_detail, DROP COLUMN IF EXISTS description_detail, DROP COLUMN IF EXISTS start_date, DROP COLUMN IF EXISTS end_date, DROP COLUMN IF EXISTS photo_count, DROP COLUMN IF EXISTS comment_count, DROP COLUMN IF EXISTS is_critical;

-- Duplicates of body, author_id and author_name.
ALTER TABLE comments DROP COLUMN IF EXISTS text, DROP COLUMN IF EXISTS user_id, DROP COLUMN IF EXISTS user_name, DROP COLUMN IF EXISTS user_role, DROP COLUMN IF EXISTS user_company, DROP COLUMN IF EXISTS char_count;

ALTER TABLE pin_photos DROP COLUMN IF EXISTS thumbnail_path;
ALTER TABLE project_members DROP COLUMN IF EXISTS accepted_at;
ALTER TABLE sheet_versions DROP COLUMN IF EXISTS change_summary;

-- Empty, and replaced by companies.
DROP TABLE IF EXISTS subcontractors;
