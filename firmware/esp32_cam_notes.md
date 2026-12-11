# ESP32-CAM Configuration & Remote Streaming Notes

The **ESP32-CAM** is an independent Wi-Fi camera module powered from its own regulated 5V rail (sharing common ground with the rover power bus).

## Local LAN Setup
1. Flash the standard ESP32 `CameraWebServer` example (AI-Thinker ESP32-CAM board).
2. Connect the ESP32-CAM to the same Wi-Fi network as the rover and operator laptop.
3. Note its IP address from the Serial Monitor (e.g. `192.168.1.55`).
4. The MJPEG stream endpoint is typically:
   `http://192.168.1.55:81/stream`

## Viewing on the Hosted HTTPS Dashboard (`https://gps-rover-dashboard.vercel.app`)
Modern browsers block `http://` video streams inside an `https://` page (**Mixed Content security restriction**).

To view the ESP32-CAM stream inside the hosted Vercel HTTPS dashboard:
- **Option A (Recommended for Remote Demo)**: Run a lightweight HTTPS tunnel on a local gateway/laptop/Raspberry Pi on the rover's Wi-Fi (e.g., `cloudflared tunnel --url http://192.168.1.55:81`) and paste the resulting `https://...trycloudflare.com/stream` URL into **Camera Monitoring -> Stream URL** or **Device Configuration**.
- **Option B (Local LAN Access)**: Open the dashboard locally over `http://localhost:<port>` on the same Wi-Fi network and enter `http://<esp32-cam-ip>:81/stream`.

Do not expose the raw ESP32-CAM HTTP server directly to the public internet via router port forwarding.
