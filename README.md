# GPS Controlled Environment Monitoring Robot - Dashboard

Files: index.html, style.css, script.js (no build step).

## Run locally (VS Code)
Install the "Live Server" extension, right-click index.html, then "Open with Live Server".

## Switch to real data
In script.js edit CONFIG: mode:'http' and url:'<your endpoint>'.
Endpoint must return JSON: {"t":"10:30:05","temp":28.5,"hum":62,"gas":120,"lux":430,"aqi":75,"lat":17.4412,"lon":78.3910}

## Publish on GitHub Pages
git init && git add . && git commit -m "Dashboard"
git branch -M main
git remote add origin https://github.com/<user>/<repo>.git
git push -u origin main
Then Repo > Settings > Pages > Deploy from branch > main / root.
Link: https://<user>.github.io/<repo>/

## Map (free, no API key)
- Map tiles: OpenStreetMap via Leaflet. Route: OSRM public demo server. Place search: Nominatim.
- Click "Set start" or "Set end", then click the map (or search a place). The route and distance update automatically.
- Start and end points are remembered in the browser. If CONFIG.destUrl is set (http mode), the points are POSTed there as {"start":[lat,lon],"end":[lat,lon]} so the robot can navigate.
- Public OSM/OSRM/Nominatim servers are for light use. For heavy use, get a free key from a provider such as MapTiler or Geoapify.

## 3D rover model
rover3d.js builds the rotating rover from simple Three.js shapes (no model file). Drag to rotate/tilt, double-click to reset. To use your own model later, load a .glb with GLTFLoader and add it to the "rover" group.

## Area survey
Draw area > click the corners on the map > Finish area > set Lane gap > Start survey.
The rover drives the area in east-west lanes, collects a sample every update (dots on the map, coloured by gas level), then returns to the start point.
Pop-up notifications: reached the area, survey complete, back at the start, and a final summary (samples, averages, time).
With CONFIG.mode='http' and CONFIG.destUrl set, the mission is POSTed as {"mode":"survey","start":[lat,lon],"area":[...corners],"laneGap":15,"path":[[lat,lon],...]}.
The dashboard detects progress from the robot's GPS position (within ~15 m of each waypoint).


## Dashboard additions (v2)
- Manual control now uses a two-axis joystick with proportional differential-drive output, adjustable speed, motor percentages, direction display, and emergency stop.
- Simulation mode updates the control UI locally. For hardware mode, configure `CONFIG.commandUrl` in `script.js`; the endpoint receives JSON commands with `mode`, `left`, `right`, `speed`, and `stop`.
- The intelligent analysis panel currently provides transparent threshold-based demo screening. It is deliberately labelled as not trained ML. Collect real labelled sensor data, train and validate a model, then connect its inference endpoint before describing its outputs as ML predictions.
- Hardware safety: implement a watchdog/dead-man timeout on the rover controller so motors stop if joystick commands stop arriving or Wi-Fi is lost. The dashboard emergency-stop button is not a substitute for a physical power cutoff.

## Sensor self-test (dummy now, real kit later)
Card 9 runs checks on every sensor/module: presence, valid range, stuck or noisy values, GPS fix, Wi-Fi strength, controller heartbeat, battery level, motor acknowledgements and camera.
- Dummy mode (default) uses simulated readings. "Simulate fault" lets you prove that failures are detected.
- Switch to Live mode when the kit is ready (or set DRIVER.mode='live' in selftest.js). Only the DRIVER object in selftest.js talks to hardware; the checks stay the same.
- Live mode reads the packets arriving at the dashboard (CONFIG.mode='http'). Each packet must contain:
  temp (C), hum (%), gas (ppm), aqi, lux, lat, lon, sat (satellites), dist (cm), rssi (dBm), vbat (V), hb (counter that increases every packet).
- Motor test POSTs {"cmd":"forward|backward|left|right","test":true,"ms":300} to CONFIG.commandUrl and expects an HTTP 200 reply within 1.5 s. It moves the wheels, so lift the rover first.

## Temporary sensor test page
Open the dashboard (index.html), then click "Test page" in the header (or open test.html in a second tab; use Live Server or GitHub Pages so both tabs share the same origin).
Turn on "Use these values on the dashboard" and move the sliders, type numbers, or use a preset (Gas leak, Too hot ...).
Charts, history tables, safety alerts and the ML card use those numbers. Closing the test page switches manual mode off again.
To remove it later: delete test.html and testlink.js, and remove the testlink.js <script> tag in index.html.

## History tables
Cards 1, 4 and 5 each keep a live history (last 60 rows shown, up to 5000 kept) with Download CSV and Clear.
