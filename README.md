# OmniLink — Windows & Android Remote Control, Cast & Gamepad Suite

OmniLink connects your **Android phone** and **Windows PC** over **Wi-Fi / Mobile Hotspot**, **USB Cable (ADB Tunnel)**, **USB Tethering**, or **Bluetooth PAN**.

## Projects Included
- **`windows-app/`** (`OmniLink PC`) — Electron + Node.js + Win32 `SendInput` (`koffi`) desktop hub
- **`android-app/`** (`OmniLink Mobile`) — Native Kotlin Android Studio / Gradle app (compiles to `app-debug.apk`)

---

## Features
1. **Remote Desktop (AnyDesk Mode)**:
   - Low-latency live Windows screen streaming (`15–45 FPS`, `720p/1080p`, multi-monitor switching)
   - Direct Touch mode (tap, double-tap, long-press right-click, drag, pinch-to-zoom, 2-finger scroll) + Relative Cursor mode
   - Floating keyboard & shortcut toolbar (`Ctrl+C/V/Z`, `Alt+Tab`, `TaskMgr`, `Win`, `Alt+F4`, `Win+D`)
2. **Trackpad, Air Mouse & Full PC Keyboard**:
   - Multi-touch Trackpad (1-finger move/tap, 2-finger tap right-click, 2-finger scroll, double-tap drag, Left/Middle/Right hold buttons)
   - **Gyro Air Mouse** (tilt/move phone to steer the Windows cursor)
   - **Full PC Keyboard Layout** (`Esc`, `F1–F12`, `Ins/Home/PgUp/Del/End/PgDn`, Arrows, sticky `CTRL/ALT/SHIFT/WIN` modifiers, plus direct text/voice injection)
3. **Cast Phone Screen to Windows (Android → PC)**:
   - Uses Android `MediaProjection` Foreground Service to mirror your Android screen into the Windows app
   - Supports Rotate, Fullscreen, **1-click PNG Screenshot**, **1-click WebM Video Recording**, and **ADB Touch/Swipe/Back/Home/Text Control** from Windows when plugged in over USB
4. **PSP / Xbox 360 / Racing Virtual Gamepad**:
   - **Xbox 360**, **PSP Classic**, and **Gyro Racing Wheel** multi-touch layouts with haptic feedback
   - **Dual Windows Backend**:
     - **True Xbox 360 Controller (ViGEmBus)** when ViGEmBus + Python `vgamepad` are installed (guided 1-click setup inside the Windows app)
     - **Driverless Keyboard/Mouse Profiles** that work immediately with zero drivers (`PSP PPSSPP`, `PC WASD + Mouse Look`, `Racing`, plus custom inline key remapping)
5. **Files, Clipboard & System Controls**:
   - Drag-and-drop bidirectional file transfer (`Documents/OmniLink Received` on Windows, `Downloads/OmniLink` on Android)
   - Automatic bidirectional clipboard sync
   - Volume, Media Play/Pause/Prev/Next, Brightness slider, Lock PC, Sleep, Shutdown, Task Manager, Show Desktop

---

## Quick Start

### 1. Run the Windows App (`OmniLink PC`)
Double-click **`windows-app\Launch-OmniLink-PC.bat`**, or run in PowerShell:
```powershell
cd "d:\PROJECT AND RESEARCH\USING AI\OmniLink\windows-app"
npm start
```
*(If connecting over Wi-Fi/Hotspot for the first time, click **Allow Firewall :9876** in the top-right of OmniLink PC.)*

### 2. Install & Run the Android App (`OmniLink Mobile`)
Prebuilt APK location:
`android-app\app\build\outputs\apk\release\app-release.apk`

Install over USB with ADB:
```powershell
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" install -r "d:\PROJECT AND RESEARCH\USING AI\OmniLink\android-app\app\build\outputs\apk\release\app-release.apk"
```

### 3. Connect (Pick Any Media)
- **Wi-Fi / Mobile Hotspot / USB Tether / Bluetooth PAN**: Scan the QR code in `OmniLink PC`, tap the auto-discovered PC in `OmniLink Mobile`, or type the PC IP + 6-digit PIN.
- **USB Cable (Zero Wi-Fi needed)**: Enable *USB Debugging* on Android, plug in USB, wait ~3s (or click **Refresh USB (ADB)** in `OmniLink PC`), and tap **Connect via USB (ADB)** on your phone.
