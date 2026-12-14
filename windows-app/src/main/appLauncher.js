const fs = require('fs');
const path = require('path');
const { exec, spawn } = require('child_process');

const DEFAULT_APPS = [
  { id: 'explorer', name: 'File Explorer', icon: '📁', command: 'explorer.exe', favorite: true },
  { id: 'chrome', name: 'Chrome', icon: '🌐', command: 'chrome', favorite: true },
  { id: 'msedge', name: 'Edge', icon: '🧭', command: 'msedge', favorite: false },
  { id: 'code', name: 'VS Code', icon: '💻', command: 'code', favorite: true },
  { id: 'notepad', name: 'Notepad', icon: '📝', command: 'notepad.exe', favorite: false },
  { id: 'calc', name: 'Calculator', icon: '🧮', command: 'calc.exe', favorite: false },
  { id: 'cmd', name: 'Terminal', icon: '⬛', command: 'wt.exe', fallback: 'powershell.exe', favorite: true },
  { id: 'taskmgr', name: 'Task Manager', icon: '📊', command: 'taskmgr.exe', favorite: true },
  { id: 'settings', name: 'Settings', icon: '⚙️', command: 'ms-settings:', favorite: false },
  { id: 'spotify', name: 'Spotify', icon: '🎵', command: 'spotify:', favorite: true },
  { id: 'vlc', name: 'VLC Media', icon: '🎬', command: 'vlc', favorite: false },
  { id: 'steam', name: 'Steam', icon: '🎮', command: 'steam://', favorite: false },
];

class AppLauncher {
  constructor(userDataPath) {
    this.storePath = path.join(userDataPath, 'app-dock.json');
    this.apps = this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.storePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // Fallback to defaults
    }
    return JSON.parse(JSON.stringify(DEFAULT_APPS));
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      fs.writeFileSync(this.storePath, JSON.stringify(this.apps, null, 2));
    } catch {
      // Ignore
    }
  }

  getApps() {
    return this.apps;
  }

  addApp({ name, icon, command, favorite = false }) {
    if (!name || !command) return null;
    const item = {
      id: `custom_${Date.now()}`,
      name: String(name).trim().slice(0, 32),
      icon: (icon || '🚀').trim(),
      command: String(command).trim(),
      favorite: Boolean(favorite),
    };
    this.apps.push(item);
    this.save();
    return item;
  }

  toggleFavorite(id) {
    const item = this.apps.find((a) => a.id === id);
    if (!item) return this.apps;
    item.favorite = !item.favorite;
    this.save();
    return this.apps;
  }

  removeApp(id) {
    this.apps = this.apps.filter((a) => a.id !== id);
    this.save();
    return this.apps;
  }

  resetDefaults() {
    this.apps = JSON.parse(JSON.stringify(DEFAULT_APPS));
    this.save();
    return this.apps;
  }

  launch(idOrCommand) {
    const appItem = this.apps.find((a) => a.id === idOrCommand);
    const cmd = appItem ? appItem.command : String(idOrCommand || '').trim();
    if (!cmd) return false;

    // Protocol URIs (ms-settings:, steam://, https://) or local files
    if (/^[a-zA-Z0-9+-]+:/.test(cmd) && !/^[a-zA-Z]:\\/.test(cmd)) {
      exec(`start "" "${cmd.replace(/"/g, '')}"`, { windowsHide: true }, () => {});
      return true;
    }

    // Direct executable/file path
    if (fs.existsSync(cmd)) {
      if (cmd.toLowerCase().endsWith('.exe')) {
        const child = spawn(cmd, [], { detached: true, stdio: 'ignore', windowsHide: false });
        child.unref();
      } else {
        exec(`start "" "${cmd.replace(/"/g, '')}"`, { windowsHide: true }, () => {});
      }
      return true;
    }

    // Shell command / PATH app
    exec(`start "" "${cmd.replace(/"/g, '')}"`, { windowsHide: true }, (err) => {
      if (err && appItem && appItem.fallback) {
        exec(`start "" "${appItem.fallback}"`, { windowsHide: true }, () => {});
      }
    });
    return true;
  }
}

module.exports = { AppLauncher, DEFAULT_APPS };
