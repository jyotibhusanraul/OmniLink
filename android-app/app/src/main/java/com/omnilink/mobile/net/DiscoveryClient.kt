package com.omnilink.mobile.net

import android.content.Context
import android.net.wifi.WifiManager
import kotlinx.coroutines.*
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress

data class DiscoveredHost(
    val hostname: String,
    val ips: List<String>,
    val port: Int,
    val lastSeenMs: Long
)

class DiscoveryClient(private val context: Context) {
    private var job: Job? = null
    private var socket: DatagramSocket? = null
    private var multicastLock: WifiManager.MulticastLock? = null
    private val hosts = linkedMapOf<String, DiscoveredHost>()

    fun start(onUpdate: (List<DiscoveredHost>) -> Unit) {
        stop()
        try {
            val wm = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            multicastLock = wm?.createMulticastLock("OmniLinkDiscovery")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) {
        }

        job = CoroutineScope(Dispatchers.IO).launch {
            try {
                val sock = DatagramSocket(null).apply {
                    reuseAddress = true
                    broadcast = true
                    soTimeout = 1200
                    bind(InetSocketAddress(OmniLinkProtocol.DEFAULT_DISCOVERY_PORT))
                }
                socket = sock

                // Send active probe too
                launch {
                    val probe = "OMNILINK_DISCOVER".toByteArray()
                    while (isActive) {
                        try {
                            sock.send(
                                DatagramPacket(
                                    probe,
                                    probe.size,
                                    InetAddress.getByName("255.255.255.255"),
                                    OmniLinkProtocol.DEFAULT_DISCOVERY_PORT
                                )
                            )
                        } catch (_: Exception) {
                        }
                        delay(2000)
                    }
                }

                val buf = ByteArray(4096)
                while (isActive) {
                    try {
                        val pkt = DatagramPacket(buf, buf.size)
                        sock.receive(pkt)
                        val jsonStr = String(pkt.data, 0, pkt.length, Charsets.UTF_8)
                        val obj = JSONObject(jsonStr)
                        if (obj.optString("service") == "OmniLinkPC") {
                            val hostname = obj.optString("hostname", pkt.address.hostAddress ?: "Windows PC")
                            val port = obj.optInt("wsPort", OmniLinkProtocol.DEFAULT_WS_PORT)
                            val ipArr = obj.optJSONArray("ips")
                            val ips = mutableListOf<String>()
                            if (ipArr != null) {
                                for (i in 0 until ipArr.length()) {
                                    ips.add(ipArr.optString(i))
                                }
                            }
                            pkt.address.hostAddress?.let { senderIp ->
                                if (!ips.contains(senderIp)) ips.add(0, senderIp)
                            }
                            synchronized(hosts) {
                                hosts[hostname] = DiscoveredHost(hostname, ips, port, System.currentTimeMillis())
                                val now = System.currentTimeMillis()
                                hosts.entries.removeIf { now - it.value.lastSeenMs > 8000 }
                                onUpdate(hosts.values.toList())
                            }
                        }
                    } catch (_: Exception) {
                        val now = System.currentTimeMillis()
                        var changed = false
                        synchronized(hosts) {
                            changed = hosts.entries.removeIf { now - it.value.lastSeenMs > 8000 }
                            if (changed) onUpdate(hosts.values.toList())
                        }
                    }
                }
            } catch (_: Exception) {
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
        try {
            socket?.close()
        } catch (_: Exception) {
        }
        socket = null
        try {
            if (multicastLock?.isHeld == true) multicastLock?.release()
        } catch (_: Exception) {
        }
        multicastLock = null
    }
}
