-- ==============================================================================
-- IGRIS — GPS-Controlled Environmental Monitoring Robotic System
-- Supabase PostgreSQL Initial Schema & Row Level Security Migration
-- File: supabase/migrations/001_initial_schema.sql
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. User Profiles (linked to Supabase Auth users)
CREATE TABLE IF NOT EXISTS public.user_profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  display_name text NOT NULL DEFAULT 'Operator',
  role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin', 'operator', 'viewer')),
  approved boolean NOT NULL DEFAULT false,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_profiles_role_approved
  ON public.user_profiles (role, approved);

-- 2. Devices Registry
CREATE TABLE IF NOT EXISTS public.devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id text NOT NULL UNIQUE,
  name text NOT NULL DEFAULT 'IGRIS ESP32 Rover',
  hardware_spec jsonb NOT NULL DEFAULT '{
    "mcu": "ESP32 DevKit V1 (ESP32-WROOM-32)",
    "camera": "ESP32-CAM",
    "sensors": ["DHT11", "MQ-135", "Capacitive Soil Moisture", "2x HC-SR04", "NEO-6M GPS"],
    "drivers": ["2x L298N (ENA/ENB jumpers fitted)"]
  }'::jsonb,
  token_hash text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  firmware_version text DEFAULT '2.0.0',
  cam_stream_url text DEFAULT '',
  last_seen_at timestamptz,
  last_rssi integer,
  last_ip text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_devices_last_seen
  ON public.devices (last_seen_at DESC);

-- 3. Latest Device Telemetry (one row per device)
CREATE TABLE IF NOT EXISTS public.telemetry_latest (
  device_id text PRIMARY KEY REFERENCES public.devices(device_id) ON DELETE CASCADE,
  received_at timestamptz NOT NULL DEFAULT now(),
  temperature double precision,
  humidity double precision,
  gas_raw integer,
  gas_voltage double precision,
  gas_percent integer,
  soil_raw integer,
  soil_percent integer,
  front_cm integer,
  rear_cm integer,
  gps_valid boolean NOT NULL DEFAULT false,
  gps_lat double precision,
  gps_lng double precision,
  gps_satellites integer,
  gps_speed_kmph double precision,
  gps_altitude_m double precision,
  robot_motion text NOT NULL DEFAULT 'S' CHECK (robot_motion IN ('F', 'B', 'L', 'R', 'S')),
  obstacle_front boolean NOT NULL DEFAULT false,
  obstacle_rear boolean NOT NULL DEFAULT false,
  uptime_s bigint,
  wifi_rssi integer,
  nav_state text NOT NULL DEFAULT 'idle',
  nav_active boolean NOT NULL DEFAULT false,
  raw_json jsonb NOT NULL
);

-- 4. Historical Device Telemetry
CREATE TABLE IF NOT EXISTS public.telemetry_history (
  id bigserial PRIMARY KEY,
  device_id text NOT NULL REFERENCES public.devices(device_id) ON DELETE CASCADE,
  received_at timestamptz NOT NULL DEFAULT now(),
  temperature double precision,
  humidity double precision,
  gas_raw integer,
  gas_voltage double precision,
  gas_percent integer,
  soil_raw integer,
  soil_percent integer,
  front_cm integer,
  rear_cm integer,
  gps_valid boolean NOT NULL DEFAULT false,
  gps_lat double precision,
  gps_lng double precision,
  gps_satellites integer,
  gps_speed_kmph double precision,
  gps_altitude_m double precision,
  robot_motion text NOT NULL DEFAULT 'S' CHECK (robot_motion IN ('F', 'B', 'L', 'R', 'S')),
  obstacle_front boolean NOT NULL DEFAULT false,
  obstacle_rear boolean NOT NULL DEFAULT false,
  wifi_rssi integer,
  nav_state text NOT NULL DEFAULT 'idle',
  raw_json jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_telemetry_history_device_time
  ON public.telemetry_history (device_id, received_at DESC);

-- 5. Robot Commands Queue & Audit Log
CREATE TABLE IF NOT EXISTS public.robot_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id text NOT NULL REFERENCES public.devices(device_id) ON DELETE CASCADE,
  command_type text NOT NULL CHECK (command_type IN ('move', 'stop', 'goto', 'route', 'cancel')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'dispatched', 'accepted', 'completed', 'rejected', 'expired', 'cancelled')),
  priority integer NOT NULL DEFAULT 10,
  issued_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  issued_by_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  dispatched_at timestamptz,
  acknowledged_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_robot_commands_pending_poll
  ON public.robot_commands (device_id, status, priority DESC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_robot_commands_expires
  ON public.robot_commands (expires_at)
  WHERE status IN ('pending', 'dispatched');

-- 6. Command Acknowledgements from ESP32
CREATE TABLE IF NOT EXISTS public.command_acknowledgements (
  id bigserial PRIMARY KEY,
  command_id uuid NOT NULL REFERENCES public.robot_commands(id) ON DELETE CASCADE,
  device_id text NOT NULL REFERENCES public.devices(device_id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('accepted', 'rejected', 'completed', 'expired')),
  reason text,
  robot_motion text,
  nav_state text,
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  raw_json jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_command_acks_command_id
  ON public.command_acknowledgements (command_id, acknowledged_at DESC);

-- 7. Robot Events & Environmental Alerts
CREATE TABLE IF NOT EXISTS public.robot_events (
  id bigserial PRIMARY KEY,
  device_id text NOT NULL REFERENCES public.devices(device_id) ON DELETE CASCADE,
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warn', 'danger', 'critical')),
  category text NOT NULL DEFAULT 'system',
  title text NOT NULL,
  message text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_robot_events_device_time
  ON public.robot_events (device_id, created_at DESC);

-- ==============================================================================
-- Helper functions for Row Level Security
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.is_approved_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE id = auth.uid() AND approved = true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_operator_or_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE id = auth.uid() AND approved = true AND role IN ('admin', 'operator')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE id = auth.uid() AND approved = true AND role = 'admin'
  );
$$;

-- ==============================================================================
-- Enable Row Level Security on ALL tables
-- ==============================================================================

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telemetry_latest ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telemetry_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.robot_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.command_acknowledgements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.robot_events ENABLE ROW LEVEL SECURITY;

-- Revoke anon access everywhere
REVOKE ALL ON TABLE public.user_profiles FROM anon;
REVOKE ALL ON TABLE public.devices FROM anon, authenticated;
REVOKE ALL ON TABLE public.telemetry_latest FROM anon;
REVOKE ALL ON TABLE public.telemetry_history FROM anon;
REVOKE ALL ON TABLE public.robot_commands FROM anon;
REVOKE ALL ON TABLE public.command_acknowledgements FROM anon;
REVOKE ALL ON TABLE public.robot_events FROM anon;

-- Ensure service_role and authenticated have explicit schema/table privileges (RLS enforces row policies for authenticated)
GRANT USAGE ON SCHEMA public TO service_role, authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- Grant only safe non-secret columns on devices to authenticated users
GRANT SELECT (
  id, device_id, name, hardware_spec, is_active,
  firmware_version, cam_stream_url, last_seen_at, last_rssi, created_at, updated_at
) ON public.devices TO authenticated;

-- user_profiles policies
DROP POLICY IF EXISTS user_profiles_select_self_or_admin ON public.user_profiles;
CREATE POLICY user_profiles_select_self_or_admin ON public.user_profiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS user_profiles_update_admin ON public.user_profiles;
CREATE POLICY user_profiles_update_admin ON public.user_profiles
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- devices policies
DROP POLICY IF EXISTS devices_select_approved ON public.devices;
CREATE POLICY devices_select_approved ON public.devices
  FOR SELECT TO authenticated
  USING (public.is_approved_user());

-- telemetry_latest policies
DROP POLICY IF EXISTS telemetry_latest_select_approved ON public.telemetry_latest;
CREATE POLICY telemetry_latest_select_approved ON public.telemetry_latest
  FOR SELECT TO authenticated
  USING (public.is_approved_user());

-- telemetry_history policies
DROP POLICY IF EXISTS telemetry_history_select_approved ON public.telemetry_history;
CREATE POLICY telemetry_history_select_approved ON public.telemetry_history
  FOR SELECT TO authenticated
  USING (public.is_approved_user());

-- robot_commands policies
DROP POLICY IF EXISTS robot_commands_select_approved ON public.robot_commands;
CREATE POLICY robot_commands_select_approved ON public.robot_commands
  FOR SELECT TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS robot_commands_insert_operator ON public.robot_commands;
CREATE POLICY robot_commands_insert_operator ON public.robot_commands
  FOR INSERT TO authenticated
  WITH CHECK (public.is_operator_or_admin() AND issued_by = auth.uid());

-- command_acknowledgements policies
DROP POLICY IF EXISTS command_acks_select_approved ON public.command_acknowledgements;
CREATE POLICY command_acks_select_approved ON public.command_acknowledgements
  FOR SELECT TO authenticated
  USING (public.is_approved_user());

-- robot_events policies
DROP POLICY IF EXISTS robot_events_select_approved ON public.robot_events;
CREATE POLICY robot_events_select_approved ON public.robot_events
  FOR SELECT TO authenticated
  USING (public.is_approved_user());
