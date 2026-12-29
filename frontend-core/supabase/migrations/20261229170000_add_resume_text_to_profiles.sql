-- Migration: 20261229170000_add_resume_text_to_profiles.sql
-- Description: Adds resume_text column to profiles table for pasted resume text fallback and reloads schema cache.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS resume_text TEXT;

NOTIFY pgrst, 'reload schema';
