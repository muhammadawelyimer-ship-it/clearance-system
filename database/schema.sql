-- ============================================================
--  Online Clearance System  -  MySQL schema (v1)
--  Run:  mysql -u root -p < schema.sql
-- ============================================================

CREATE DATABASE IF NOT EXISTS clearance_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
USE clearance_db;

-- ------------------------------------------------------------
-- 1. Lookup tables (editable by admin, no code change needed)
-- ------------------------------------------------------------

CREATE TABLE departments (
  id    INT AUTO_INCREMENT PRIMARY KEY,
  name  VARCHAR(120) NOT NULL UNIQUE
) ENGINE=InnoDB;

-- One row per office. stage_no controls the order:
-- offices with the same stage_no work at the same time;
-- stage N opens only when every office in stage N-1 has approved.
CREATE TABLE offices (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  code       VARCHAR(30)  NOT NULL UNIQUE,
  name       VARCHAR(100) NOT NULL,
  stage_no   INT NOT NULL,
  is_active  TINYINT(1) NOT NULL DEFAULT 1
) ENGINE=InnoDB;

CREATE TABLE clearance_purposes (
  id        INT AUTO_INCREMENT PRIMARY KEY,
  name      VARCHAR(80) NOT NULL UNIQUE,
  is_active TINYINT(1) NOT NULL DEFAULT 1
) ENGINE=InnoDB;

CREATE TABLE program_levels (
  id        INT AUTO_INCREMENT PRIMARY KEY,
  name      VARCHAR(80) NOT NULL UNIQUE,
  is_active TINYINT(1) NOT NULL DEFAULT 1
) ENGINE=InnoDB;

CREATE TABLE refusal_reasons (
  id        INT AUTO_INCREMENT PRIMARY KEY,
  name      VARCHAR(80) NOT NULL UNIQUE,
  is_active TINYINT(1) NOT NULL DEFAULT 1
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 2. Users and students
-- ------------------------------------------------------------

-- Everyone who logs in. For students, username = student ID number.
CREATE TABLE users (
  id                    INT AUTO_INCREMENT PRIMARY KEY,
  username              VARCHAR(50)  NOT NULL UNIQUE,
  password_hash         VARCHAR(255) NOT NULL,
  full_name             VARCHAR(150) NOT NULL,
  role                  ENUM('student','office','registrar','admin') NOT NULL,
  office_id             INT NULL,            -- set for office staff and registrar
  must_change_password  TINYINT(1) NOT NULL DEFAULT 1,
  is_active             TINYINT(1) NOT NULL DEFAULT 1,
  created_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_login_at         TIMESTAMP NULL,
  CONSTRAINT fk_users_office FOREIGN KEY (office_id) REFERENCES offices(id)
) ENGINE=InnoDB;

-- Regular students, uploaded by the Registrar.
CREATE TABLE students (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  user_id        INT NOT NULL UNIQUE,
  id_number      VARCHAR(50) NOT NULL UNIQUE,
  full_name      VARCHAR(150) NOT NULL,
  department_id  INT NOT NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_students_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_students_dept FOREIGN KEY (department_id) REFERENCES departments(id)
) ENGINE=InnoDB;

-- Log of every student-list upload by the Registrar.
CREATE TABLE import_batches (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  uploaded_by   INT NOT NULL,
  file_name     VARCHAR(255),
  rows_total    INT NOT NULL DEFAULT 0,
  rows_added    INT NOT NULL DEFAULT 0,
  rows_skipped  INT NOT NULL DEFAULT 0,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_import_user FOREIGN KEY (uploaded_by) REFERENCES users(id)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 3. Clearance requests and steps
-- ------------------------------------------------------------

CREATE TABLE clearance_requests (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  student_id       INT NOT NULL,
  purpose_id       INT NOT NULL,
  level_id         INT NOT NULL,
  status           ENUM('in_progress','completed','cancelled') NOT NULL DEFAULT 'in_progress',
  certificate_no   VARCHAR(30) NULL UNIQUE,   -- created when completed
  submitted_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at     TIMESTAMP NULL,
  CONSTRAINT fk_req_student FOREIGN KEY (student_id) REFERENCES students(id),
  CONSTRAINT fk_req_purpose FOREIGN KEY (purpose_id) REFERENCES clearance_purposes(id),
  CONSTRAINT fk_req_level   FOREIGN KEY (level_id)   REFERENCES program_levels(id),
  INDEX idx_req_student (student_id),
  INDEX idx_req_status (status)
) ENGINE=InnoDB;

-- One row per office per request.
-- locked   = earlier stage not finished yet
-- pending  = office can decide now
-- approved = office approved
-- refused  = office refused; student must solve it with this office
CREATE TABLE request_steps (
  id                 INT AUTO_INCREMENT PRIMARY KEY,
  request_id         INT NOT NULL,
  office_id          INT NOT NULL,
  stage_no           INT NOT NULL,
  status             ENUM('locked','pending','approved','refused') NOT NULL DEFAULT 'locked',
  refusal_reason_id  INT NULL,
  note               TEXT NULL,               -- explanation, required for "Others"
  decided_by         INT NULL,
  decided_at         TIMESTAMP NULL,
  CONSTRAINT fk_step_req    FOREIGN KEY (request_id) REFERENCES clearance_requests(id) ON DELETE CASCADE,
  CONSTRAINT fk_step_office FOREIGN KEY (office_id)  REFERENCES offices(id),
  CONSTRAINT fk_step_reason FOREIGN KEY (refusal_reason_id) REFERENCES refusal_reasons(id),
  CONSTRAINT fk_step_user   FOREIGN KEY (decided_by) REFERENCES users(id),
  UNIQUE KEY uq_request_office (request_id, office_id),
  INDEX idx_step_office_status (office_id, status)
) ENGINE=InnoDB;

-- Insert-only history of every decision and status change.
CREATE TABLE step_history (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  step_id      INT NOT NULL,
  from_status  VARCHAR(20) NOT NULL,
  to_status    VARCHAR(20) NOT NULL,
  reason_id    INT NULL,
  note         TEXT NULL,
  acted_by     INT NULL,                      -- NULL when the system opens a step
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_hist_step FOREIGN KEY (step_id) REFERENCES request_steps(id) ON DELETE CASCADE,
  CONSTRAINT fk_hist_user FOREIGN KEY (acted_by) REFERENCES users(id),
  INDEX idx_hist_step (step_id)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 4. Starting data
-- ------------------------------------------------------------

INSERT INTO offices (code, name, stage_no) VALUES
  ('library',       'Library',        1),
  ('bookstore',     'Bookstore',      1),
  ('cafeteria',     'Cafeteria',      1),
  ('department',    'Department',     2),
  ('security',      'Security',       2),
  ('student_union', 'Student Union',  3),
  ('cost_sharing',  'Cost Sharing',   3),
  ('dormitory',     'Dormitory',      4),
  ('registrar',     'Registrar',      5),
  ('student_dean',  'Student Dean',   6);

INSERT INTO clearance_purposes (name) VALUES
  ('Withdrawal'), ('Graduated'), ('Returning'), ('Promoted');

INSERT INTO program_levels (name) VALUES
  ('Undergraduate'), ('Graduated'), ('Post graduated');

INSERT INTO refusal_reasons (name) VALUES
  ('Discipline'), ('Academic issue'), ('Financial hold'), ('ID'), ('Others');
