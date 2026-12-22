-- ==============================================================================
-- IGRIS — Saved GPS Locations, Route Planner & Extended Command Constraints
-- File: supabase/migrations/002_locations_routes_obstacle.sql
-- Safe incremental migration (preserves all existing tables and user data).
-- ==============================================================================

-- 1. Saved GPS Locations
CREATE TABLE IF NOT EXISTS public.saved_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id text NOT NULL REFERENCES public.devices(device_id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  env_snapshot jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_saved_locations_device_created
  ON public.saved_locations (device_id, created_at DESC);

-- 2. Saved GPS Routes
CREATE TABLE IF NOT EXISTS public.saved_routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id text NOT NULL REFERENCES public.devices(device_id) ON DELETE CASCADE,
  name text NOT NULL,
  waypoints jsonb NOT NULL DEFAULT '[]'::jsonb,
  return_home boolean NOT NULL DEFAULT false,
  route_status text NOT NULL DEFAULT 'route_saved',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_saved_routes_device_created
  ON public.saved_routes (device_id, updated_at DESC);

-- 3. Extend robot_commands command_type CHECK constraint for start / pause / resume
ALTER TABLE public.robot_commands
  DROP CONSTRAINT IF EXISTS robot_commands_command_type_check;

ALTER TABLE public.robot_commands
  ADD CONSTRAINT robot_commands_command_type_check
  CHECK (command_type IN ('move', 'stop', 'goto', 'route', 'cancel', 'start', 'pause', 'resume'));

-- 4. Row Level Security & Privileges
ALTER TABLE public.saved_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_routes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.saved_locations FROM anon;
REVOKE ALL ON TABLE public.saved_routes FROM anon;

GRANT ALL ON TABLE public.saved_locations TO service_role;
GRANT ALL ON TABLE public.saved_routes TO service_role;

DROP POLICY IF EXISTS saved_locations_select_approved ON public.saved_locations;
CREATE POLICY saved_locations_select_approved ON public.saved_locations
  FOR SELECT TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS saved_locations_write_operator ON public.saved_locations;
CREATE POLICY saved_locations_write_operator ON public.saved_locations
  FOR ALL TO authenticated
  USING (public.is_operator_or_admin())
  WITH CHECK (public.is_operator_or_admin());

DROP POLICY IF EXISTS saved_routes_select_approved ON public.saved_routes;
CREATE POLICY saved_routes_select_approved ON public.saved_routes
  FOR SELECT TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS saved_routes_write_operator ON public.saved_routes;
CREATE POLICY saved_routes_write_operator ON public.saved_routes
  FOR ALL TO authenticated
  USING (public.is_operator_or_admin())
  WITH CHECK (public.is_operator_or_admin());
