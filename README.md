# OmniLink — Windows & Android Remote Access, Cast, Audio & Gamepad Suite

OmniLink connects your **Android phone** and **Windows PC** over **Wi-Fi / Mobile Hotspot**, **USB Cable (ADB Tunnel)**, **USB Tethering**, or **Bluetooth PAN**.

## Repository Layout
- **`windows-app/`** (`OmniLink PC`) — Electron + Node.js + Win32 `SendInput` (`koffi`) host hub
- **`android-app/`** (`OmniLink Mobile`) — Native Kotlin Android Gradle project
- **`releases/`** — Ready-to-install signed Android APK (`OmniLink-Mobile-v1.1.2.apk`)

---

## Features
1. **Remote Desktop (AnyDesk Mode)**:
   - Low-latency live desktop streaming (`15–45 FPS`, multi-monitor DPI-calibrated touch & cursor)
   - Draggable dual-zone `[⋮⋮ | ⚙]` radial menu (edge-aware 360° clockwise animation)
   - Safe-fit taskbar clearance, pinch-to-zoom, 2-finger scroll, PC audio playback
2. **Mouse Trackpad, Air Mouse & Futuristic Glass Keyboard**:
   - Dedicated Mouse page with raised thumb click buttons and sensitivity calibration
   - Full-screen translucent Glass Keyboard with real multi-touch key holding (`Win + E`, `Ctrl + C`, `Alt + Tab`) + Mouse-over-Keyboard drag
   - Dedicated Air Mouse page (gyroscope with accelerometer tilt fallback)
3. **Cast Phone Screen to Windows (Android → PC)**:
   - Instant casting from Android with PNG Screenshot, WebM Video Recording, and PC-controlled sound routing (`Phone`, `Windows Device`, `Attached Bluetooth Devices`)
   - Control the casted phone from PC via USB or Wireless ADB
4. **Phone Mic → Windows Stereo Speakers / Bluetooth & Virtual Mic**:
   - Stream your phone mic in 44.1 kHz stereo to PC/Bluetooth speakers or into `VB-Audio Virtual Cable` as a Windows Microphone
5. **PSP / Xbox 360 / DualShock 4 / Racing Virtual Gamepad**:
   - Ultra-low-latency 12-byte binary protocol (`120 Hz` sticks, instant buttons)
   - True Xbox 360 & Sony DualShock 4 via `ViGEmBus`, plus instant driverless Keyboard/Mouse profiles (`PPSSPP`, `WASD + Mouse`, `Racing`, custom key remapping)
6. **PC Stream Deck, File Transfer & Clipboard Sync**:
   - Visual Stream Deck with pinned ★ Favorite PC apps, custom `.exe`/URL launcher, bidirectional file transfer, and system power/media controls
   - Built-in PC-to-Phone APK self-updater (`http://<PC-IP>:9876/update`)

---

## Quick Start (After Downloading or Cloning)

### 1. Start the Windows App (`OmniLink PC`)
**Prerequisites**: [Node.js](https://nodejs.org/) (v18+ LTS).
- **Easiest**: Double-click **`windows-app\Launch-OmniLink-PC.bat`** (automatically installs dependencies on first run and starts OmniLink PC), **or** run from the `OmniLink` root folder:
```powershell
npm run setup
npm start
```
*(If connecting over Wi-Fi/Hotspot for the first time, click **Allow Firewall (:9876 & :9877)** inside OmniLink PC.)*

### 2. Install the Android App (`OmniLink Mobile`)
- **Direct APK**: Copy and install [`releases/OmniLink-Mobile-v1.1.2.apk`](releases/OmniLink-Mobile-v1.1.2.apk) on your Android phone, **or** open `http://<YOUR_PC_IP>:9876/update` on your phone browser once OmniLink PC is running.
- **Or install via ADB**:
```powershell
adb install -r releases/OmniLink-Mobile-v1.1.2.apk
```
- **Or build Android from source**:
```powershell
cd android-app
./gradlew assembleRelease
```

### 3. Connect
- **Wi-Fi / Hotspot**: Scan the QR code shown in OmniLink PC, tap the auto-discovered PC, or enter PC IP + 6-digit PIN.
- **USB Cable (No Wi-Fi needed)**: Enable *USB Debugging* on Android, plug in USB, click **Refresh USB (ADB)** in OmniLink PC, and tap **USB (ADB)** on your phone.
