-- Migration: YYYYMMDDHHMMSS_descriptive_name.sql
-- Description: [What this migration does]
-- Author: [Your Name]
-- Date: YYYY-MM-DD
-- Dialect: PostgreSQL (this project's target). MySQL equivalents noted inline where they differ.

-- ============================================================================
-- UP MIGRATION
-- ============================================================================

BEGIN;

-- Step 1: Create table
CREATE TABLE IF NOT EXISTS table_name (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,  -- MySQL: id BIGINT AUTO_INCREMENT PRIMARY KEY
  column_name VARCHAR(255) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),        -- MySQL: TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()         -- MySQL: TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

-- Step 1b: PostgreSQL has no ON UPDATE clause -- maintain updated_at with a trigger.
-- MySQL: skip this block, the inline "ON UPDATE CURRENT_TIMESTAMP" above already handles it.
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_table_name_updated_at
  BEFORE UPDATE ON table_name
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Step 2: Add indexes
CREATE INDEX idx_table_column ON table_name(column_name);

-- Step 3: Add foreign keys
ALTER TABLE table_name
  ADD CONSTRAINT fk_table_reference
  FOREIGN KEY (reference_id) REFERENCES other_table(id)
  ON DELETE CASCADE;

-- Step 4: Data migration (if needed)
-- UPDATE table_name SET new_column = old_column;

COMMIT;

-- ============================================================================
-- DOWN MIGRATION
-- ============================================================================

-- BEGIN;
-- DROP TRIGGER IF EXISTS trg_table_name_updated_at ON table_name;
-- DROP FUNCTION IF EXISTS set_updated_at();
-- ALTER TABLE table_name DROP CONSTRAINT fk_table_reference;   -- MySQL: DROP FOREIGN KEY fk_table_reference
-- DROP INDEX idx_table_column;                                 -- MySQL: DROP INDEX idx_table_column ON table_name
-- DROP TABLE IF EXISTS table_name;
-- COMMIT;

-- ============================================================================
-- VALIDATION
-- ============================================================================

-- Check table exists
-- PostgreSQL:
-- SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'table_name';
-- MySQL:
-- SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'table_name';

-- Check indexes
-- PostgreSQL:
-- SELECT indexname FROM pg_indexes WHERE tablename = 'table_name';
-- MySQL:
-- SHOW INDEX FROM table_name;

-- ============================================================================
-- NOTES
-- ============================================================================
-- Estimated time: [X seconds on Y rows]
-- Requires downtime: [Yes/No]
-- Rollback tested: [Yes/No]
