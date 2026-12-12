-- =====================================================================
-- BidQuantum — username uniqueness (migration 0002)
-- =====================================================================
-- Enforces case-insensitive, whitespace-normalized username uniqueness
-- at the database level. Application code also checks before insert for
-- friendly 409 responses; this index is the authoritative guard against
-- concurrent registrations/updates.
--
-- Partial index: NULL and empty/whitespace usernames are excluded so
-- legacy/oauth-only rows (if any) are unaffected.
-- Preflight verified on development branch: 0 duplicates, 0 null/empty.
-- =====================================================================

create unique index if not exists profiles_username_lower_key
  on public.profiles (lower(btrim(username)))
  where username is not null and btrim(username) <> '';
