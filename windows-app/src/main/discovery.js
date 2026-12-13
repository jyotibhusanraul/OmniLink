const dgram = require('dgram');
const os = require('os');
const { DEFAULT_WS_PORT, DEFAULT_DISCOVERY_PORT } = require('../shared/protocol');

const VIRTUAL_PATTERNS = [
  'vmware',
  'vmnet',
  'virtualbox',
  'vbox',
  'vethernet',
  'hyper-v',
  'wsl',
  'docker',
  'tailscale',
  'zerotier',
  'loopback',
  'npcap',
  'hamachi',
  'radmin',
  'wireguard',
  'tun',
  'tap',
];

function classifyInterface(name, ip) {
  const lower = name.toLowerCase();

  if (ip.startsWith('169.254.')) {
    return { kind: 'Link-Local', priority: 95, virtual: true };
  }
  if (VIRTUAL_PATTERNS.some((p) => lower.includes(p))) {
    return { kind: 'Virtual Adapter', priority: 90, virtual: true };
  }
  if (lower.includes('local area connection*') || ip.startsWith('192.168.137.')) {
    return { kind: 'PC Hotspot', priority: 2, virtual: false };
  }
  if (lower.includes('wi-fi') || lower.includes('wlan') || lower.includes('wireless')) {
    return { kind: 'Wi-Fi', priority: 1, virtual: false };
  }
  if (lower.includes('rndis') || lower.includes('usb') || lower.includes('android')) {
    return { kind: 'USB Tether', priority: 3, virtual: false };
  }
  if (lower.includes('bluetooth')) {
    return { kind: 'Bluetooth PAN', priority: 5, virtual: false };
  }
  if (lower.includes('ethernet')) {
    return { kind: 'Ethernet', priority: 4, virtual: false };
  }
  return { kind: 'LAN', priority: 6, virtual: false };
}

function getNetworkInterfacesInfo() {
  const ifaces = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const meta = classifyInterface(name, addr.address);
        list.push({
          name,
          kind: meta.kind,
          priority: meta.priority,
          virtual: meta.virtual,
          ip: addr.address,
          netmask: addr.netmask,
        });
      }
    }
  }
  list.sort((a, b) => a.priority - b.priority || a.ip.localeCompare(b.ip));
  return list;
}

function getPreferredConnectIps() {
  const all = getNetworkInterfacesInfo();
  const physical = all.filter((i) => !i.virtual).map((i) => i.ip);
  return physical.length > 0 ? physical : all.map((i) => i.ip);
}

function computeBroadcastIp(ip, netmask) {
  const ipParts = ip.split('.').map(Number);
  const maskParts = netmask.split('.').map(Number);
  if (ipParts.length !== 4 || maskParts.length !== 4) return '255.255.255.255';
  return ipParts.map((octet, idx) => (octet | (~maskParts[idx] & 255))).join('.');
}

class DiscoveryBeacon {
  constructor(wsPort = DEFAULT_WS_PORT, discoveryPort = DEFAULT_DISCOVERY_PORT) {
    this.wsPort = wsPort;
    this.discoveryPort = discoveryPort;
    this.socket = null;
    this.timer = null;
  }

  start() {
    this.socket = dgram.createSocket('udp4');
    this.socket.on('error', () => {});
    this.socket.bind(() => {
      try {
        this.socket.setBroadcast(true);
      } catch {
        // Ignore broadcast flag errors
      }
      this.broadcastOnce();
      this.timer = setInterval(() => this.broadcastOnce(), 1500);
    });

    this.socket.on('message', (msg, rinfo) => {
      if (msg.toString().trim() === 'OMNILINK_DISCOVER') {
        const payload = this.buildPayload();
        this.socket.send(payload, 0, payload.length, rinfo.port, rinfo.address);
      }
    });
  }

  buildPayload() {
    const interfaces = getNetworkInterfacesInfo();
    const ips = getPreferredConnectIps();
    return Buffer.from(
      JSON.stringify({
        service: 'OmniLinkPC',
        hostname: os.hostname(),
        platform: 'windows',
        wsPort: this.wsPort,
        ips,
        interfaces,
      })
    );
  }

  broadcastOnce() {
    if (!this.socket) return;
    const payload = this.buildPayload();
    const targets = new Set(['255.255.255.255']);
    for (const iface of getNetworkInterfacesInfo()) {
      if (!iface.virtual) {
        targets.add(computeBroadcastIp(iface.ip, iface.netmask));
      }
    }
    for (const target of targets) {
      try {
        this.socket.send(payload, 0, payload.length, this.discoveryPort, target);
      } catch {
        // Ignore transient interface send errors
      }
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore
      }
      this.socket = null;
    }
  }
}

module.exports = { DiscoveryBeacon, getNetworkInterfacesInfo, getPreferredConnectIps };
