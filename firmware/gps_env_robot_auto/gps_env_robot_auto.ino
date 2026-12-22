/*
  IGRIS — GPS-Controlled Environmental Monitoring Robot
  LOCAL + HTTPS CLOUD FIRMWARE
  Board : ESP32 DevKit V1 (ESP32-WROOM-32)

  Libraries (Arduino Library Manager):
  - "DHT sensor library" by Adafruit (+ "Adafruit Unified Sensor")
  - "TinyGPSPlus" by Mikal Hart
  - "ArduinoJson" by Benoit Blanchon (v7.x)

  Setup:
  - Copy secrets.h.example -> secrets.h in this folder and configure Wi-Fi + Cloud.
  - Note: Verify CLOUD_ROOT_CA in secrets.h matches your Vercel TLS root CA
    (e.g. ISRG Root X1 or GTS Root R1/R4). Never use setInsecure() in production.

  Local HTTP Endpoints (Port 80, all GET, return JSON):
    /data                                      all readings + robot + navigation status
    /goto?lat=..&lng=..[&home=1]               drive automatically to one location
    /route?pts=lat,lng;lat,lng[&home=1&stage=1] load up to 20 locations (stage=1 waits for /start)
    /start                                     start staged route navigation
    /pause                                     pause active route navigation (preserves progress)
    /resume                                    resume paused route navigation
    /cancel                                    stop the mission
    /move?dir=F|B|L|R|S                        manual drive (cancels any mission)
    /stop                                      stop everything

  Cloud HTTPS Endpoints (Outbound from ESP32 when CLOUD_ENABLED = true):
    POST /api/device/telemetry
    GET  /api/device/commands/next
    POST /api/device/commands/ack

  How it navigates (NEO-6M has no compass):
    The heading comes from GPS course while the robot is driving forward.
    At the start the robot drives straight until it knows its heading,
    then turns (timed spin) toward the target and drives. Heading is
    re-checked from GPS while driving and corrected when off by > 25 deg.
*/

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <DHT.h>
#include <TinyGPSPlus.h>
#include <ArduinoJson.h>

#if __has_include("secrets.h")
  #include "secrets.h"
#else
  #warning "secrets.h not found — copying defaults from secrets.h.example (cloud disabled)"
  #include "secrets.h.example"
#endif

// ---------- Exact Fixed GPIO Hardware Spec (DO NOT ALTER) ----------
#define DHT_PIN       4
#define DHT_TYPE      DHT11
#define MQ135_PIN     36
#define SOIL_PIN      39

#define FRONT_TRIG    26
#define FRONT_ECHO    34
#define REAR_TRIG     27
#define REAR_ECHO     35

#define GPS_RX_PIN    16   // ESP32 RX2 <- NEO-6M TX
#define GPS_TX_PIN    17   // ESP32 TX2 -> NEO-6M RX

// L298N Front Module (ENA/ENB jumpers fitted)
#define FL_IN1        13
#define FL_IN2        14
#define FR_IN3        18
#define FR_IN4        19

// L298N Rear Module (ENA/ENB jumpers fitted)
#define RL_IN1        21
#define RL_IN2        22
#define RR_IN3        23
#define RR_IN4        25

// ---------- Tunables ----------
const int      OBSTACLE_CM       = 25;    // stop / avoid below this distance
const uint32_t COMMAND_TIMEOUT   = 2000;  // manual mode dead-man timeout (ms)
const int      SOIL_DRY_RAW      = 3000;
const int      SOIL_WET_RAW      = 1300;
const float    DIVIDER_RATIO     = 20.0 / (10.0 + 20.0);

const bool     INVERT_LEFT       = false;
const bool     INVERT_RIGHT      = false;

// Navigation tunables - CALIBRATE THESE OUTDOORS
const float    ARRIVE_RADIUS_M   = 3.0;   // NEO-6M accuracy is ~2.5 m
const float    TURN_THRESHOLD    = 25.0;  // deg error before correcting
const float    TURN_RATE_DEG_S   = 120.0; // spin speed
const float    MIN_COURSE_KMPH   = 0.8;   // GPS course reliable above this speed
const uint32_t HEADING_SETTLE_MS = 2500;
const uint32_t AVOID_BACK_MS     = 800;
const uint32_t AVOID_TURN_MS     = 750;
const uint32_t GPS_TIMEOUT_MS    = 3000;

// Cloud communication intervals & timeouts
const uint32_t CLOUD_TELEMETRY_MS   = 2500;
const uint32_t CLOUD_POLL_MS        = 1000;
const uint32_t CLOUD_HTTP_TIMEOUT   = 2500;
const uint32_t CLOUD_RETRY_BACKOFF  = 5000;

// ---------- Objects ----------
DHT dht(DHT_PIN, DHT_TYPE);
TinyGPSPlus gps;
HardwareSerial GPSSerial(2);
WebServer server(80);
WiFiClientSecure secureClient;

// ---------- Sensor state ----------
float temperature = NAN, humidity = NAN;
int   mqRaw = 0, soilRaw = 0, gasPercent = 0, soilPercent = 0;
float mqVoltage = 0;
long  frontCm = -1, rearCm = -1;
uint32_t tDht = 0, tAnalog = 0, tUltra = 0;

// ---------- Motion state ----------
char     motion = 'S';
uint32_t lastCommandMs = 0;
uint32_t driveStartMs = 0;

// ---------- Navigation & Obstacle State ----------
enum NavState {
  NAV_IDLE,
  NAV_WAIT_GPS,
  NAV_DRIVE,
  NAV_TURN,
  NAV_PAUSED,
  NAV_AVOID_STOP,
  NAV_AVOID_CHECK_REAR,
  NAV_AVOID_BACK,
  NAV_AVOID_TURN,
  NAV_AVOID_RECHECK,
  NAV_AVOID_RESUME,
  NAV_RECOVERY_FAILED,
  NAV_OPERATOR_REQUIRED,
  NAV_DONE
};
NavState navState = NAV_IDLE;
NavState navBeforePause = NAV_DRIVE;
bool routeStaged = false;
bool routeHomePending = false;
int avoidAttempts = 0;
uint32_t resumeBannerUntil = 0;
String recoveryAction = "None";
String recoveryResult = "None";

struct WP { double lat, lng; };
const int MAX_WP = 22;                    // 20 user points + home + spare
WP   wps[MAX_WP];
int  wpCount = 0, wpIdx = 0, wpReached = 0;
bool missionDone = false;

float    heading = 0;
bool     headingKnown = false;
float    desiredHeading = 0;
uint32_t navDeadline = 0;
double   startLat = 0, startLng = 0;

// ---------- Cloud diagnostics ----------
uint32_t tCloudTelemetry = 0;
uint32_t tCloudPoll = 0;
uint32_t cloudBackoffUntil = 0;
bool     cloudConnected = false;
uint32_t cloudOkCount = 0;
uint32_t cloudErrCount = 0;
int      lastCloudHttpCode = 0;

const char* navName(NavState s) {
  switch (s) {
    case NAV_IDLE:              return "idle";
    case NAV_WAIT_GPS:          return "waiting_gps";
    case NAV_DRIVE:             return "driving";
    case NAV_TURN:              return "turning";
    case NAV_PAUSED:            return "paused";
    case NAV_AVOID_STOP:        return "stopping";
    case NAV_AVOID_CHECK_REAR:  return "checking_rear";
    case NAV_AVOID_BACK:        return "avoiding_back";
    case NAV_AVOID_TURN:        return "avoiding_turn";
    case NAV_AVOID_RECHECK:     return "rechecking";
    case NAV_AVOID_RESUME:      return "resuming";
    case NAV_RECOVERY_FAILED:   return "recovery_failed";
    case NAV_OPERATOR_REQUIRED: return "operator_required";
    case NAV_DONE:              return "done";
  }
  return "?";
}

bool navActive() {
  return navState != NAV_IDLE && navState != NAV_DONE &&
         navState != NAV_PAUSED && navState != NAV_RECOVERY_FAILED &&
         navState != NAV_OPERATOR_REQUIRED;
}

// ---------- Motors ----------
void setSide(int a, int b, int dir, bool invert) {
  if (invert) dir = -dir;
  digitalWrite(a, dir > 0 ? HIGH : LOW);
  digitalWrite(b, dir < 0 ? HIGH : LOW);
}

void driveSides(int left, int right) {
  setSide(FL_IN1, FL_IN2, left,  INVERT_LEFT);
  setSide(RL_IN1, RL_IN2, left,  INVERT_LEFT);
  setSide(FR_IN3, FR_IN4, right, INVERT_RIGHT);
  setSide(RR_IN3, RR_IN4, right, INVERT_RIGHT);
}

void setMotion(char m) {
  if (m == 'F' && motion != 'F') driveStartMs = millis();
  motion = m;
  switch (m) {
    case 'F': driveSides( 1,  1); break;
    case 'B': driveSides(-1, -1); break;
    case 'L': driveSides(-1,  1); break;
    case 'R': driveSides( 1, -1); break;
    default : driveSides( 0,  0); motion = 'S'; break;
  }
}

// ---------- Sensors ----------
long readUltrasonicCm(int trig, int echo) {
  digitalWrite(trig, LOW);  delayMicroseconds(2);
  digitalWrite(trig, HIGH); delayMicroseconds(10);
  digitalWrite(trig, LOW);
  long us = pulseIn(echo, HIGH, 25000);
  if (us == 0) return -1;
  return us / 58;
}

int readAnalogAvg(int pin, int samples = 16) {
  long sum = 0;
  for (int i = 0; i < samples; i++) {
    sum += analogRead(pin);
    delayMicroseconds(200);
  }
  return sum / samples;
}

void updateSensors() {
  uint32_t now = millis();

  if (now - tDht >= 2000) {
    tDht = now;
    float h = dht.readHumidity();
    float t = dht.readTemperature();
    if (!isnan(h)) humidity = h; else humidity = NAN;
    if (!isnan(t)) temperature = t; else temperature = NAN;
  }

  if (now - tAnalog >= 500) {
    tAnalog = now;
    mqRaw       = readAnalogAvg(MQ135_PIN);
    soilRaw     = readAnalogAvg(SOIL_PIN);
    mqVoltage   = (mqRaw / 4095.0f * 3.3f) / DIVIDER_RATIO;
    gasPercent  = constrain(map(mqRaw, 0, 4095, 0, 100), 0, 100);
    soilPercent = constrain(map(soilRaw, SOIL_DRY_RAW, SOIL_WET_RAW, 0, 100), 0, 100);
  }

  if (now - tUltra >= 100) {
    tUltra = now;
    frontCm = readUltrasonicCm(FRONT_TRIG, FRONT_ECHO);
    delay(20);
    rearCm  = readUltrasonicCm(REAR_TRIG, REAR_ECHO);
  }
}

bool frontBlocked() { return frontCm > 0 && frontCm < OBSTACLE_CM; }
bool rearBlocked()  { return rearCm  > 0 && rearCm  < OBSTACLE_CM; }

const char* obstacleStateLabel() {
  if (frontCm < 0 && rearCm < 0) return "SENSOR UNAVAILABLE";
  switch (navState) {
    case NAV_AVOID_STOP:        return "STOPPING";
    case NAV_AVOID_CHECK_REAR:  return "CHECKING REAR";
    case NAV_AVOID_BACK:        return "REVERSING";
    case NAV_AVOID_TURN:        return "TURNING";
    case NAV_AVOID_RECHECK:     return "RECHECKING";
    case NAV_AVOID_RESUME:      return "RESUMING";
    case NAV_RECOVERY_FAILED:   return "RECOVERY FAILED";
    case NAV_OPERATOR_REQUIRED: return "OPERATOR REQUIRED";
    default: break;
  }
  if (millis() < resumeBannerUntil && !frontBlocked() && !rearBlocked()) {
    return "RESUMING";
  }
  if (frontBlocked() || rearBlocked()) {
    return "OBSTACLE DETECTED";
  }
  return "CLEAR";
}

// ---------- Navigation ----------
float angleDiff(float target, float current) {
  return fmod(target - current + 540.0f, 360.0f) - 180.0f;
}

bool gpsFresh() {
  return gps.location.isValid() && gps.location.age() < GPS_TIMEOUT_MS;
}

void stopMission(NavState endState) {
  setMotion('S');
  navState = endState;
}

void startTurn(float errDeg, float newHeading) {
  setMotion(errDeg > 0 ? 'R' : 'L');
  desiredHeading = newHeading;
  navDeadline = millis() + (uint32_t)(fabs(errDeg) / TURN_RATE_DEG_S * 1000.0f);
  navState = NAV_TURN;
}

void navUpdate() {
  if (navState == NAV_RECOVERY_FAILED && millis() >= navDeadline) {
    setMotion('S');
    navState = NAV_OPERATOR_REQUIRED;
    recoveryAction = "Motors halted";
    recoveryResult = "Operator intervention required";
    return;
  }
  if (!navActive()) return;
  uint32_t now = millis();

  if (!gpsFresh()) {
    if (navState != NAV_WAIT_GPS) setMotion('S');
    navState = NAV_WAIT_GPS;
    return;
  }
  if (navState == NAV_WAIT_GPS) {
    headingKnown = false;
    navState = NAV_DRIVE;
  }

  if (navState == NAV_TURN) {
    if (now < navDeadline) return;
    setMotion('S');
    heading = desiredHeading;
    headingKnown = true;
    navState = NAV_DRIVE;
    return;
  }

  if (navState == NAV_AVOID_STOP) {
    if (now < navDeadline) return;
    navDeadline = now + 200;
    recoveryAction = "Checking rear ultrasonic clearance";
    navState = NAV_AVOID_CHECK_REAR;
    return;
  }

  if (navState == NAV_AVOID_CHECK_REAR) {
    if (now < navDeadline) return;
    if (!rearBlocked() && rearCm >= OBSTACLE_CM) {
      setMotion('B');
      navDeadline = now + AVOID_BACK_MS;
      recoveryAction = "Reversing briefly to clear front obstacle";
      navState = NAV_AVOID_BACK;
    } else {
      setMotion('R');
      navDeadline = now + AVOID_TURN_MS;
      recoveryAction = "Rear blocked; attempting controlled turn";
      navState = NAV_AVOID_TURN;
    }
    return;
  }

  if (navState == NAV_AVOID_BACK) {
    if (now < navDeadline && !rearBlocked()) return;
    setMotion('R');
    navDeadline = now + AVOID_TURN_MS;
    recoveryAction = "Controlled right turn around obstacle";
    navState = NAV_AVOID_TURN;
    return;
  }

  if (navState == NAV_AVOID_TURN) {
    if (now < navDeadline) return;
    setMotion('S');
    heading = fmod(heading + 90.0f, 360.0f);
    navDeadline = now + 250;
    recoveryAction = "Rechecking front ultrasonic path";
    navState = NAV_AVOID_RECHECK;
    return;
  }

  if (navState == NAV_AVOID_RECHECK) {
    if (now < navDeadline) return;
    if (!frontBlocked() && frontCm >= 0) {
      avoidAttempts = 0;
      resumeBannerUntil = now + 2500;
      recoveryAction = "Path clear after avoidance";
      recoveryResult = "Resumed route navigation";
      navState = NAV_DRIVE;
    } else {
      avoidAttempts++;
      if (avoidAttempts >= 3) {
        setMotion('S');
        navDeadline = now + 1500;
        recoveryAction = "3 avoidance attempts exhausted";
        recoveryResult = "Recovery failed";
        navState = NAV_RECOVERY_FAILED;
      } else {
        setMotion('S');
        navDeadline = now + 200;
        recoveryAction = "Front still blocked; retrying avoidance";
        navState = NAV_AVOID_STOP;
      }
    }
    return;
  }

  double lat = gps.location.lat(), lng = gps.location.lng();
  WP &t = wps[wpIdx];
  double dist    = TinyGPSPlus::distanceBetween(lat, lng, t.lat, t.lng);
  double bearing = TinyGPSPlus::courseTo(lat, lng, t.lat, t.lng);

  if (dist <= ARRIVE_RADIUS_M) {
    setMotion('S');
    wpReached++;
    wpIdx++;
    if (wpIdx >= wpCount) { missionDone = true; navState = NAV_DONE; }
    return;
  }

  if (frontBlocked()) {
    setMotion('S');
    navDeadline = now + 180;
    recoveryAction = "Stopping motors for front obstacle";
    recoveryResult = "Pending recovery";
    navState = NAV_AVOID_STOP;
    return;
  }

  if (motion == 'F' && now - driveStartMs > HEADING_SETTLE_MS &&
      gps.course.isValid() && gps.course.age() < 1500 &&
      gps.speed.isValid() && gps.speed.kmph() >= MIN_COURSE_KMPH) {
    heading = gps.course.deg();
    headingKnown = true;
  }

  if (!headingKnown) {
    setMotion('F');
    return;
  }

  float err = angleDiff((float)bearing, heading);
  if (fabs(err) > TURN_THRESHOLD) {
    setMotion('S');
    startTurn(err, (float)bearing);
    return;
  }

  setMotion('F');
}

// ---------- Mission control ----------
bool startMission(bool returnHome) {
  if (!gpsFresh()) return false;
  startLat = gps.location.lat();
  startLng = gps.location.lng();
  if (returnHome && wpCount < MAX_WP) {
    wps[wpCount++] = { startLat, startLng };
  }
  wpIdx = 0; wpReached = 0; missionDone = false;
  routeStaged = false;
  routeHomePending = false;
  avoidAttempts = 0;
  recoveryAction = "None";
  recoveryResult = "None";
  headingKnown = false;
  setMotion('S');
  navState = NAV_DRIVE;
  return true;
}

bool startStagedMission() {
  if (wpCount <= 0) return false;
  return startMission(routeHomePending);
}

bool pauseMission() {
  if (!navActive()) return false;
  setMotion('S');
  navBeforePause = navState;
  navState = NAV_PAUSED;
  return true;
}

bool resumeMission() {
  if (navState != NAV_PAUSED || wpIdx >= wpCount) return false;
  if (!gpsFresh()) return false;
  headingKnown = false;
  navState = NAV_DRIVE;
  return true;
}

bool validLatLng(double la, double lo) {
  return la >= -90 && la <= 90 && lo >= -180 && lo <= 180 && !(la == 0 && lo == 0);
}

bool parseRoute(const String &s) {
  wpCount = 0;
  const char *p = s.c_str();
  while (*p && wpCount < MAX_WP - 2) {
    char *end;
    double la = strtod(p, &end);
    if (end == p || *end != ',') return false;
    p = end + 1;
    double lo = strtod(p, &end);
    if (end == p || !validLatLng(la, lo)) return false;
    wps[wpCount++] = { la, lo };
    p = end;
    if (*p == ';') p++;
    else if (*p) return false;
  }
  return wpCount > 0;
}

// ---------- Telemetry JSON Builder (exact source of truth) ----------
String buildJson() {
  bool g = gps.location.isValid();
  double lat = g ? gps.location.lat() : 0;
  double lng = g ? gps.location.lng() : 0;

  String j = "{";
  j += "\"temperature\":" + (isnan(temperature) ? String("null") : String(temperature, 1)) + ",";
  j += "\"humidity\":"    + (isnan(humidity)    ? String("null") : String(humidity, 1))    + ",";
  j += "\"gas_raw\":"     + String(mqRaw) + ",";
  j += "\"gas_voltage\":" + String(mqVoltage, 2) + ",";
  j += "\"gas_percent\":" + String(gasPercent) + ",";
  j += "\"soil_raw\":"    + String(soilRaw) + ",";
  j += "\"soil_percent\":" + String(soilPercent) + ",";
  j += "\"front_cm\":"    + String(frontCm) + ",";
  j += "\"rear_cm\":"     + String(rearCm) + ",";

  j += "\"gps\":{";
  j += "\"valid\":"      + String(g ? "true" : "false") + ",";
  j += "\"lat\":"        + String(lat, 6) + ",";
  j += "\"lng\":"        + String(lng, 6) + ",";
  j += "\"satellites\":" + String(gps.satellites.isValid() ? gps.satellites.value() : 0) + ",";
  j += "\"speed_kmph\":" + String(gps.speed.isValid() ? gps.speed.kmph() : 0.0, 1) + ",";
  j += "\"altitude_m\":" + String(gps.altitude.isValid() ? gps.altitude.meters() : 0.0, 1);
  j += "},";

  j += "\"robot\":{";
  j += "\"motion\":\""          + String(motion) + "\",";
  j += "\"obstacle_front\":"    + String(frontBlocked() ? "true" : "false") + ",";
  j += "\"obstacle_rear\":"     + String(rearBlocked() ? "true" : "false") + ",";
  j += "\"obstacle_state\":\""  + String(obstacleStateLabel()) + "\",";
  j += "\"recovery_action\":\"" + recoveryAction + "\",";
  j += "\"recovery_result\":\"" + recoveryResult + "\",";
  j += "\"uptime_s\":"          + String(millis() / 1000) + ",";
  j += "\"wifi_rssi\":"       + String(WiFi.RSSI()) + ",";
  j += "\"cloud_enabled\":"   + String(CLOUD_ENABLED ? "true" : "false") + ",";
  j += "\"cloud_connected\":" + String(cloudConnected ? "true" : "false") + ",";
  j += "\"cloud_ok\":"        + String(cloudOkCount) + ",";
  j += "\"cloud_err\":"       + String(cloudErrCount);
  j += "},";

  j += "\"nav\":{";
  j += "\"state\":\""      + String(navName(navState)) + "\",";
  j += "\"active\":"       + String(navActive() ? "true" : "false") + ",";
  j += "\"mission_done\":" + String(missionDone ? "true" : "false") + ",";
  j += "\"wp_total\":"     + String(wpCount) + ",";
  j += "\"wp_index\":"     + String(wpIdx) + ",";
  j += "\"wp_reached\":"   + String(wpReached) + ",";
  j += "\"heading\":"      + (headingKnown ? String(heading, 0) : String("null")) + ",";
  if (navActive() && g && wpIdx < wpCount) {
    j += "\"target_lat\":" + String(wps[wpIdx].lat, 6) + ",";
    j += "\"target_lng\":" + String(wps[wpIdx].lng, 6) + ",";
    j += "\"distance_m\":" + String(TinyGPSPlus::distanceBetween(lat, lng, wps[wpIdx].lat, wps[wpIdx].lng), 1) + ",";
    j += "\"bearing\":"    + String(TinyGPSPlus::courseTo(lat, lng, wps[wpIdx].lat, wps[wpIdx].lng), 0) + ",";
  }
  j += "\"start_lat\":"    + String(startLat, 6) + ",";
  j += "\"start_lng\":"    + String(startLng, 6);
  j += "}}";
  return j;
}

// ---------- Local HTTP Server Handlers ----------
void addCors() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  server.sendHeader("Cache-Control", "no-store");
}

void sendJson(int code, const String &body) {
  addCors();
  server.send(code, "application/json", body);
}

void handleData() { sendJson(200, buildJson()); }

void handleGoto() {
  if (!server.hasArg("lat") || !server.hasArg("lng")) {
    sendJson(400, "{\"ok\":false,\"error\":\"lat and lng required\"}");
    return;
  }
  double la = server.arg("lat").toDouble(), lo = server.arg("lng").toDouble();
  if (!validLatLng(la, lo)) {
    sendJson(400, "{\"ok\":false,\"error\":\"invalid coordinates\"}");
    return;
  }
  wpCount = 1;
  wps[0] = { la, lo };
  if (!startMission(server.arg("home") == "1")) {
    sendJson(409, "{\"ok\":false,\"error\":\"no GPS fix yet\"}");
    return;
  }
  sendJson(200, "{\"ok\":true,\"waypoints\":" + String(wpCount) + "}");
}

void handleRoute() {
  if (!parseRoute(server.arg("pts"))) {
    sendJson(400, "{\"ok\":false,\"error\":\"pts must be lat,lng;lat,lng (max 20)\"}");
    return;
  }
  bool home = server.arg("home") == "1";
  if (server.arg("stage") == "1") {
    stopMission(NAV_IDLE);
    routeStaged = true;
    routeHomePending = home;
    wpIdx = 0; wpReached = 0; missionDone = false;
    sendJson(200, "{\"ok\":true,\"staged\":true,\"waypoints\":" + String(wpCount) + "}");
    return;
  }
  if (!startMission(home)) {
    sendJson(409, "{\"ok\":false,\"error\":\"no GPS fix yet\"}");
    return;
  }
  sendJson(200, "{\"ok\":true,\"waypoints\":" + String(wpCount) + "}");
}

void handleStart() {
  if (!startStagedMission()) {
    sendJson(409, "{\"ok\":false,\"error\":\"no staged route or no GPS fix\"}");
    return;
  }
  sendJson(200, "{\"ok\":true,\"state\":\"driving\",\"waypoints\":" + String(wpCount) + "}");
}

void handlePause() {
  if (!pauseMission()) {
    sendJson(409, "{\"ok\":false,\"error\":\"no active navigation to pause\"}");
    return;
  }
  sendJson(200, "{\"ok\":true,\"state\":\"paused\"}");
}

void handleResume() {
  if (!resumeMission()) {
    sendJson(409, "{\"ok\":false,\"error\":\"not paused or no GPS fix\"}");
    return;
  }
  sendJson(200, "{\"ok\":true,\"state\":\"driving\"}");
}

void handleCancel() {
  routeStaged = false;
  stopMission(NAV_IDLE);
  sendJson(200, "{\"ok\":true,\"state\":\"idle\"}");
}

void handleMove() {
  String d = server.arg("dir");
  d.toUpperCase();
  char c = d.length() ? d[0] : 'S';
  if (!strchr("FBLRS", c)) {
    sendJson(400, "{\"ok\":false,\"error\":\"dir must be F,B,L,R or S\"}");
    return;
  }

  if (navActive()) navState = NAV_IDLE;

  if ((c == 'F' && frontBlocked()) || (c == 'B' && rearBlocked())) {
    setMotion('S');
    sendJson(200, "{\"ok\":false,\"reason\":\"obstacle\"}");
    return;
  }
  setMotion(c);
  lastCommandMs = millis();
  sendJson(200, "{\"ok\":true,\"motion\":\"" + String(motion) + "\"}");
}

void handleStop() {
  stopMission(NAV_IDLE);
  sendJson(200, "{\"ok\":true,\"motion\":\"S\"}");
}

// ---------- Cloud HTTPS Communication ----------
void applyCloudAuthHeaders(HTTPClient &http) {
  http.addHeader("X-Device-Id", DEVICE_ID);
  http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);
}

void sendCloudAck(const String &cmdId, const char *status, const String &reason) {
  if (!CLOUD_ENABLED || WiFi.status() != WL_CONNECTED || cmdId.length() == 0) return;

  HTTPClient http;
  String url = String(CLOUD_BASE_URL) + "/api/device/commands/ack";
  http.setTimeout(CLOUD_HTTP_TIMEOUT);
  if (!http.begin(secureClient, url)) return;

  applyCloudAuthHeaders(http);
  http.addHeader("Content-Type", "application/json");

  JsonDocument doc;
  doc["command_id"] = cmdId;
  doc["status"] = status;
  if (reason.length() > 0) doc["reason"] = reason;
  doc["robot_motion"] = String(motion);
  doc["nav_state"] = navName(navState);

  String payload;
  serializeJson(doc, payload);
  int code = http.POST(payload);
  http.end();
  lastCloudHttpCode = code;
}

void executeCloudCommand(const String &jsonBody) {
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, jsonBody);
  if (err || !doc["command"].is<JsonObject>()) return;

  JsonObject cmd = doc["command"].as<JsonObject>();
  String cmdId = cmd["id"] | "";
  String type  = cmd["command_type"] | "";
  JsonObject payload = cmd["payload"].as<JsonObject>();

  if (cmdId.length() == 0 || type.length() == 0) return;

  // Priority safety: STOP always executes first
  if (type == "stop") {
    stopMission(NAV_IDLE);
    sendCloudAck(cmdId, "completed", "Emergency/operator stop executed");
    return;
  }

  if (type == "cancel") {
    routeStaged = false;
    stopMission(NAV_IDLE);
    sendCloudAck(cmdId, "completed", "Navigation mission cancelled");
    return;
  }

  if (type == "start") {
    if (!startStagedMission()) {
      sendCloudAck(cmdId, "rejected", "No staged route or no GPS fix");
      return;
    }
    sendCloudAck(cmdId, "accepted", "Staged route started");
    return;
  }

  if (type == "pause") {
    if (!pauseMission()) {
      sendCloudAck(cmdId, "rejected", "No active navigation to pause");
      return;
    }
    sendCloudAck(cmdId, "completed", "Navigation paused");
    return;
  }

  if (type == "resume") {
    if (!resumeMission()) {
      sendCloudAck(cmdId, "rejected", "Navigation not paused or no GPS fix");
      return;
    }
    sendCloudAck(cmdId, "accepted", "Navigation resumed");
    return;
  }

  if (type == "move") {
    String d = payload["dir"] | "";
    d.toUpperCase();
    char c = d.length() ? d[0] : '\0';
    if (!strchr("FBLRS", c)) {
      sendCloudAck(cmdId, "rejected", "Invalid direction");
      return;
    }
    if (navActive()) navState = NAV_IDLE;
    if ((c == 'F' && frontBlocked()) || (c == 'B' && rearBlocked())) {
      setMotion('S');
      sendCloudAck(cmdId, "rejected", "Obstacle detected by HC-SR04");
      return;
    }
    setMotion(c);
    lastCommandMs = millis();
    sendCloudAck(cmdId, "completed", String("Motion set to ") + motion);
    return;
  }

  if (type == "goto") {
    if (!payload["lat"].is<double>() || !payload["lng"].is<double>()) {
      sendCloudAck(cmdId, "rejected", "Missing lat/lng");
      return;
    }
    double la = payload["lat"].as<double>();
    double lo = payload["lng"].as<double>();
    bool home = payload["home"] | false;
    if (!validLatLng(la, lo)) {
      sendCloudAck(cmdId, "rejected", "Invalid coordinates");
      return;
    }
    wpCount = 1;
    wps[0] = { la, lo };
    if (!startMission(home)) {
      sendCloudAck(cmdId, "rejected", "No GPS fix yet");
      return;
    }
    sendCloudAck(cmdId, "accepted", "Goto mission started");
    return;
  }

  if (type == "route") {
    if (!payload["pts"].is<JsonArray>()) {
      sendCloudAck(cmdId, "rejected", "Missing pts array");
      return;
    }
    JsonArray pts = payload["pts"].as<JsonArray>();
    if (pts.size() == 0 || pts.size() > (size_t)(MAX_WP - 2)) {
      sendCloudAck(cmdId, "rejected", "Route must have 1..20 waypoints");
      return;
    }
    wpCount = 0;
    for (JsonVariant v : pts) {
      double la = v["lat"] | 0.0;
      double lo = v["lng"] | 0.0;
      if (!validLatLng(la, lo)) {
        wpCount = 0;
        sendCloudAck(cmdId, "rejected", "Invalid waypoint coordinate");
        return;
      }
      wps[wpCount++] = { la, lo };
    }
    bool home = payload["home"] | false;
    bool autoStart = payload["auto_start"].is<bool>() ? payload["auto_start"].as<bool>() : true;
    if (!autoStart) {
      stopMission(NAV_IDLE);
      routeStaged = true;
      routeHomePending = home;
      wpIdx = 0; wpReached = 0; missionDone = false;
      sendCloudAck(cmdId, "accepted", "Route staged awaiting Start command");
      return;
    }
    if (!startMission(home)) {
      sendCloudAck(cmdId, "rejected", "No GPS fix yet");
      return;
    }
    sendCloudAck(cmdId, "accepted", "Route mission started");
    return;
  }

  sendCloudAck(cmdId, "rejected", "Unsupported command_type");
}

void cloudUpdate() {
  if (!CLOUD_ENABLED || WiFi.status() != WL_CONNECTED) {
    cloudConnected = false;
    return;
  }

  uint32_t now = millis();
  if (now < cloudBackoffUntil) return;

  // 1. Poll for pending cloud command
  if (now - tCloudPoll >= CLOUD_POLL_MS) {
    tCloudPoll = now;
    HTTPClient http;
    String url = String(CLOUD_BASE_URL) + "/api/device/commands/next";
    http.setTimeout(CLOUD_HTTP_TIMEOUT);
    if (http.begin(secureClient, url)) {
      applyCloudAuthHeaders(http);
      int code = http.GET();
      lastCloudHttpCode = code;
      if (code == 200) {
        cloudConnected = true;
        cloudOkCount++;
        String body = http.getString();
        http.end();
        executeCloudCommand(body);
      } else {
        http.end();
        cloudConnected = false;
        cloudErrCount++;
        if (code <= 0 || code >= 500) {
          if (!navActive()) setMotion('S');
          cloudBackoffUntil = millis() + CLOUD_RETRY_BACKOFF;
        }
      }
    }
  }

  // Keep sensor/safety loop responsive between HTTP calls
  updateSensors();
  safetyCheck();

  // 2. Push telemetry snapshot
  if (millis() - tCloudTelemetry >= CLOUD_TELEMETRY_MS) {
    tCloudTelemetry = millis();
    HTTPClient http;
    String url = String(CLOUD_BASE_URL) + "/api/device/telemetry";
    http.setTimeout(CLOUD_HTTP_TIMEOUT);
    if (http.begin(secureClient, url)) {
      applyCloudAuthHeaders(http);
      http.addHeader("Content-Type", "application/json");
      int code = http.POST(buildJson());
      lastCloudHttpCode = code;
      http.end();
      if (code == 200) {
        cloudConnected = true;
        cloudOkCount++;
      } else {
        cloudConnected = false;
        cloudErrCount++;
        if (code <= 0 || code >= 500) {
          cloudBackoffUntil = millis() + CLOUD_RETRY_BACKOFF;
        }
      }
    }
  }
}

// ---------- Safety (manual mode) ----------
void safetyCheck() {
  if (motion == 'F' && frontBlocked() && !navActive()) setMotion('S');
  if (motion == 'B' && rearBlocked()  && !navActive()) setMotion('S');
  if (!navActive() && COMMAND_TIMEOUT && motion != 'S' &&
      millis() - lastCommandMs > COMMAND_TIMEOUT)
    setMotion('S');
}

// ---------- Setup / Loop ----------
void connectWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("Connecting to Wi-Fi");
  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) {
    delay(500); Serial.print(".");
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\nConnected. IP: %s\n", WiFi.localIP().toString().c_str());
  } else {
    Serial.println("\nWi-Fi failed, will retry in loop.");
  }
}

void setup() {
  Serial.begin(115200);

  int motorPins[] = { FL_IN1, FL_IN2, FR_IN3, FR_IN4, RL_IN1, RL_IN2, RR_IN3, RR_IN4 };
  for (int p : motorPins) { pinMode(p, OUTPUT); digitalWrite(p, LOW); }

  pinMode(FRONT_TRIG, OUTPUT); pinMode(FRONT_ECHO, INPUT);
  pinMode(REAR_TRIG,  OUTPUT); pinMode(REAR_ECHO,  INPUT);

  analogReadResolution(12);
  analogSetPinAttenuation(MQ135_PIN, ADC_11db);
  analogSetPinAttenuation(SOIL_PIN,  ADC_11db);

  dht.begin();
  GPSSerial.begin(9600, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);

  connectWiFi();

  if (CLOUD_ENABLED) {
    secureClient.setCACert(CLOUD_ROOT_CA);
    Serial.printf("Cloud mode enabled -> %s (device %s)\n", CLOUD_BASE_URL, DEVICE_ID);
  } else {
    Serial.println("Cloud mode disabled (Local LAN HTTP mode active)");
  }

  server.on("/data",   HTTP_GET, handleData);
  server.on("/goto",   HTTP_GET, handleGoto);
  server.on("/route",  HTTP_GET, handleRoute);
  server.on("/start",  HTTP_GET, handleStart);
  server.on("/pause",  HTTP_GET, handlePause);
  server.on("/resume", HTTP_GET, handleResume);
  server.on("/cancel", HTTP_GET, handleCancel);
  server.on("/move",   HTTP_GET, handleMove);
  server.on("/stop",   HTTP_GET, handleStop);
  server.onNotFound([]() {
    if (server.method() == HTTP_OPTIONS) {
      addCors();
      server.send(204);
      return;
    }
    sendJson(404, "{\"error\":\"not found\"}");
  });
  server.begin();
  Serial.println("HTTP server started");
}

void loop() {
  while (GPSSerial.available()) gps.encode(GPSSerial.read());

  if (WiFi.status() != WL_CONNECTED) {
    cloudConnected = false;
    WiFi.reconnect();
    if (!navActive()) setMotion('S');
  }

  server.handleClient();
  updateSensors();
  navUpdate();
  safetyCheck();
  cloudUpdate();
}
