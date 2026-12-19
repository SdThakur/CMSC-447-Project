-- 000_baseline_schema.sql
-- The whole schema as of migration 015, generated with pg_dump from a copy of
-- production after 010-015. A new, empty database gets this file and the runner
-- records every migration up to the version below as applied. A database that
-- already has tables (production) never runs it: it is recorded there as 000.
-- SQLite (tests) builds its schema from this file too (database.py).
-- baseline-through: 015
--
-- Regenerate after each new migration (see DATABASE_PLAN.md, section S6).

CREATE TABLE audit_logs (
    id text NOT NULL,
    project_id text,
    pin_id text,
    user_id text,
    user_name text,
    user_role text,
    user_company text,
    action text NOT NULL,
    old_value text,
    new_value text,
    details text,
    created_at timestamp with time zone DEFAULT now()
);

CREATE TABLE comments (
    id text NOT NULL,
    pin_id text,
    author_id text,
    author_name text,
    body text,
    parent_id text,
    edited boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

CREATE TABLE companies (
    id text NOT NULL,
    name text NOT NULL,
    type text DEFAULT 'contractor'::text NOT NULL,
    parent_contractor_id text,
    phone text,
    email text,
    license_number text,
    trade text,
    address text,
    contact_person text,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT ck_companies_type CHECK ((type = ANY (ARRAY['owner'::text, 'contractor'::text, 'subcontractor'::text])))
);

CREATE TABLE documents (
    id text NOT NULL,
    project_id text,
    name text NOT NULL,
    file_name text,
    file_path text,
    file_url text,
    file_size_bytes integer,
    file_type text,
    category text DEFAULT 'General'::text,
    uploaded_by text,
    uploaded_by_id text,
    created_at timestamp with time zone DEFAULT now()
);

CREATE TABLE markups (
    sheet_id text NOT NULL,
    id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    data jsonb,
    author_id text,
    type text DEFAULT 'freehand'::text
);

CREATE TABLE pin_photos (
    id text NOT NULL,
    pin_id text,
    url text NOT NULL,
    type text DEFAULT 'issue'::text,
    caption text,
    uploaded_by text,
    uploaded_by_id text,
    thumbnail_url text,
    created_at timestamp with time zone DEFAULT now(),
    file_path text,
    uploaded_by_name text
);

CREATE TABLE pins (
    id text NOT NULL,
    sheet_id text,
    project_id text,
    item_number integer DEFAULT 1 NOT NULL,
    title text NOT NULL,
    description text,
    status text DEFAULT 'open'::text NOT NULL,
    priority text DEFAULT 'medium'::text NOT NULL,
    discipline text DEFAULT 'architectural'::text,
    room_location text,
    root_cause text,
    stamp_initials text,
    x_pct double precision,
    y_pct double precision,
    assigned_to_user_id text,
    assigned_to_name text,
    assigned_to_company text,
    assigned_contractor_name text,
    assigned_subcontractor_name text,
    assigned_contractor_id text,
    assigned_subcontractor_id text,
    created_by_user_id text,
    created_by_name text,
    due_date date,
    stamp_scale double precision DEFAULT 1.0,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    closed_at timestamp with time zone,
    resolved_at timestamp with time zone,
    grid_location text,
    CONSTRAINT ck_pins_priority CHECK ((priority = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text, 'critical'::text]))),
    CONSTRAINT ck_pins_status CHECK ((status = ANY (ARRAY['open'::text, 'assigned'::text, 'in_progress'::text, 'in_review'::text, 'submitted_for_contractor_review'::text, 'submitted_for_admin_review'::text, 'resolved'::text, 'closed'::text, 'rejected'::text]))),
    CONSTRAINT ck_pins_x_pct CHECK (((x_pct >= (0)::double precision) AND (x_pct <= (100)::double precision))),
    CONSTRAINT ck_pins_y_pct CHECK (((y_pct >= (0)::double precision) AND (y_pct <= (100)::double precision)))
);

CREATE TABLE project_members (
    project_id text NOT NULL,
    user_id text NOT NULL,
    role character varying(30) NOT NULL,
    permissions jsonb DEFAULT '["*"]'::jsonb NOT NULL,
    invited_by text,
    invitation_token character varying(255),
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    id text NOT NULL
);

CREATE TABLE projects (
    name character varying(255) NOT NULL,
    description text,
    address jsonb,
    status character varying(30) NOT NULL,
    settings jsonb DEFAULT '{}'::jsonb,
    id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    building_id text,
    building_name text,
    code text,
    contractor_company_id text,
    gc_user_id text,
    target_completion date,
    client_name text,
    CONSTRAINT ck_projects_ck_projects_status CHECK (((status)::text = ANY (ARRAY[('active'::character varying)::text, ('on_hold'::character varying)::text, ('completed'::character varying)::text, ('archived'::character varying)::text])))
);

CREATE TABLE role_permissions (
    role text NOT NULL,
    permissions_json jsonb NOT NULL,
    updated_by text,
    updated_at timestamp with time zone DEFAULT now()
);

CREATE TABLE sheet_versions (
    id text NOT NULL,
    sheet_id text,
    project_id text,
    version_number integer NOT NULL,
    version_tag text,
    version text,
    file_name text,
    file_path text,
    image_path text,
    image_url text,
    file_size_bytes integer,
    uploaded_by text,
    change_notes text,
    is_current boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now()
);

CREATE TABLE sheets (
    project_id text NOT NULL,
    uploaded_by text,
    id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    image_url text,
    file_name text,
    page_index integer DEFAULT 0,
    page_count integer DEFAULT 1,
    version text DEFAULT 'Rev 1'::text,
    change_notes text,
    building_id text,
    building_name text,
    floor_level text,
    scale_ratio text DEFAULT '1/4" = 1''-0"'::text,
    name text,
    sheet_number text,
    discipline text DEFAULT 'architectural'::text,
    file_path text,
    image_path text,
    width_pts integer DEFAULT 1200,
    height_pts integer DEFAULT 800
);

CREATE TABLE users (
    email character varying(320) NOT NULL,
    avatar_url text,
    phone character varying(30),
    company character varying(255),
    id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    supabase_uid text,
    presence text DEFAULT 'active'::text,
    presence_text text,
    name text,
    role text DEFAULT 'sub_contractor'::text,
    company_id text,
    password_hash text,
    status text DEFAULT 'active'::text,
    trade text,
    invited_by text,
    invitation_token text,
    invitation_expires_at timestamp with time zone,
    must_reset_password boolean DEFAULT false,
    approved_by text,
    approved_at timestamp with time zone,
    rejected_by text,
    rejected_at timestamp with time zone,
    rejection_reason text,
    CONSTRAINT ck_users_role CHECK ((role = ANY (ARRAY['admin'::text, 'general_contractor'::text, 'sub_contractor'::text, 'owner'::text, 'architect'::text, 'field_inspector'::text]))),
    CONSTRAINT ck_users_status CHECK ((status = ANY (ARRAY['active'::text, 'pending_approval'::text, 'pending_invitation'::text, 'suspended'::text, 'rejected'::text])))
);

ALTER TABLE ONLY audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comments
    ADD CONSTRAINT comments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY companies
    ADD CONSTRAINT companies_pkey PRIMARY KEY (id);

ALTER TABLE ONLY documents
    ADD CONSTRAINT documents_pkey PRIMARY KEY (id);

ALTER TABLE ONLY pin_photos
    ADD CONSTRAINT pin_photos_pkey PRIMARY KEY (id);

ALTER TABLE ONLY pins
    ADD CONSTRAINT pins_pkey PRIMARY KEY (id);

ALTER TABLE ONLY markups
    ADD CONSTRAINT pk_markups PRIMARY KEY (id);

ALTER TABLE ONLY project_members
    ADD CONSTRAINT pk_project_members PRIMARY KEY (id);

ALTER TABLE ONLY projects
    ADD CONSTRAINT pk_projects PRIMARY KEY (id);

ALTER TABLE ONLY sheets
    ADD CONSTRAINT pk_sheets PRIMARY KEY (id);

ALTER TABLE ONLY users
    ADD CONSTRAINT pk_users PRIMARY KEY (id);

ALTER TABLE ONLY role_permissions
    ADD CONSTRAINT role_permissions_pkey PRIMARY KEY (role);

ALTER TABLE ONLY sheet_versions
    ADD CONSTRAINT sheet_versions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY project_members
    ADD CONSTRAINT uq_project_members_project_user UNIQUE (project_id, user_id);

CREATE INDEX idx_audit_logs_created_at ON audit_logs USING btree (created_at DESC);

CREATE INDEX idx_audit_logs_pin_id ON audit_logs USING btree (pin_id);

CREATE INDEX idx_audit_logs_project_created ON audit_logs USING btree (project_id, created_at DESC);

CREATE INDEX idx_comments_author_id ON comments USING btree (author_id);

CREATE INDEX idx_comments_parent ON comments USING btree (parent_id);

CREATE INDEX idx_comments_pin_id ON comments USING btree (pin_id);

CREATE INDEX idx_companies_parent ON companies USING btree (parent_contractor_id);

CREATE INDEX idx_documents_project_id ON documents USING btree (project_id);

CREATE INDEX idx_documents_uploaded_by_id ON documents USING btree (uploaded_by_id) WHERE (uploaded_by_id IS NOT NULL);

CREATE INDEX idx_markups_author_id ON markups USING btree (author_id) WHERE (author_id IS NOT NULL);

CREATE INDEX idx_markups_sheet_id ON markups USING btree (sheet_id);

CREATE INDEX idx_pin_photos_created_at ON pin_photos USING btree (created_at DESC);

CREATE INDEX idx_pin_photos_pin_created ON pin_photos USING btree (pin_id, created_at DESC);

CREATE INDEX idx_pin_photos_pin_id ON pin_photos USING btree (pin_id);

CREATE INDEX idx_pin_photos_uploaded_by_id ON pin_photos USING btree (uploaded_by_id) WHERE (uploaded_by_id IS NOT NULL);

CREATE INDEX idx_pins_assigned_contractor ON pins USING btree (assigned_contractor_id);

CREATE INDEX idx_pins_assigned_subcontractor ON pins USING btree (assigned_subcontractor_id);

CREATE INDEX idx_pins_assigned_user ON pins USING btree (assigned_to_user_id);

CREATE INDEX idx_pins_created_by ON pins USING btree (created_by_user_id);

CREATE INDEX idx_pins_sheet_id ON pins USING btree (sheet_id);

CREATE INDEX idx_pins_status ON pins USING btree (status);

CREATE INDEX idx_project_members_invited_by ON project_members USING btree (invited_by) WHERE (invited_by IS NOT NULL);

CREATE INDEX idx_project_members_project ON project_members USING btree (project_id);

CREATE INDEX idx_project_members_user_id ON project_members USING btree (user_id);

CREATE INDEX idx_projects_contractor_company ON projects USING btree (contractor_company_id);

CREATE INDEX idx_projects_gc_user ON projects USING btree (gc_user_id);

CREATE INDEX idx_sheet_versions_sheet_id ON sheet_versions USING btree (sheet_id);

CREATE INDEX idx_sheets_project_number ON sheets USING btree (project_id, sheet_number);

CREATE INDEX idx_sheets_uploaded_by ON sheets USING btree (uploaded_by) WHERE (uploaded_by IS NOT NULL);

CREATE INDEX idx_users_approved_by ON users USING btree (approved_by) WHERE (approved_by IS NOT NULL);

CREATE INDEX idx_users_company ON users USING btree (company_id);

CREATE INDEX idx_users_email ON users USING btree (email);

CREATE INDEX idx_users_invitation_token ON users USING btree (invitation_token);

CREATE INDEX idx_users_invited_by ON users USING btree (invited_by) WHERE (invited_by IS NOT NULL);

CREATE INDEX idx_users_rejected_by ON users USING btree (rejected_by) WHERE (rejected_by IS NOT NULL);

CREATE INDEX idx_users_status ON users USING btree (status);

CREATE INDEX idx_users_supabase_uid ON users USING btree (supabase_uid);

CREATE UNIQUE INDEX uq_pins_project_item ON pins USING btree (project_id, item_number);

ALTER TABLE ONLY comments
    ADD CONSTRAINT comments_pin_id_fkey FOREIGN KEY (pin_id) REFERENCES pins(id) ON DELETE CASCADE;

ALTER TABLE ONLY companies
    ADD CONSTRAINT companies_parent_contractor_id_fkey FOREIGN KEY (parent_contractor_id) REFERENCES companies(id) ON DELETE SET NULL;

ALTER TABLE ONLY audit_logs
    ADD CONSTRAINT fk_audit_logs_project_id FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL;

ALTER TABLE ONLY comments
    ADD CONSTRAINT fk_comments_author_id FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY comments
    ADD CONSTRAINT fk_comments_parent_id FOREIGN KEY (parent_id) REFERENCES comments(id) ON DELETE CASCADE;

ALTER TABLE ONLY documents
    ADD CONSTRAINT fk_documents_project_id FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT;

ALTER TABLE ONLY documents
    ADD CONSTRAINT fk_documents_uploaded_by_id FOREIGN KEY (uploaded_by_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY markups
    ADD CONSTRAINT fk_markups_author_id FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY markups
    ADD CONSTRAINT fk_markups_sheet_id FOREIGN KEY (sheet_id) REFERENCES sheets(id) ON DELETE CASCADE;

ALTER TABLE ONLY pin_photos
    ADD CONSTRAINT fk_pin_photos_uploaded_by_id FOREIGN KEY (uploaded_by_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY pins
    ADD CONSTRAINT fk_pins_assigned_contractor_id FOREIGN KEY (assigned_contractor_id) REFERENCES companies(id) ON DELETE SET NULL;

ALTER TABLE ONLY pins
    ADD CONSTRAINT fk_pins_assigned_subcontractor_id FOREIGN KEY (assigned_subcontractor_id) REFERENCES companies(id) ON DELETE SET NULL;

ALTER TABLE ONLY pins
    ADD CONSTRAINT fk_pins_assigned_to_user_id FOREIGN KEY (assigned_to_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY pins
    ADD CONSTRAINT fk_pins_created_by_user_id FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY pins
    ADD CONSTRAINT fk_pins_project_id FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT;

ALTER TABLE ONLY pins
    ADD CONSTRAINT fk_pins_sheet_id FOREIGN KEY (sheet_id) REFERENCES sheets(id) ON DELETE RESTRICT;

ALTER TABLE ONLY project_members
    ADD CONSTRAINT fk_project_members_invited_by FOREIGN KEY (invited_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY project_members
    ADD CONSTRAINT fk_project_members_project_id FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE;

ALTER TABLE ONLY project_members
    ADD CONSTRAINT fk_project_members_user_id_users FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY projects
    ADD CONSTRAINT fk_projects_contractor_company_id FOREIGN KEY (contractor_company_id) REFERENCES companies(id) ON DELETE SET NULL;

ALTER TABLE ONLY projects
    ADD CONSTRAINT fk_projects_gc_user_id FOREIGN KEY (gc_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY sheet_versions
    ADD CONSTRAINT fk_sheet_versions_sheet_id FOREIGN KEY (sheet_id) REFERENCES sheets(id) ON DELETE CASCADE;

ALTER TABLE ONLY sheets
    ADD CONSTRAINT fk_sheets_project_id FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT;

ALTER TABLE ONLY sheets
    ADD CONSTRAINT fk_sheets_uploaded_by FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY users
    ADD CONSTRAINT fk_users_approved_by FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY users
    ADD CONSTRAINT fk_users_company_id FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE SET NULL;

ALTER TABLE ONLY users
    ADD CONSTRAINT fk_users_invited_by FOREIGN KEY (invited_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY users
    ADD CONSTRAINT fk_users_rejected_by FOREIGN KEY (rejected_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY pin_photos
    ADD CONSTRAINT pin_photos_pin_id_fkey FOREIGN KEY (pin_id) REFERENCES pins(id) ON DELETE CASCADE;

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;

ALTER TABLE comments ENABLE ROW LEVEL SECURITY;

ALTER TABLE companies ENABLE ROW LEVEL SECURITY;

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;

ALTER TABLE markups ENABLE ROW LEVEL SECURITY;

ALTER TABLE pin_photos ENABLE ROW LEVEL SECURITY;

ALTER TABLE pins ENABLE ROW LEVEL SECURITY;

ALTER TABLE project_members ENABLE ROW LEVEL SECURITY;

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;

ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;

ALTER TABLE sheet_versions ENABLE ROW LEVEL SECURITY;

ALTER TABLE sheets ENABLE ROW LEVEL SECURITY;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
