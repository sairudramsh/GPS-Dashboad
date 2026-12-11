# RAVEN — Robotic Environmental Monitoring System

**Academic Project Title:** GPS-Controlled Environmental Monitoring Robotic System Based on IoT and ESP32

RAVEN is a production-ready IoT robotics command centre and cloud control architecture for an ESP32-based four-wheel environmental monitoring robot.

---

## 1. Repository Structure

```text
├── api/                         # Vercel Node.js 20+ ESM Serverless Functions
│   ├── _lib/                    # Auth, rate limiting, Supabase REST/Auth, validators
│   ├── auth/                    # /api/auth/{login,logout,session,setup}
│   ├── dashboard/               # /api/dashboard/{state,history,commands,device}
│   ├── device/                  # /api/device/{telemetry,commands/next,commands/ack}
│   └── health.js                # /api/health
├── firmware/
│   ├── gps_env_robot_auto/
│   │   ├── gps_env_robot_auto.ino
│   │   └── secrets.h.example    # Copy to secrets.h (gitignored)
│   └── esp32_cam_notes.md       # ESP32-CAM LAN + HTTPS relay guidance
├── public/                      # Static frontend served via Vercel outputDirectory
│   ├── css/app.css
│   ├── js/
│   │   ├── api.js               # Explicit Mode A (LAN) & Mode B (Cloud) clients
│   │   ├── app.js               # Main controller, views, telemetry, auth, camera
│   │   ├── charts.js            # Chart.js live & analytics trend graphs
│   │   ├── config.js            # Hardware specs & persisted UI preferences
│   │   ├── control.js           # Press-and-hold drive, keyboard, E-Stop, obstacles
│   │   ├── diagnostics.js       # 9-component hardware self-test & CSV export
│   │   ├── map.js               # Leaflet + OSM route planner (max 20 waypoints)
│   │   ├── rover3d.js           # Three.js hardware twin
│   │   └── state.js             # Central state, CSV export, audio tone helper
│   └── index.html
├── scripts/build.mjs            # Syntax, structure, and secret-leakage verification
├── supabase/migrations/
│   └── 001_initial_schema.sql   # 7 tables, indexes, and strict RLS policies
├── tests/
│   └── api_validation.test.mjs  # Node test suite for payload & command validation
├── .env.example
├── .gitignore
├── package.json
└── vercel.json
```

---

## 2. Finalized Hardware & Exact GPIO Pinout

- **Primary MCU:** ESP32 DevKit V1 (`ESP32-WROOM-32`)
- **Secondary Camera:** `ESP32-CAM` (independent Wi-Fi module, separate regulated 5V rail)
- **Motor System:** Two `L298N` motor drivers (ENA/ENB jumpers fitted — directional ON/OFF switching, no PWM speed control) driving four 6V geared DC motors (`FL`, `FR`, `RL`, `RR`)
- **Power:** 12V 7Ah SLA battery, separate regulated motor supply, regulated 5V logic supply, common ground

| Component | Signal | ESP32 GPIO | Notes |
|---|---|---|---|
| DHT11 | DATA | `GPIO 4` | Temperature (°C) & Humidity (%) |
| MQ-135 | AO | `GPIO 36` | Voltage divider (`10k / 20k`), relative % only |
| Capacitive Soil Moisture | AO | `GPIO 39` | Dry=3000, Wet=1300 (requires calibration) |
| Front HC-SR04 | TRIG / ECHO | `GPIO 26` / `GPIO 34` | 25 cm firmware obstacle stop |
| Rear HC-SR04 | TRIG / ECHO | `GPIO 27` / `GPIO 35` | 25 cm firmware obstacle stop |
| NEO-6M GPS | RX / TX | `GPIO 16` / `GPIO 17` | UART2 9600 baud (no compass) |
| Front L298N | IN1, IN2, IN3, IN4 | `13, 14, 18, 19` | ENA/ENB jumpers fitted |
| Rear L298N | IN1, IN2, IN3, IN4 | `21, 22, 23, 25` | ENA/ENB jumpers fitted |

---

## 3. Operating Modes

The dashboard never silently switches modes:

- **Mode A — Local LAN:** Direct HTTP calls from the browser to the ESP32 IP (`/data`, `/move`, `/stop`, `/goto`, `/route`, `/cancel`). Best when opened locally over HTTP on the same Wi-Fi network (browsers block `http://` requests from `https://` pages).
- **Mode B — Remote Cloud:** Authenticated dashboard users control and monitor the robot from anywhere over HTTPS via Vercel Serverless Functions + Supabase PostgreSQL. The ESP32 polls and uploads outbound over HTTPS using TLS certificate verification (`setCACert`).

---

## 4. Supabase Database Setup

1. Create a Supabase project at [supabase.com](https://supabase.com).
2. Open **SQL Editor** in Supabase and run [`supabase/migrations/001_initial_schema.sql`](supabase/migrations/001_initial_schema.sql).
3. This creates and enables Row Level Security (RLS) on all 7 required tables:
   - `user_profiles`
   - `devices`
   - `telemetry_latest`
   - `telemetry_history`
   - `robot_commands`
   - `command_acknowledgements`
   - `robot_events`
4. Keep `SUPABASE_SERVICE_ROLE_KEY` strictly on the server (Vercel Project Settings). It is never sent to browser code.

---

## 5. Vercel Environment Variables

In **Vercel -> Project Settings -> Environment Variables**, add the following variables to **Development**, **Preview**, and **Production**:

| Variable | Description |
|---|---|
| `SUPABASE_URL` | Your Supabase Project URL (`https://<ref>.supabase.co`) |
| `SUPABASE_ANON_KEY` | Supabase public anon key (used server-side for Auth verification) |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service role key (server-side DB writes only) |
| `DEVICE_ID` | Device identifier (e.g. `raven-esp32-01`) |
| `DEVICE_TOKEN` | Long random secret token (e.g. `openssl rand -hex 32`) |
| `ADMIN_SETUP_KEY` | Optional one-time passphrase for `POST /api/auth/setup` |

### Creating the First Administrator
After setting environment variables and redeploying:
1. Open the dashboard and click **Sign In -> First-Time Administrator Setup**.
2. Enter your email, a strong password (10+ characters), and your `ADMIN_SETUP_KEY`.
3. Alternatively, create a user in Supabase Auth and insert a row into `public.user_profiles` with `role = 'admin'` and `approved = true`.

---

## 6. ESP32 Firmware Setup (`firmware/gps_env_robot_auto`)

### Arduino IDE Libraries (Library Manager)
- **DHT sensor library** by Adafruit (+ **Adafruit Unified Sensor**)
- **TinyGPSPlus** by Mikal Hart
- **ArduinoJson** by Benoit Blanchon (`v7.x`)

### Configuration
1. Copy `firmware/gps_env_robot_auto/secrets.h.example` to `firmware/gps_env_robot_auto/secrets.h`.
2. Enter your `WIFI_SSID`, `WIFI_PASS`, `DEVICE_ID`, and `DEVICE_TOKEN`.
3. Verify the TLS Root CA PEM for your Vercel domain (`CLOUD_ROOT_CA`) and set `CLOUD_ENABLED = true` when ready for remote cloud mode.
4. Flash `gps_env_robot_auto.ino` to the **ESP32 DevKit V1**.

---

## 7. Safety & Calibration Disclaimers

- **Emergency Stop:** The dashboard Emergency Stop button immediately dispatches `/stop` (priority 100 in cloud mode) and locks movement controls until confirmed and reset, but it relies on network delivery and **does not replace a physical battery cutoff switch**.
- **MQ-135 & Soil Moisture:** Firmware outputs raw ADC, voltage, and relative percentages. Neither sensor is factory-calibrated for ppm concentration or certified gas safety detection.
- **GPS Navigation:** NEO-6M has no magnetometer/compass; heading is estimated from GPS course while driving forward (`> 0.8 km/h`) with timed turns and a ~3 m arrival radius.
