package app.airhand.android.core

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import android.util.Log
import java.io.BufferedInputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * 免 Root Android USB-OTG 外设共享引擎：
 * 1) [OtgSerialBridge]：内置 CDC-ACM / CH340 / CH341 / CP210x / FTDI / PL2303 非 Root 串口驱动 + RFC 2217 / Raw TCP 服务，
 *    完整支持动态切换波特率与 DTR/RTS 引脚控制（ESP32 / STM32 / Arduino / Pico 自动进 Bootloader 烧录，电脑端零驱动直连）；
 * 2) [OtgUsbIpServer]：内置标准 USB/IP v1.1.1 协议服务（OP_REQ_DEVLIST / OP_REQ_IMPORT / CMD_SUBMIT EP0 + Bulk/Interrupt），
 *    可将 ST-LINK / J-Link / CMSIS-DAP / DFU / U 盘等任意 OTG 外设通过云枢端到端隧道直接挂载到远端 Windows（usbip-win2）或 Linux。
 */
object OtgUsbBridge {
    private const val TAG = "OtgUsbBridge"
    private const val ACTION_USB_PERM = "app.airhand.android.USB_OTG_PERMISSION"

    enum class SerialChip(val displayName: String) {
        CDC_ACM("CDC-ACM (ESP32/STM32/Pico)"),
        CH340("CH340/CH341"),
        CP210X("CP210x"),
        FTDI("FTDI FT232"),
        PL2303("PL2303"),
    }

    data class OtgDeviceItem(
        val deviceId: Int,
        val deviceName: String,
        val busid: String,
        val vid: Int,
        val pid: Int,
        val title: String,
        val chip: SerialChip?,
        val kind: String,
        val hasPermission: Boolean,
        val raw: UsbDevice,
    ) {
        val vidPidHex: String get() = "%04x:%04x".format(vid, pid)
    }

    interface ActiveBridge {
        val localPort: Int
        val mode: String
        val busid: String
        val title: String
        fun stop()
    }

    private val activeBridges = ConcurrentHashMap<Int, ActiveBridge>()

    fun activeForRule(ruleId: Int): ActiveBridge? = activeBridges[ruleId]

    fun registerBridge(ruleId: Int, bridge: ActiveBridge) {
        activeBridges.put(ruleId, bridge)?.stop()
    }

    fun stopBridge(ruleId: Int) {
        activeBridges.remove(ruleId)?.stop()
    }

    fun stopAll() {
        val all = activeBridges.values.toList()
        activeBridges.clear()
        all.forEach { runCatching { it.stop() } }
    }

    /** 枚举当前通过 OTG 接入手机/平板的 USB 外设 */
    fun listOtgDevices(context: Context): List<OtgDeviceItem> {
        val mgr = context.getSystemService(Context.USB_SERVICE) as? UsbManager ?: return emptyList()
        return mgr.deviceList.values.sortedBy { it.deviceId }.mapIndexed { idx, dev ->
            val chip = detectSerialChip(dev)
            val kind = classifyKind(dev, chip)
            val prod = runCatching { dev.productName }.getOrNull()?.trim().orEmpty()
            val mfg = runCatching { dev.manufacturerName }.getOrNull()?.trim().orEmpty()
            val fallback = chip?.displayName ?: "USB %04x:%04x".format(dev.vendorId, dev.productId)
            val title = when {
                prod.isNotEmpty() && mfg.isNotEmpty() && !prod.contains(mfg, ignoreCase = true) -> "$mfg $prod"
                prod.isNotEmpty() -> prod
                else -> fallback
            }
            OtgDeviceItem(
                deviceId = dev.deviceId,
                deviceName = dev.deviceName,
                busid = "1-${idx + 1}",
                vid = dev.vendorId,
                pid = dev.productId,
                title = title,
                chip = chip,
                kind = kind,
                hasPermission = mgr.hasPermission(dev),
                raw = dev,
            )
        }
    }

    /** 申请非 Root Android USB-OTG 设备访问权限（弹出系统标准授权框） */
    fun requestPermission(context: Context, device: UsbDevice, onResult: (Boolean) -> Unit) {
        val mgr = context.getSystemService(Context.USB_SERVICE) as? UsbManager
        if (mgr == null) {
            onResult(false)
            return
        }
        if (mgr.hasPermission(device)) {
            onResult(true)
            return
        }
        val appCtx = context.applicationContext
        val action = "$ACTION_USB_PERM.${device.deviceId}.${System.nanoTime()}"
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                if (intent?.action != action) return
                runCatching { appCtx.unregisterReceiver(this) }
                val granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false) ||
                    mgr.hasPermission(device)
                onResult(granted)
            }
        }
        val filter = IntentFilter(action)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            appCtx.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            appCtx.registerReceiver(receiver, filter)
        }
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val pi = PendingIntent.getBroadcast(appCtx, device.deviceId, Intent(action).setPackage(appCtx.packageName), flags)
        mgr.requestPermission(device, pi)
    }

    fun startSerialBridge(context: Context, item: OtgDeviceItem, initialBaud: Int = 115200): ActiveBridge {
        val mgr = context.getSystemService(Context.USB_SERVICE) as? UsbManager
            ?: error("USB Host service unavailable")
        val chip = item.chip ?: SerialChip.CDC_ACM
        return OtgSerialBridge(mgr, item.raw, chip, item.busid, item.title, initialBaud).also { it.start() }
    }

    fun startUsbIpServer(context: Context, item: OtgDeviceItem): ActiveBridge {
        val mgr = context.getSystemService(Context.USB_SERVICE) as? UsbManager
            ?: error("USB Host service unavailable")
        return OtgUsbIpServer(mgr, item.raw, item.busid, item.title).also { it.start() }
    }

    private fun detectSerialChip(dev: UsbDevice): SerialChip? {
        when (dev.vendorId) {
            0x1A86 -> if (dev.productId in setOf(0x7523, 0x5523, 0x7522, 0x55D4, 0x55D3)) return SerialChip.CH340
            0x10C4 -> if (dev.productId in setOf(0xEA60, 0xEA61, 0xEA63, 0xEA70, 0xEA71)) return SerialChip.CP210X
            0x0403 -> return SerialChip.FTDI
            0x067B -> if (dev.productId in setOf(0x2303, 0x23A3, 0x23B3, 0x23C3, 0x23D3)) return SerialChip.PL2303
            0x303A, 0x2E8A, 0x2341, 0x2A03 -> return SerialChip.CDC_ACM
        }
        if (dev.deviceClass == UsbConstants.USB_CLASS_COMM) return SerialChip.CDC_ACM
        for (i in 0 until dev.interfaceCount) {
            val intf = dev.getInterface(i)
            if (intf.interfaceClass == UsbConstants.USB_CLASS_COMM || intf.interfaceClass == UsbConstants.USB_CLASS_CDC_DATA) {
                return SerialChip.CDC_ACM
            }
        }
        return null
    }

    private fun classifyKind(dev: UsbDevice, chip: SerialChip?): String {
        val vid = dev.vendorId
        if (vid in setOf(0x0483, 0x1366, 0x0D28, 0xC251)) return "debugger"
        if (chip != null) return "serial"
        for (i in 0 until dev.interfaceCount) {
            val intf = dev.getInterface(i)
            if (intf.interfaceClass == UsbConstants.USB_CLASS_MASS_STORAGE) return "storage"
            if (intf.interfaceClass == UsbConstants.USB_CLASS_VENDOR_SPEC && intf.interfaceSubclass == 0x42) return "adb"
        }
        return "usb"
    }

    // ───────────────────────── Engine A: 非 Root OTG 串口 + RFC 2217 桥接 ─────────────────────────

    private class OtgSerialBridge(
        private val usbManager: UsbManager,
        private val device: UsbDevice,
        private val chip: SerialChip,
        override val busid: String,
        override val title: String,
        private val initialBaud: Int,
    ) : ActiveBridge {
        override val mode = "serial"
        override var localPort: Int = 0
            private set

        private val running = AtomicBoolean(false)
        private var serverSocket: ServerSocket? = null

        fun start() {
            val ss = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
            ss.soTimeout = 500
            serverSocket = ss
            localPort = ss.localPort
            running.set(true)
            thread(name = "yunshu-otg-ser-$localPort", isDaemon = true) {
                Log.i(TAG, "OTG serial RFC2217 bridge listening on 127.0.0.1:$localPort ($chip)")
                while (running.get()) {
                    val client = try {
                        ss.accept()
                    } catch (_: SocketTimeoutException) {
                        continue
                    } catch (_: Exception) {
                        break
                    }
                    serveClient(client)
                }
                runCatching { ss.close() }
            }
        }

        override fun stop() {
            running.set(false)
            runCatching { serverSocket?.close() }
        }

        private fun serveClient(socket: Socket) {
            socket.tcpNoDelay = true
            socket.soTimeout = 25
            val conn = usbManager.openDevice(device)
            if (conn == null) {
                runCatching { socket.close() }
                return
            }
            val claimed = mutableListOf<UsbInterface>()
            try {
                var epIn: UsbEndpoint? = null
                var epOut: UsbEndpoint? = null
                var ctrlIntfIndex = 0
                for (i in 0 until device.interfaceCount) {
                    val intf = device.getInterface(i)
                    if (conn.claimInterface(intf, true)) {
                        claimed.add(intf)
                    }
                    if (intf.interfaceClass == UsbConstants.USB_CLASS_COMM) {
                        ctrlIntfIndex = intf.id
                    }
                    for (e in 0 until intf.endpointCount) {
                        val ep = intf.getEndpoint(e)
                        if (ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK) {
                            if (ep.direction == UsbConstants.USB_DIR_IN && epIn == null) epIn = ep
                            if (ep.direction == UsbConstants.USB_DIR_OUT && epOut == null) epOut = ep
                        }
                    }
                }
                if (epIn == null || epOut == null) {
                    Log.w(TAG, "No bulk IN/OUT endpoints on ${device.deviceName}")
                    return
                }

                var baud = initialBaud
                var dataBits = 8
                var parity = 1 // 1=None, 2=Odd, 3=Even
                var stopBits = 1 // 1=1, 2=2, 3=1.5
                var dtr = true
                var rts = true
                initChip(conn, ctrlIntfIndex, baud, dataBits, parity, stopBits, dtr, rts)

                val inStream = socket.getInputStream()
                val outStream = socket.getOutputStream()
                val parser = MiniRfc2217(initialBaud)
                val tcpBuf = ByteArray(4096)
                val usbBuf = ByteArray(maxOf(512, epIn.maxPacketSize * 4))

                while (running.get() && !socket.isClosed) {
                    // 1) TCP -> USB
                    val readLen = try {
                        inStream.read(tcpBuf)
                    } catch (_: SocketTimeoutException) {
                        0
                    } catch (_: Exception) {
                        -1
                    }
                    if (readLen < 0) break
                    if (readLen > 0) {
                        val res = parser.feed(tcpBuf, readLen)
                        if (res.replies.isNotEmpty()) {
                            outStream.write(res.replies)
                            outStream.flush()
                        }
                        var dirtyLine = false
                        var dirtyModem = false
                        for (ev in res.events) {
                            when (ev) {
                                is MiniRfc2217.Ev.Data -> {
                                    var off = 0
                                    while (off < ev.bytes.size && running.get()) {
                                        val chunk = minOf(ev.bytes.size - off, 1024)
                                        val slice = if (off == 0 && chunk == ev.bytes.size) {
                                            ev.bytes
                                        } else {
                                            ev.bytes.copyOfRange(off, off + chunk)
                                        }
                                        val sent = conn.bulkTransfer(epOut, slice, slice.size, 500)
                                        if (sent <= 0) break
                                        off += sent
                                    }
                                }
                                is MiniRfc2217.Ev.Baud -> { baud = ev.v; dirtyLine = true }
                                is MiniRfc2217.Ev.DataBits -> { dataBits = ev.v; dirtyLine = true }
                                is MiniRfc2217.Ev.Parity -> { parity = ev.v; dirtyLine = true }
                                is MiniRfc2217.Ev.StopBits -> { stopBits = ev.v; dirtyLine = true }
                                is MiniRfc2217.Ev.Dtr -> { dtr = ev.v; dirtyModem = true }
                                is MiniRfc2217.Ev.Rts -> { rts = ev.v; dirtyModem = true }
                            }
                        }
                        if (dirtyLine) applyLineCoding(conn, ctrlIntfIndex, baud, dataBits, parity, stopBits)
                        if (dirtyModem) applyModemLines(conn, ctrlIntfIndex, dtr, rts)
                    }

                    // 2) USB -> TCP
                    val uLen = conn.bulkTransfer(epIn, usbBuf, usbBuf.size, 15)
                    if (uLen > 0) {
                        val payload = if (chip == SerialChip.FTDI) {
                            stripFtdiStatusHeaders(usbBuf, uLen, epIn.maxPacketSize.coerceAtLeast(64))
                        } else {
                            usbBuf.copyOf(uLen)
                        }
                        if (payload.isNotEmpty()) {
                            val wire = parser.encodeOutgoing(payload)
                            outStream.write(wire)
                            outStream.flush()
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "OTG serial session ended: ${e.message}")
            } finally {
                claimed.forEach { runCatching { conn.releaseInterface(it) } }
                runCatching { conn.close() }
                runCatching { socket.close() }
            }
        }

        private fun stripFtdiStatusHeaders(buf: ByteArray, len: Int, pktSize: Int): ByteArray {
            val out = ByteArray(len)
            var outPos = 0
            var pos = 0
            while (pos < len) {
                val end = minOf(pos + pktSize, len)
                if (end - pos > 2) {
                    val dataLen = end - pos - 2
                    System.arraycopy(buf, pos + 2, out, outPos, dataLen)
                    outPos += dataLen
                }
                pos = end
            }
            return out.copyOf(outPos)
        }

        private fun initChip(
            conn: UsbDeviceConnection,
            intf: Int,
            baud: Int,
            dataBits: Int,
            parity: Int,
            stopBits: Int,
            dtr: Boolean,
            rts: Boolean,
        ) {
            when (chip) {
                SerialChip.CH340 -> {
                    conn.controlTransfer(0x40, 0xA1, 0, 0, null, 0, 500)
                    conn.controlTransfer(0x40, 0x9A, 0x2518, 0x00C3, null, 0, 500)
                }
                SerialChip.CP210X -> {
                    conn.controlTransfer(0x41, 0x00, 0x0001, intf, null, 0, 500)
                }
                SerialChip.FTDI -> {
                    conn.controlTransfer(0x40, 0x00, 0x0000, 0, null, 0, 500)
                }
                SerialChip.CDC_ACM, SerialChip.PL2303 -> {}
            }
            applyLineCoding(conn, intf, baud, dataBits, parity, stopBits)
            applyModemLines(conn, intf, dtr, rts)
        }

        private fun applyLineCoding(
            conn: UsbDeviceConnection,
            intf: Int,
            baud: Int,
            dataBits: Int,
            parity: Int,
            stopBits: Int,
        ) {
            when (chip) {
                SerialChip.CDC_ACM, SerialChip.PL2303 -> {
                    val msg = ByteArray(7)
                    msg[0] = (baud and 0xFF).toByte()
                    msg[1] = ((baud shr 8) and 0xFF).toByte()
                    msg[2] = ((baud shr 16) and 0xFF).toByte()
                    msg[3] = ((baud shr 24) and 0xFF).toByte()
                    msg[4] = when (stopBits) { 3 -> 1; 2 -> 2; else -> 0 }.toByte()
                    msg[5] = when (parity) { 2 -> 1; 3 -> 2; 4 -> 3; 5 -> 4; else -> 0 }.toByte()
                    msg[6] = dataBits.coerceIn(5, 8).toByte()
                    conn.controlTransfer(0x21, 0x20, 0, intf, msg, msg.size, 500)
                }
                SerialChip.CH340 -> {
                    var factor = (1532620800L / baud.coerceAtLeast(300))
                    var divisor = 3
                    while (factor > 0xFFF0 && divisor > 0) {
                        factor = factor shr 3
                        divisor--
                    }
                    factor = 0x10000L - factor
                    val a = ((factor and 0xFF00L) or divisor.toLong()).toInt() or 0x80
                    val b = (factor and 0xFFL).toInt()
                    conn.controlTransfer(0x40, 0x9A, 0x1312, a, null, 0, 500)
                    conn.controlTransfer(0x40, 0x9A, 0x0F2C, b, null, 0, 500)
                }
                SerialChip.CP210X -> {
                    val bArr = ByteArray(4)
                    bArr[0] = (baud and 0xFF).toByte()
                    bArr[1] = ((baud shr 8) and 0xFF).toByte()
                    bArr[2] = ((baud shr 16) and 0xFF).toByte()
                    bArr[3] = ((baud shr 24) and 0xFF).toByte()
                    conn.controlTransfer(0x41, 0x1E, 0, intf, bArr, 4, 500)
                    val lcr = ((dataBits.coerceIn(5, 8)) shl 8) or
                        (when (parity) { 2 -> 0x10; 3 -> 0x20; else -> 0 }) or
                        (when (stopBits) { 2 -> 2; 3 -> 1; else -> 0 })
                    conn.controlTransfer(0x41, 0x03, lcr, intf, null, 0, 500)
                }
                SerialChip.FTDI -> {
                    val div = (3000000 / baud.coerceAtLeast(300)).coerceAtLeast(1)
                    conn.controlTransfer(0x40, 0x03, div and 0xFFFF, 0, null, 0, 500)
                    val cfg = dataBits.coerceIn(5, 8) or
                        (when (parity) { 2 -> 0x100; 3 -> 0x200; else -> 0 }) or
                        (when (stopBits) { 2 -> 0x1000; else -> 0 })
                    conn.controlTransfer(0x40, 0x04, cfg, 0, null, 0, 500)
                }
            }
        }

        private fun applyModemLines(conn: UsbDeviceConnection, intf: Int, dtr: Boolean, rts: Boolean) {
            when (chip) {
                SerialChip.CDC_ACM, SerialChip.PL2303 -> {
                    val bits = (if (dtr) 1 else 0) or (if (rts) 2 else 0)
                    conn.controlTransfer(0x21, 0x22, bits, intf, null, 0, 500)
                }
                SerialChip.CH340 -> {
                    val bits = (if (dtr) 0x20 else 0) or (if (rts) 0x40 else 0)
                    conn.controlTransfer(0x40, 0xA4, bits.inv() and 0xFF, 0, null, 0, 500)
                }
                SerialChip.CP210X -> {
                    val v = (if (dtr) 0x0101 else 0x0100) or (if (rts) 0x0202 else 0x0200)
                    conn.controlTransfer(0x41, 0x07, v, intf, null, 0, 500)
                }
                SerialChip.FTDI -> {
                    val v = (if (dtr) 0x0101 else 0x0100) or (if (rts) 0x0202 else 0x0200)
                    conn.controlTransfer(0x40, 0x01, v, 0, null, 0, 500)
                }
            }
        }
    }

    /** 轻量 RFC 2217 + Raw TCP 自动识别解析器（支持波特率 / 数据位 / 校验 / 停止位 / DTR / RTS） */
    private class MiniRfc2217(initialBaud: Int) {
        sealed interface Ev {
            data class Data(val bytes: ByteArray) : Ev
            data class Baud(val v: Int) : Ev
            data class DataBits(val v: Int) : Ev
            data class Parity(val v: Int) : Ev
            data class StopBits(val v: Int) : Ev
            data class Dtr(val v: Boolean) : Ev
            data class Rts(val v: Boolean) : Ev
        }

        data class FeedResult(val events: List<Ev>, val replies: ByteArray)

        private var active = false
        private var state = 0 // 0=normal, 1=iac, 2=neg, 3=sbOpt, 4=sbData, 5=sbIac
        private var negCmd = 0
        private var sbOpt = 0
        private val sb = java.io.ByteArrayOutputStream()
        private var baud = initialBaud
        private var dataBits = 8
        private var parity = 1
        private var stopBits = 1
        private var dtr = true
        private var rts = true

        fun feed(buf: ByteArray, len: Int): FeedResult {
            val events = mutableListOf<Ev>()
            val replies = java.io.ByteArrayOutputStream()
            val data = java.io.ByteArrayOutputStream()
            for (i in 0 until len) {
                val b = buf[i].toInt() and 0xFF
                when (state) {
                    0 -> if (b == 255) state = 1 else data.write(b)
                    1 -> when (b) {
                        255 -> { data.write(255); state = 0 }
                        251, 252, 253, 254 -> { negCmd = b; state = 2 }
                        250 -> state = 3
                        else -> {
                            if (!active) { data.write(255); data.write(b) }
                            state = 0
                        }
                    }
                    2 -> {
                        if (b == 44 || b == 0 || b == 3) {
                            active = true
                            val ans = if (negCmd == 253) 251 else if (negCmd == 251) 253 else 0
                            if (ans != 0) { replies.write(255); replies.write(ans); replies.write(b) }
                        } else if (!active) {
                            data.write(255); data.write(negCmd); data.write(b)
                        }
                        state = 0
                    }
                    3 -> { sbOpt = b; sb.reset(); state = 4 }
                    4 -> if (b == 255) state = 5 else if (sb.size() < 128) sb.write(b)
                    5 -> if (b == 255) {
                        if (sb.size() < 128) sb.write(255)
                        state = 4
                    } else if (b == 240) {
                        if (sbOpt == 44) {
                            active = true
                            if (data.size() > 0) {
                                events.add(Ev.Data(data.toByteArray()))
                                data.reset()
                            }
                            handleSb(sb.toByteArray(), events, replies)
                        }
                        sb.reset()
                        state = 0
                    } else {
                        sb.reset()
                        state = 0
                    }
                }
            }
            if (data.size() > 0) events.add(Ev.Data(data.toByteArray()))
            return FeedResult(events, replies.toByteArray())
        }

        fun encodeOutgoing(raw: ByteArray): ByteArray {
            if (!active || raw.none { it == (-1).toByte() }) return raw
            val out = java.io.ByteArrayOutputStream(raw.size + 8)
            for (b in raw) {
                out.write(b.toInt() and 0xFF)
                if (b == (-1).toByte()) out.write(255)
            }
            return out.toByteArray()
        }

        private fun pushReply(replies: java.io.ByteArrayOutputStream, code: Int, payload: ByteArray) {
            replies.write(255); replies.write(250); replies.write(44); replies.write(code)
            for (b in payload) {
                val v = b.toInt() and 0xFF
                replies.write(v)
                if (v == 255) replies.write(255)
            }
            replies.write(255); replies.write(240)
        }

        private fun handleSb(payload: ByteArray, events: MutableList<Ev>, replies: java.io.ByteArrayOutputStream) {
            if (payload.isEmpty()) return
            val cmd = payload[0].toInt() and 0xFF
            when (cmd) {
                1 -> { // SET-BAUDRATE
                    if (payload.size >= 5) {
                        val r = ((payload[1].toInt() and 0xFF) shl 24) or
                            ((payload[2].toInt() and 0xFF) shl 16) or
                            ((payload[3].toInt() and 0xFF) shl 8) or
                            (payload[4].toInt() and 0xFF)
                        if (r > 0) {
                            baud = r
                            events.add(Ev.Baud(r))
                        }
                    }
                    pushReply(replies, 101, byteArrayOf((baud ushr 24).toByte(), (baud ushr 16).toByte(), (baud ushr 8).toByte(), baud.toByte()))
                }
                2 -> {
                    val v = payload.getOrNull(1)?.toInt()?.and(0xFF) ?: 0
                    if (v in 5..8) { dataBits = v; events.add(Ev.DataBits(v)) }
                    pushReply(replies, 102, byteArrayOf(dataBits.toByte()))
                }
                3 -> {
                    val v = payload.getOrNull(1)?.toInt()?.and(0xFF) ?: 0
                    if (v in 1..5) { parity = v; events.add(Ev.Parity(v)) }
                    pushReply(replies, 103, byteArrayOf(parity.toByte()))
                }
                4 -> {
                    val v = payload.getOrNull(1)?.toInt()?.and(0xFF) ?: 0
                    if (v in 1..3) { stopBits = v; events.add(Ev.StopBits(v)) }
                    pushReply(replies, 104, byteArrayOf(stopBits.toByte()))
                }
                5 -> { // SET-CONTROL (DTR/RTS)
                    val c = payload.getOrNull(1)?.toInt()?.and(0xFF) ?: 0
                    val ans = when (c) {
                        7 -> if (dtr) 8 else 9
                        8 -> { dtr = true; events.add(Ev.Dtr(true)); 8 }
                        9 -> { dtr = false; events.add(Ev.Dtr(false)); 9 }
                        10 -> if (rts) 11 else 12
                        11 -> { rts = true; events.add(Ev.Rts(true)); 11 }
                        12 -> { rts = false; events.add(Ev.Rts(false)); 12 }
                        else -> c
                    }
                    pushReply(replies, 105, byteArrayOf(ans.toByte()))
                }
                else -> pushReply(replies, 100 + cmd, payload.copyOfRange(1, payload.size))
            }
        }
    }

    // ───────────────────────── Engine B: 非 Root Android OTG USB/IP v1.1.1 服务 ─────────────────────────

    private class OtgUsbIpServer(
        private val usbManager: UsbManager,
        private val device: UsbDevice,
        override val busid: String,
        override val title: String,
    ) : ActiveBridge {
        override val mode = "usbip"
        override var localPort: Int = 0
            private set

        private val running = AtomicBoolean(false)
        private var serverSocket: ServerSocket? = null

        companion object {
            private const val USBIP_VERSION = 0x0111
            private const val OP_REQ_DEVLIST = 0x8005
            private const val OP_REP_DEVLIST = 0x0005
            private const val OP_REQ_IMPORT = 0x8003
            private const val OP_REP_IMPORT = 0x0003
            private const val CMD_SUBMIT = 0x0001
            private const val CMD_UNLINK = 0x0002
            private const val RET_SUBMIT = 0x0003
            private const val RET_UNLINK = 0x0004
        }

        fun start() {
            val ss = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
            ss.soTimeout = 500
            serverSocket = ss
            localPort = ss.localPort
            running.set(true)
            thread(name = "yunshu-otg-usbip-$localPort", isDaemon = true) {
                Log.i(TAG, "OTG USB/IP server listening on 127.0.0.1:$localPort ($busid)")
                while (running.get()) {
                    val sock = try {
                        ss.accept()
                    } catch (_: SocketTimeoutException) {
                        continue
                    } catch (_: Exception) {
                        break
                    }
                    thread(name = "yunshu-usbip-client", isDaemon = true) {
                        handleClient(sock)
                    }
                }
                runCatching { ss.close() }
            }
        }

        override fun stop() {
            running.set(false)
            runCatching { serverSocket?.close() }
        }

        private fun handleClient(socket: Socket) {
            socket.tcpNoDelay = true
            var conn: UsbDeviceConnection? = null
            val claimed = mutableListOf<UsbInterface>()
            try {
                val input = DataInputStream(BufferedInputStream(socket.getInputStream()))
                val output = DataOutputStream(socket.getOutputStream())
                val version = input.readUnsignedShort()
                val cmd = input.readUnsignedShort()
                input.readInt() // status
                when (cmd) {
                    OP_REQ_DEVLIST -> {
                        output.writeShort(version)
                        output.writeShort(OP_REP_DEVLIST)
                        output.writeInt(0) // status OK
                        output.writeInt(1) // 1 device
                        writeUsbIpDevice(output, includeInterfaces = true, existingConn = null)
                        output.flush()
                    }
                    OP_REQ_IMPORT -> {
                        val reqBus = ByteArray(32)
                        input.readFully(reqBus)
                        val requested = String(reqBus).trim('\u0000', ' ')
                        val ok = requested.isEmpty() || requested == busid
                        if (!ok) {
                            output.writeShort(version)
                            output.writeShort(OP_REP_IMPORT)
                            output.writeInt(1)
                            output.flush()
                            return
                        }
                        conn = usbManager.openDevice(device)
                        if (conn == null) {
                            output.writeShort(version)
                            output.writeShort(OP_REP_IMPORT)
                            output.writeInt(1)
                            output.flush()
                            return
                        }
                        val epMap = HashMap<Int, UsbEndpoint>()
                        for (i in 0 until device.interfaceCount) {
                            val intf = device.getInterface(i)
                            if (conn.claimInterface(intf, true)) claimed.add(intf)
                            for (e in 0 until intf.endpointCount) {
                                val ep = intf.getEndpoint(e)
                                epMap[ep.address] = ep
                            }
                        }
                        output.writeShort(version)
                        output.writeShort(OP_REP_IMPORT)
                        output.writeInt(0)
                        writeUsbIpDevice(output, includeInterfaces = false, existingConn = conn)
                        output.flush()
                        serveUrbs(input, output, conn, epMap)
                    }
                }
            } catch (_: EOFException) {
            } catch (e: Exception) {
                Log.w(TAG, "USB/IP client ended: ${e.message}")
            } finally {
                claimed.forEach { runCatching { conn?.releaseInterface(it) } }
                runCatching { conn?.close() }
                runCatching { socket.close() }
            }
        }

        private fun writeUsbIpDevice(
            out: DataOutputStream,
            includeInterfaces: Boolean,
            existingConn: UsbDeviceConnection?,
        ) {
            val path = ByteArray(256)
            val pathBytes = "/sys/devices/yunshu/$busid".toByteArray(Charsets.US_ASCII)
            System.arraycopy(pathBytes, 0, path, 0, minOf(pathBytes.size, 255))
            out.write(path)

            val bus = ByteArray(32)
            val busBytes = busid.toByteArray(Charsets.US_ASCII)
            System.arraycopy(busBytes, 0, bus, 0, minOf(busBytes.size, 31))
            out.write(bus)

            val rawDesc = runCatching {
                existingConn?.rawDescriptors ?: usbManager.openDevice(device)?.useRawDesc()
            }.getOrNull()
            val bcdDev = if (rawDesc != null && rawDesc.size >= 14) {
                (rawDesc[12].toInt() and 0xFF) or ((rawDesc[13].toInt() and 0xFF) shl 8)
            } else 0x0100
            val cfgVal = if (device.configurationCount > 0) device.getConfiguration(0).id else 1

            out.writeInt(1) // busnum
            out.writeInt(2) // devnum
            out.writeInt(3) // USB_SPEED_HIGH (3)
            out.writeShort(device.vendorId)
            out.writeShort(device.productId)
            out.writeShort(bcdDev)
            out.writeByte(device.deviceClass)
            out.writeByte(device.deviceSubclass)
            out.writeByte(device.deviceProtocol)
            out.writeByte(cfgVal)
            out.writeByte(device.configurationCount.coerceAtLeast(1))
            out.writeByte(device.interfaceCount)
            if (includeInterfaces) {
                for (i in 0 until device.interfaceCount) {
                    val intf = device.getInterface(i)
                    out.writeByte(intf.interfaceClass)
                    out.writeByte(intf.interfaceSubclass)
                    out.writeByte(intf.interfaceProtocol)
                    out.writeByte(0)
                }
            }
        }

        private fun UsbDeviceConnection.useRawDesc(): ByteArray? = try {
            rawDescriptors
        } finally {
            close()
        }

        private fun serveUrbs(
            input: DataInputStream,
            output: DataOutputStream,
            conn: UsbDeviceConnection,
            epMap: Map<Int, UsbEndpoint>,
        ) {
            val setup = ByteArray(8)
            while (running.get()) {
                val cmd = input.readInt()
                val seqnum = input.readInt()
                val devid = input.readInt()
                val direction = input.readInt() // 0 = OUT, 1 = IN
                val epNum = input.readInt()
                when (cmd) {
                    CMD_SUBMIT -> {
                        input.readInt() // transfer_flags
                        val bufLen = input.readInt().coerceIn(0, 1024 * 1024)
                        input.readInt() // start_frame
                        input.readInt() // number_of_packets
                        input.readInt() // interval
                        input.readFully(setup)

                        val outPayload = if (direction == 0 && bufLen > 0) {
                            ByteArray(bufLen).also { input.readFully(it) }
                        } else null

                        var status = 0
                        var actualLen = 0
                        var inPayload: ByteArray? = null

                        if (epNum == 0) {
                            val reqType = setup[0].toInt() and 0xFF
                            val req = setup[1].toInt() and 0xFF
                            val value = (setup[2].toInt() and 0xFF) or ((setup[3].toInt() and 0xFF) shl 8)
                            val index = (setup[4].toInt() and 0xFF) or ((setup[5].toInt() and 0xFF) shl 8)
                            val length = (setup[6].toInt() and 0xFF) or ((setup[7].toInt() and 0xFF) shl 8)
                            val transferBuf = if (direction == 1) ByteArray(length) else outPayload
                            val n = conn.controlTransfer(
                                reqType,
                                req,
                                value,
                                index,
                                transferBuf,
                                transferBuf?.size ?: 0,
                                1500,
                            )
                            if (n >= 0) {
                                actualLen = n
                                if (direction == 1 && transferBuf != null) inPayload = transferBuf
                            } else {
                                status = -32 // -EPIPE
                            }
                        } else {
                            val addr = epNum or (if (direction == 1) UsbConstants.USB_DIR_IN else UsbConstants.USB_DIR_OUT)
                            val ep = epMap[addr]
                            if (ep == null) {
                                status = -2 // -ENOENT
                            } else if (direction == 1) {
                                val buf = ByteArray(bufLen)
                                val n = conn.bulkTransfer(ep, buf, buf.size, 1500)
                                if (n >= 0) {
                                    actualLen = n
                                    inPayload = buf
                                } else {
                                    status = -110 // -ETIMEDOUT
                                }
                            } else {
                                val buf = outPayload ?: ByteArray(0)
                                val n = conn.bulkTransfer(ep, buf, buf.size, 1500)
                                if (n >= 0) actualLen = n else status = -110
                            }
                        }

                        // Write USBIP_RET_SUBMIT (48-byte header + optional IN data)
                        val hdr = ByteBuffer.allocate(48).order(ByteOrder.BIG_ENDIAN)
                        hdr.putInt(RET_SUBMIT)
                        hdr.putInt(seqnum)
                        hdr.putInt(0) // devid
                        hdr.putInt(0) // direction
                        hdr.putInt(0) // ep
                        hdr.putInt(status)
                        hdr.putInt(actualLen)
                        hdr.putInt(0) // start_frame
                        hdr.putInt(0) // number_of_packets
                        hdr.putInt(0) // error_count
                        hdr.putLong(0L) // padding
                        output.write(hdr.array())
                        if (direction == 1 && actualLen > 0 && inPayload != null) {
                            output.write(inPayload, 0, actualLen)
                        }
                        output.flush()
                    }
                    CMD_UNLINK -> {
                        val unlinkSeq = input.readInt()
                        // Skip remaining 24 bytes of unlink cmd
                        val skip = ByteArray(24)
                        input.readFully(skip)
                        val hdr = ByteBuffer.allocate(48).order(ByteOrder.BIG_ENDIAN)
                        hdr.putInt(RET_UNLINK)
                        hdr.putInt(seqnum)
                        hdr.putInt(0)
                        hdr.putInt(0)
                        hdr.putInt(0)
                        hdr.putInt(-104) // -ECONNRESET
                        hdr.putInt(unlinkSeq)
                        repeat(5) { hdr.putInt(0) }
                        output.write(hdr.array())
                        output.flush()
                    }
                    else -> break
                }
            }
        }
    }
}
