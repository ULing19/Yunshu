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
import android.hardware.usb.UsbRequest
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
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
        val deviceKey: String,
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
        val deviceName: String
        val deviceKey: String
        val title: String
        fun stop()
    }

    private val activeBridges = ConcurrentHashMap<Int, ActiveBridge>()
    private val ruleDetachCallbacks = ConcurrentHashMap<Int, () -> Unit>()
    private val hostBridges = ConcurrentHashMap<String, ActiveBridge>()
    private val hostDetachCallbacks = ConcurrentHashMap<String, () -> Unit>()
    data class AutoShareSpec(val mode: String, val baud: Int)
    private val autoShareSpecs = ConcurrentHashMap<String, AutoShareSpec>()
    private val ruleHardwareKeys = ConcurrentHashMap<Int, String>()
    private val previouslyOpenedDevices = ConcurrentHashMap.newKeySet<String>()
    private val hotplugRegistered = AtomicBoolean(false)
    @Volatile
    private var appContext: Context? = null
    private val wakeLockLock = Any()
    private var wakeLock: PowerManager.WakeLock? = null
    private val _deviceEvents = MutableSharedFlow<Unit>(extraBufferCapacity = 8)
    val deviceEvents: SharedFlow<Unit> = _deviceEvents.asSharedFlow()
    private val _attachedEvents = MutableSharedFlow<UsbDevice>(extraBufferCapacity = 8)
    val attachedEvents: SharedFlow<UsbDevice> = _attachedEvents.asSharedFlow()

    /** 从真实 `/dev/bus/usb/<bus>/<dev>` 派生稳定 busid（不再使用数组下标导致插拔错位！） */
    fun stableBusId(dev: UsbDevice): String {
        val m = Regex("""/dev/bus/usb/0*(\d+)/0*(\d+)""").find(dev.deviceName)
        return if (m != null) {
            "${m.groupValues[1]}-${m.groupValues[2]}"
        } else {
            "1-${dev.deviceId and 0xFF}"
        }
    }

    fun deviceKey(dev: UsbDevice): String {
        val serial = runCatching { dev.serialNumber }.getOrNull()?.trim().orEmpty()
        val tail = serial.ifEmpty { dev.deviceName }
        return "%04x:%04x:%s".format(dev.vendorId, dev.productId, tail)
    }

    /** 跨热插拔稳定的硬件标识（优先 vid:pid:serial，无序列号时用 vid:pid，绝不包含递增的 /dev/bus/usb/001/00x） */
    fun hardwareKey(dev: UsbDevice): String {
        val serial = runCatching { dev.serialNumber }.getOrNull()?.trim().orEmpty()
        return if (serial.isNotEmpty()) {
            "%04x:%04x:%s".format(dev.vendorId, dev.productId, serial)
        } else {
            "%04x:%04x".format(dev.vendorId, dev.productId)
        }
    }

    fun rememberAutoShare(dev: UsbDevice, mode: String, baud: Int, ruleId: Int? = null) {
        val hk = hardwareKey(dev)
        autoShareSpecs[hk] = AutoShareSpec(mode, baud)
        if (ruleId != null) ruleHardwareKeys[ruleId] = hk
    }

    fun forgetAutoShare(dev: UsbDevice) {
        autoShareSpecs.remove(hardwareKey(dev))
    }

    fun forgetAutoShareByRule(ruleId: Int) {
        ruleHardwareKeys.remove(ruleId)?.let { autoShareSpecs.remove(it) }
    }

    fun autoShareSpecFor(dev: UsbDevice): AutoShareSpec? =
        autoShareSpecs[hardwareKey(dev)]
            ?: autoShareSpecs["%04x:%04x".format(dev.vendorId, dev.productId)]

    fun clearAutoShares() {
        autoShareSpecs.clear()
        ruleHardwareKeys.clear()
    }

    private fun updateWakeLock() {
        val shouldHold = activeBridges.isNotEmpty() || hostBridges.isNotEmpty()
        synchronized(wakeLockLock) {
            if (shouldHold) {
                val ctx = appContext ?: return
                val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
                val wl = wakeLock ?: pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "yunshu:otg-usb").apply {
                    setReferenceCounted(false)
                    wakeLock = this
                }
                if (!wl.isHeld) {
                    runCatching { wl.acquire() }
                }
            } else {
                val wl = wakeLock
                if (wl != null && wl.isHeld) {
                    runCatching { wl.release() }
                }
            }
        }
    }

    /** 幂等注册 USB-OTG 热插拔监听：设备拔出时立即停止桥接并通知远端卸载虚拟端口 */
    fun ensureHotplugReceiver(context: Context) {
        val appCtx = context.applicationContext
        appContext = appCtx
        if (!hotplugRegistered.compareAndSet(false, true)) return
        val filter = IntentFilter().apply {
            addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
            addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                val action = intent?.action ?: return
                @Suppress("DEPRECATION")
                val dev: UsbDevice? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
                } else {
                    intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)
                }
                if (action == UsbManager.ACTION_USB_DEVICE_ATTACHED && dev != null) {
                    Log.i(TAG, "USB OTG attached: ${dev.deviceName} (${dev.vendorId.toString(16)}:${dev.productId.toString(16)})")
                    _attachedEvents.tryEmit(dev)
                }
                if (action == UsbManager.ACTION_USB_DEVICE_DETACHED && dev != null) {
                    val key = deviceKey(dev)
                    val devName = dev.deviceName
                    previouslyOpenedDevices.remove(devName)
                    Log.i(TAG, "USB OTG detached: $devName (${dev.vendorId.toString(16)}:${dev.productId.toString(16)})")
                    val detachedRules = activeBridges.entries
                        .filter { it.value.deviceName == devName || it.value.deviceKey == key }
                        .map { it.key }
                    for (rid in detachedRules) {
                        val cb = ruleDetachCallbacks.remove(rid)
                        stopBridge(rid)
                        cb?.invoke()
                    }
                    val detachedHostKeys = hostBridges.entries
                        .filter { it.value.deviceName == devName || it.value.deviceKey == key }
                        .map { it.key }
                    for (hk in detachedHostKeys) {
                        val cb = hostDetachCallbacks.remove(hk)
                        hostBridges.remove(hk)?.stop()
                        cb?.invoke()
                    }
                }
                _deviceEvents.tryEmit(Unit)
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            appCtx.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            appCtx.registerReceiver(receiver, filter)
        }
    }

    fun activeForRule(ruleId: Int): ActiveBridge? = activeBridges[ruleId]

    fun activeRuleForDevice(dev: OtgDeviceItem): Pair<Int, ActiveBridge>? =
        activeBridges.entries.firstOrNull {
            it.value.deviceName == dev.deviceName || it.value.deviceKey == dev.deviceKey || it.value.busid == dev.busid
        }?.let { it.key to it.value }

    fun activeRuleForBusid(busid: String): Pair<Int, ActiveBridge>? =
        activeBridges.entries.firstOrNull { it.value.busid == busid }?.let { it.key to it.value }

    fun isDeviceShared(busid: String): Boolean =
        activeBridges.values.any { it.busid == busid } || hostBridges.values.any { it.busid == busid }

    fun registerBridge(ruleId: Int, bridge: ActiveBridge, onDetached: (() -> Unit)? = null) {
        // 同一物理设备只允许一条活跃桥接，避免重复共享叠出幽灵盘
        val dups = activeBridges.entries
            .filter {
                it.key != ruleId &&
                    (it.value.deviceName == bridge.deviceName || it.value.deviceKey == bridge.deviceKey)
            }
            .map { it.key }
        for (oldRule in dups) {
            val cb = ruleDetachCallbacks.remove(oldRule)
            stopBridge(oldRule)
            cb?.invoke()
        }
        activeBridges.put(ruleId, bridge)?.stop()
        if (onDetached != null) {
            ruleDetachCallbacks[ruleId] = onDetached
        } else {
            ruleDetachCallbacks.remove(ruleId)
        }
        updateWakeLock()
    }

    fun stopBridge(ruleId: Int) {
        ruleDetachCallbacks.remove(ruleId)
        activeBridges.remove(ruleId)?.stop()
        updateWakeLock()
    }

    fun stopAll() {
        ruleDetachCallbacks.clear()
        val all = activeBridges.values.toList()
        activeBridges.clear()
        all.forEach { runCatching { it.stop() } }
        updateWakeLock()
    }

    fun registerHostBridge(
        session: String,
        kind: String,
        id: String,
        bridge: ActiveBridge,
        onDetached: (() -> Unit)? = null,
    ) {
        val key = "$session:$kind:$id"
        val dups = hostBridges.entries
            .filter {
                it.key != key &&
                    (it.value.deviceName == bridge.deviceName || it.value.deviceKey == bridge.deviceKey)
            }
            .map { it.key }
        dups.forEach {
            val cb = hostDetachCallbacks.remove(it)
            hostBridges.remove(it)?.stop()
            cb?.invoke()
        }
        hostBridges.put(key, bridge)?.stop()
        if (onDetached != null) hostDetachCallbacks[key] = onDetached
        else hostDetachCallbacks.remove(key)
        updateWakeLock()
    }

    fun stopHostBridge(session: String, kind: String, id: String) {
        val key = "$session:$kind:$id"
        hostDetachCallbacks.remove(key)
        hostBridges.remove(key)?.stop()
        updateWakeLock()
    }

    fun stopHostSession(session: String) {
        val prefix = "$session:"
        val keys = hostBridges.keys.filter { it.startsWith(prefix) }
        keys.forEach { k ->
            hostDetachCallbacks.remove(k)
            hostBridges.remove(k)?.stop()
        }
        updateWakeLock()
    }

    fun stopAllHostBridges() {
        hostDetachCallbacks.clear()
        val all = hostBridges.values.toList()
        hostBridges.clear()
        all.forEach { runCatching { it.stop() } }
        updateWakeLock()
    }

    private fun cleanUsbText(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        val cleaned = raw
            .replace("\u0000", "")
            .replace("\uFFFD", "")
            .map { if (it.code < 0x20 || it.code == 0x7F) ' ' else it }
            .joinToString("")
            .replace(Regex("""\s+"""), " ")
            .trim()
        val hasReadable = cleaned.any { it.isLetterOrDigit() || it.code in 0x4E00..0x9FFF }
        return if (hasReadable) cleaned else ""
    }

    /** 枚举当前通过 OTG 接入手机/平板的 USB 外设 */
    fun listOtgDevices(context: Context): List<OtgDeviceItem> {
        ensureHotplugReceiver(context)
        val mgr = context.getSystemService(Context.USB_SERVICE) as? UsbManager ?: return emptyList()
        return mgr.deviceList.values.sortedBy { it.deviceName }.map { dev ->
            val chip = detectSerialChip(dev)
            val kind = classifyKind(dev, chip)
            val prod = cleanUsbText(runCatching { dev.productName }.getOrNull())
            val mfg = cleanUsbText(runCatching { dev.manufacturerName }.getOrNull())
            val fallback = when {
                chip != null -> chip.displayName
                kind == "biometric" -> {
                    val vendor = when (dev.vendorId) {
                        0x06CB -> "Synaptics"
                        0x27C6 -> "Goodix"
                        0x1C7A -> "Egis"
                        0x138A -> "Validity"
                        0x04F3 -> "ELAN"
                        0x08FF, 0x147E -> "AuthenTec"
                        else -> "USB"
                    }
                    "$vendor Fingerprint (%04X:%04X)".format(dev.vendorId, dev.productId)
                }
                else -> "USB %04x:%04x".format(dev.vendorId, dev.productId)
            }
            val title = when {
                prod.isNotEmpty() && mfg.isNotEmpty() && !prod.contains(mfg, ignoreCase = true) -> "$mfg $prod"
                prod.isNotEmpty() -> prod
                else -> fallback
            }
            OtgDeviceItem(
                deviceId = dev.deviceId,
                deviceName = dev.deviceName,
                deviceKey = deviceKey(dev),
                busid = stableBusId(dev),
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
        appContext = context.applicationContext
        val mgr = context.getSystemService(Context.USB_SERVICE) as? UsbManager
            ?: error("USB Host service unavailable")
        val chip = item.chip ?: SerialChip.CDC_ACM
        return OtgSerialBridge(mgr, item.raw, chip, item.busid, item.title, initialBaud).also { it.start() }
    }

    fun startUsbIpServer(context: Context, item: OtgDeviceItem): ActiveBridge {
        appContext = context.applicationContext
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
        val pid = dev.productId
        // 常见硬件调试 / 烧录器（ST-LINK / J-Link / CMSIS-DAP / Keil / Black Magic / TI / Microchip / Atmel / ESP-JTAG）
        if (vid in setOf(0x0483, 0x1366, 0x0D28, 0xC251, 0x1D50, 0x0451, 0x04D8, 0x03EB)) return "debugger"
        if (vid == 0x303A && pid == 0x1001) return "debugger"
        if (chip != null) return "serial"
        var hasHid = false
        var hasAudio = false
        var hasVideo = false
        var hasStorage = false
        var hasPrinter = false
        var hasNetwork = false
        var hasSmartcard = false
        for (i in 0 until dev.interfaceCount) {
            val intf = dev.getInterface(i)
            when (intf.interfaceClass) {
                UsbConstants.USB_CLASS_VENDOR_SPEC -> {
                    if (intf.interfaceSubclass == 0x42 && intf.interfaceProtocol == 0x01) return "adb"
                }
                UsbConstants.USB_CLASS_MASS_STORAGE -> hasStorage = true
                UsbConstants.USB_CLASS_HID -> hasHid = true
                UsbConstants.USB_CLASS_AUDIO -> hasAudio = true
                UsbConstants.USB_CLASS_VIDEO -> hasVideo = true
                UsbConstants.USB_CLASS_PRINTER -> hasPrinter = true
                UsbConstants.USB_CLASS_CSCID -> hasSmartcard = true
                UsbConstants.USB_CLASS_WIRELESS_CONTROLLER -> hasNetwork = true
                UsbConstants.USB_CLASS_COMM -> {
                    if (intf.interfaceSubclass in setOf(0x06, 0x0D)) hasNetwork = true
                }
            }
        }
        if (vid == 0x8087) return "network"
        if (vid in setOf(0x046D, 0x1532, 0x048D)) return "hid"
        if (vid in setOf(0x0B95, 0x0BDA) && (dev.deviceClass == 0 || hasNetwork)) {
            if (hasNetwork || dev.interfaceCount <= 2) return "network"
        }
        val biometricVendor = vid in setOf(0x06CB, 0x27C6, 0x1C7A, 0x138A, 0x147E, 0x08FF)
        val hasVendorSpec = (0 until dev.interfaceCount).any {
            dev.getInterface(it).interfaceClass == UsbConstants.USB_CLASS_VENDOR_SPEC
        }
        val isBiometricClass = dev.deviceClass == 0xFF && dev.deviceSubclass == 0x10
        return when {
            hasVideo -> "video"
            hasAudio -> "audio"
            hasStorage -> "storage"
            hasPrinter -> "printer"
            hasSmartcard -> "smartcard"
            hasNetwork -> "network"
            isBiometricClass || (biometricVendor && (dev.deviceClass == 0xFF || hasVendorSpec)) -> "biometric"
            hasHid -> "hid"
            else -> "usb"
        }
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
        override val deviceName: String = device.deviceName
        override val deviceKey: String = OtgUsbBridge.deviceKey(device)
        override var localPort: Int = 0
            private set

        private val running = AtomicBoolean(false)
        private val activeClient = AtomicReference<Socket?>(null)
        private val activeConn = AtomicReference<UsbDeviceConnection?>(null)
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
                    activeClient.getAndSet(client)?.let { runCatching { it.close() } }
                    serveClient(client)
                    activeClient.compareAndSet(client, null)
                }
                runCatching { ss.close() }
            }
        }

        override fun stop() {
            running.set(false)
            runCatching { activeClient.getAndSet(null)?.close() }
            runCatching { activeConn.getAndSet(null)?.close() }
            runCatching { serverSocket?.close() }
        }

        private fun serveClient(socket: Socket) {
            socket.tcpNoDelay = true
            runCatching {
                socket.sendBufferSize = 65536
                socket.receiveBufferSize = 65536
            }
            socket.soTimeout = 0
            val conn = usbManager.openDevice(device)
            if (conn == null) {
                runCatching { socket.close() }
                return
            }
            activeConn.set(conn)
            val claimed = mutableListOf<UsbInterface>()
            val alive = AtomicBoolean(true)
            var usbReader: Thread? = null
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

                val inStream = BufferedInputStream(socket.getInputStream(), 16384)
                val outStream = BufferedOutputStream(socket.getOutputStream(), 16384)
                val outLock = Any()
                val usbCtrlLock = Any()
                val parser = MiniRfc2217(initialBaud)
                val tcpBuf = ByteArray(16384)
                val usbBuf = ByteArray(maxOf(4096, epIn.maxPacketSize * 16))

                // 全双工并发：USB -> TCP 独立读线程，避免与 TCP -> USB 互相阻塞产生 15–40ms 轮询延迟
                val inEp = epIn
                usbReader = thread(name = "yunshu-otg-ser-rx-$localPort", isDaemon = true) {
                    try {
                        while (running.get() && alive.get() && !socket.isClosed) {
                            val uLen = conn.bulkTransfer(inEp, usbBuf, usbBuf.size, 200)
                            if (uLen > 0) {
                                val payload = if (chip == SerialChip.FTDI) {
                                    stripFtdiStatusHeaders(usbBuf, uLen, inEp.maxPacketSize.coerceAtLeast(64))
                                } else {
                                    usbBuf.copyOf(uLen)
                                }
                                if (payload.isNotEmpty()) {
                                    val wire = parser.encodeOutgoing(payload)
                                    synchronized(outLock) {
                                        outStream.write(wire)
                                        outStream.flush()
                                    }
                                }
                            }
                        }
                    } catch (_: Exception) {
                        // 会话关闭
                    } finally {
                        alive.set(false)
                    }
                }

                // TCP -> USB 阻塞式低延迟读循环
                while (running.get() && alive.get() && !socket.isClosed) {
                    val readLen = try {
                        inStream.read(tcpBuf)
                    } catch (_: Exception) {
                        -1
                    }
                    if (readLen < 0) break
                    if (readLen > 0) {
                        val res = parser.feed(tcpBuf, readLen)
                        if (res.replies.isNotEmpty()) {
                            synchronized(outLock) {
                                outStream.write(res.replies)
                                outStream.flush()
                            }
                        }
                        var dirtyLine = false
                        var dirtyModem = false
                        for (ev in res.events) {
                            when (ev) {
                                is MiniRfc2217.Ev.Data -> {
                                    var off = 0
                                    while (off < ev.bytes.size && running.get() && alive.get()) {
                                        val chunk = minOf(ev.bytes.size - off, 4096)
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
                        if (dirtyLine || dirtyModem) {
                            synchronized(usbCtrlLock) {
                                if (dirtyLine) applyLineCoding(conn, ctrlIntfIndex, baud, dataBits, parity, stopBits)
                                if (dirtyModem) applyModemLines(conn, ctrlIntfIndex, dtr, rts)
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "OTG serial session ended: ${e.message}")
            } finally {
                alive.set(false)
                runCatching { socket.close() }
                usbReader?.join(350)
                claimed.forEach { runCatching { conn.releaseInterface(it) } }
                activeConn.compareAndSet(conn, null)
                runCatching { conn.close() }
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
                    val lcrData = when (dataBits) {
                        5 -> 0x00
                        6 -> 0x01
                        7 -> 0x02
                        else -> 0x03
                    }
                    val lcrStop = if (stopBits == 2) 0x04 else 0x00
                    val lcrParity = when (parity) {
                        2 -> 0x08 // ODD
                        3 -> 0x18 // EVEN
                        4 -> 0x28 // MARK
                        5 -> 0x38 // SPACE
                        else -> 0x00 // NONE
                    }
                    val lcr = 0xC0 or lcrData or lcrStop or lcrParity
                    conn.controlTransfer(0x40, 0x9A, 0x2518, lcr, null, 0, 500)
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
        override val deviceName: String = device.deviceName
        override val deviceKey: String = OtgUsbBridge.deviceKey(device)
        override var localPort: Int = 0
            private set

        private val running = AtomicBoolean(false)
        private val activeClient = AtomicReference<Socket?>(null)
        private val activeConn = AtomicReference<UsbDeviceConnection?>(null)
        private val activeSessionDone = AtomicReference<CountDownLatch?>(null)
        private val importLock = Any()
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
                Log.i(TAG, "OTG USB/IP server listening on 127.0.0.1:$localPort ($busid dev=$deviceName)")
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
            runCatching { activeClient.getAndSet(null)?.close() }
            runCatching { activeConn.getAndSet(null)?.close() }
            runCatching { serverSocket?.close() }
        }

        private fun resolveLiveDevice(): UsbDevice? {
            val list = usbManager.deviceList.values
            list.firstOrNull { it.deviceName == device.deviceName }?.let { return it }
            val serial = runCatching { device.serialNumber }.getOrNull()
            return list.firstOrNull {
                it.vendorId == device.vendorId &&
                    it.productId == device.productId &&
                    (serial.isNullOrEmpty() || runCatching { it.serialNumber }.getOrNull() == serial)
            }
        }

        private fun handleClient(socket: Socket) {
            socket.tcpNoDelay = true
            runCatching { socket.keepAlive = true }
            runCatching {
                socket.sendBufferSize = 256 * 1024
                socket.receiveBufferSize = 256 * 1024
            }
            var conn: UsbDeviceConnection? = null
            val claimed = mutableListOf<UsbInterface>()
            var myLatch: CountDownLatch? = null
            val liveDev = resolveLiveDevice()
            if (liveDev == null) {
                Log.w(TAG, "USB/IP device no longer attached: $busid (${device.deviceName})")
                runCatching { socket.close() }
                return
            }
            try {
                val input = DataInputStream(BufferedInputStream(socket.getInputStream(), 65536))
                val output = DataOutputStream(BufferedOutputStream(socket.getOutputStream(), 65536))
                val version = input.readUnsignedShort()
                val cmd = input.readUnsignedShort()
                input.readInt() // status
                when (cmd) {
                    OP_REQ_DEVLIST -> {
                        output.writeShort(version)
                        output.writeShort(OP_REP_DEVLIST)
                        output.writeInt(0) // status OK
                        output.writeInt(1) // 1 device
                        writeUsbIpDevice(output, liveDev, includeInterfaces = true, existingConn = null)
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
                        if (!usbManager.hasPermission(liveDev)) {
                            Log.w(TAG, "USB/IP IMPORT no permission for $busid (${liveDev.deviceName})")
                            output.writeShort(version)
                            output.writeShort(OP_REP_IMPORT)
                            output.writeInt(1)
                            output.flush()
                            return
                        }
                        // 独占单客户端：新导入到来时先关闭旧连接与旧 USB 句柄并等待旧接口完全释放，杜绝双句柄 EP0 冲突
                        synchronized(importLock) {
                            val prevSock = activeClient.getAndSet(socket)
                            val prevConn = activeConn.getAndSet(null)
                            val prevLatch = activeSessionDone.get()
                            if (prevSock != null && prevSock !== socket) {
                                runCatching { prevSock.close() }
                                runCatching { prevConn?.close() }
                                prevLatch?.await(1500, TimeUnit.MILLISECONDS)
                            }
                            myLatch = CountDownLatch(1)
                            activeSessionDone.set(myLatch)
                        }
                        conn = usbManager.openDevice(liveDev)
                        if (conn == null) {
                            Log.w(TAG, "USB/IP IMPORT openDevice failed for $busid (${liveDev.deviceName})")
                            output.writeShort(version)
                            output.writeShort(OP_REP_IMPORT)
                            output.writeInt(1)
                            output.flush()
                            return
                        }
                        activeConn.set(conn)
                        val epMap = ConcurrentHashMap<Int, UsbEndpoint>()
                        val claimedLock = Any()
                        synchronized(claimedLock) {
                            for (i in 0 until liveDev.interfaceCount) {
                                val intf = liveDev.getInterface(i)
                                if (conn.claimInterface(intf, true)) claimed.add(intf)
                                for (e in 0 until intf.endpointCount) {
                                    val ep = intf.getEndpoint(e)
                                    epMap[ep.address] = ep
                                }
                            }
                        }
                        val isReopen = !previouslyOpenedDevices.add(liveDev.deviceName)
                        if (isReopen) {
                            // 仅对确实存在多个 alternateSetting 的接口在二次打开时恢复 alt=0；
                            // 单 alt=0 外设（如 Alcor AU9540 智能卡读卡器、Synaptics FS7605 指纹仪）调用
                            // USBDEVFS_SETINTERFACE 会触发 5s 内核超时或将固件锁死为 Code 10 / Code 43！
                            val altCountById = mutableMapOf<Int, Int>()
                            for (i in 0 until liveDev.interfaceCount) {
                                val id = liveDev.getInterface(i).id
                                altCountById[id] = (altCountById[id] ?: 0) + 1
                            }
                            synchronized(claimedLock) {
                                for (intf in claimed) {
                                    if ((altCountById[intf.id] ?: 1) > 1) {
                                        runCatching { conn.setInterface(intf) }
                                    }
                                }
                            }
                            // 对非大容量存储设备的 Bulk IN 端点执行一次 15ms 快速排空，清除上次会话遗留的孤立应答包（跳过 Interrupt IN）
                            val isMassStorageReopen = (0 until liveDev.interfaceCount).any {
                                liveDev.getInterface(it).interfaceClass == UsbConstants.USB_CLASS_MASS_STORAGE
                            }
                            if (!isMassStorageReopen) {
                                for (ep in epMap.values) {
                                    if (ep.direction == UsbConstants.USB_DIR_IN && ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK) {
                                        val drainLen = ep.maxPacketSize.coerceIn(64, 512)
                                        val drainBuf = ByteArray(drainLen)
                                        val drained = conn.bulkTransfer(ep, drainBuf, 0, drainBuf.size, 15)
                                        if (drained > 0) {
                                            Log.i(TAG, "USB/IP reopen drained $drained stale bytes on ep=0x${ep.address.toString(16)} ($busid)")
                                        }
                                    }
                                }
                            }
                            Log.i(TAG, "USB/IP reopen ready for $busid dev=${liveDev.deviceName}")
                        }
                        output.writeShort(version)
                        output.writeShort(OP_REP_IMPORT)
                        output.writeInt(0)
                        writeUsbIpDevice(output, liveDev, includeInterfaces = false, existingConn = conn)
                        output.flush()
                        Log.i(TAG, "USB/IP IMPORT ok busid=$busid dev=${liveDev.deviceName} eps=${epMap.keys.map { "0x${it.toString(16)}" }}")
                        serveUrbs(socket, liveDev, input, output, conn, epMap, claimed, claimedLock)
                    }
                }
            } catch (_: EOFException) {
            } catch (e: Exception) {
                Log.w(TAG, "USB/IP client ended: ${e.message}")
            } finally {
                claimed.forEach { runCatching { conn?.releaseInterface(it) } }
                runCatching { conn?.close() }
                if (conn != null) activeConn.compareAndSet(conn, null)
                runCatching { socket.close() }
                activeClient.compareAndSet(socket, null)
                myLatch?.countDown()
                if (myLatch != null) activeSessionDone.compareAndSet(myLatch, null)
            }
        }

        private fun detectUsbSpeed(rawDesc: ByteArray?): Int {
            val bcdUsb = if (rawDesc != null && rawDesc.size >= 4) {
                (rawDesc[2].toInt() and 0xFF) or ((rawDesc[3].toInt() and 0xFF) shl 8)
            } else 0x0200
            val maxPkt0 = if (rawDesc != null && rawDesc.size >= 8) {
                rawDesc[7].toInt() and 0xFF
            } else 64
            var maxBulk = 0
            var maxInt = 0
            for (i in 0 until device.interfaceCount) {
                val intf = device.getInterface(i)
                for (e in 0 until intf.endpointCount) {
                    val ep = intf.getEndpoint(e)
                    when (ep.type) {
                        UsbConstants.USB_ENDPOINT_XFER_BULK -> if (ep.maxPacketSize > maxBulk) maxBulk = ep.maxPacketSize
                        UsbConstants.USB_ENDPOINT_XFER_INT -> if (ep.maxPacketSize > maxInt) maxInt = ep.maxPacketSize
                    }
                }
            }
            return when {
                bcdUsb >= 0x0300 || maxBulk >= 1024 -> 5 // USB_SPEED_SUPER
                maxBulk >= 512 -> 3 // USB_SPEED_HIGH
                bcdUsb < 0x0200 && maxPkt0 <= 8 && maxBulk == 0 && maxInt <= 8 -> 1 // USB_SPEED_LOW
                else -> 2 // USB_SPEED_FULL (64-byte bulk/HID/CDC/ST-LINK — must NOT report HIGH to Windows usbip-win2!)
            }
        }

        private fun writeUsbIpDevice(
            out: DataOutputStream,
            dev: UsbDevice,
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
                existingConn?.rawDescriptors ?: usbManager.openDevice(dev)?.useRawDesc()
            }.getOrNull()
            val bcdDev = if (rawDesc != null && rawDesc.size >= 14) {
                (rawDesc[12].toInt() and 0xFF) or ((rawDesc[13].toInt() and 0xFF) shl 8)
            } else 0x0100
            val cfgVal = if (dev.configurationCount > 0) dev.getConfiguration(0).id else 1
            val speed = detectUsbSpeed(rawDesc)

            val devnum = (dev.deviceId and 0x7FFF).coerceAtLeast(2)
            out.writeInt(1) // busnum
            out.writeInt(devnum) // devnum
            out.writeInt(speed)
            out.writeShort(dev.vendorId)
            out.writeShort(dev.productId)
            out.writeShort(bcdDev)
            out.writeByte(dev.deviceClass)
            out.writeByte(dev.deviceSubclass)
            out.writeByte(dev.deviceProtocol)
            out.writeByte(cfgVal)
            out.writeByte(dev.configurationCount.coerceAtLeast(1))
            out.writeByte(dev.interfaceCount)
            if (includeInterfaces) {
                for (i in 0 until dev.interfaceCount) {
                    val intf = dev.getInterface(i)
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

        private fun sanitizeDeviceDescriptor(bytes: ByteArray): ByteArray {
            if (bytes.size >= 8 && (bytes[0].toInt() and 0xFF) == 18 && (bytes[1].toInt() and 0xFF) == 1) {
                val bcdUsb = (bytes[2].toInt() and 0xFF) or ((bytes[3].toInt() and 0xFF) shl 8)
                val maxPkt0 = bytes[7].toInt() and 0xFF
                // USB 2.01+ (LPM/BOS) with bMaxPacketSize0 != 64 (e.g. Alcor Micro AU9540 Smartcard Reader 058f:9540
                // reporting bcdUSB=0x0201 & maxPkt0=8) fails Windows USBHUB3 DEVICE_DESCRIPTOR_VALIDATION_FAILURE (Code 43).
                // Clamp to spec-clean USB 2.0 (0x0200) since USB/IP v1.1.1 does not tunnel LPM/BOS.
                if (bcdUsb in 0x0201..0x02FF && maxPkt0 != 64) {
                    val copy = bytes.copyOf()
                    copy[2] = 0x00
                    copy[3] = 0x02
                    return copy
                }
            }
            return bytes
        }

        private fun sanitizeConfigDescriptor(bytes: ByteArray): ByteArray {
            // Preserve authentic bmAttributes (including Remote Wakeup bit 5, e.g. 0xA0 on Synaptics FS7605):
            // stripping bit 5 breaks UMDF DFx/WinUSB power-policy initialization (Code 43).
            // Lock-screen idle power-down is handled by Windows registry policy + local EP0 ACK of
            // SET_FEATURE/CLEAR_FEATURE(DEVICE_REMOTE_WAKEUP).
            return bytes
        }

        private fun fallbackStringDescriptor(dev: UsbDevice, rawDesc: ByteArray?, descIdx: Int, maxLen: Int): ByteArray? {
            if (maxLen < 2) return null
            if (descIdx == 0) {
                val lang = byteArrayOf(4, 3, 0x09, 0x04) // en-US (0x0409)
                return lang.copyOf(minOf(lang.size, maxLen))
            }
            if (rawDesc == null || rawDesc.size < 18) return null
            val iMfg = rawDesc[14].toInt() and 0xFF
            val iProd = rawDesc[15].toInt() and 0xFF
            val iSer = rawDesc[16].toInt() and 0xFF
            val text = when (descIdx) {
                iMfg -> runCatching { dev.manufacturerName }.getOrNull()
                iProd -> runCatching { dev.productName }.getOrNull()
                iSer -> runCatching { dev.serialNumber }.getOrNull()
                else -> null
            } ?: return null
            val utf16 = text.toByteArray(Charsets.UTF_16LE)
            val totalLen = minOf(254, 2 + utf16.size)
            val full = ByteArray(totalLen)
            full[0] = totalLen.toByte()
            full[1] = 3
            System.arraycopy(utf16, 0, full, 2, totalLen - 2)
            return full.copyOf(minOf(full.size, maxLen))
        }

        private fun fallbackDescriptor(rawDesc: ByteArray?, descType: Int, descIdx: Int, maxLen: Int): ByteArray? {
            if (rawDesc == null || rawDesc.size < 18) return null
            if (descType == 1 && descIdx == 0) {
                val len = minOf(maxLen, rawDesc[0].toInt() and 0xFF, rawDesc.size)
                return if (len > 0) sanitizeDeviceDescriptor(rawDesc.copyOfRange(0, len)) else null
            }
            if (descType == 2) {
                var off = rawDesc[0].toInt() and 0xFF
                var idx = 0
                while (off + 4 <= rawDesc.size) {
                    val bLen = rawDesc[off].toInt() and 0xFF
                    val bType = rawDesc[off + 1].toInt() and 0xFF
                    if (bLen < 2) break
                    if (bType == 2) {
                        val totalLen = (rawDesc[off + 2].toInt() and 0xFF) or
                            ((rawDesc[off + 3].toInt() and 0xFF) shl 8)
                        if (idx == descIdx) {
                            val end = minOf(rawDesc.size, off + minOf(totalLen, maxLen))
                            return if (end > off) sanitizeConfigDescriptor(rawDesc.copyOfRange(off, end)) else null
                        }
                        idx++
                        off += totalLen.coerceAtLeast(bLen)
                    } else {
                        off += bLen
                    }
                }
            }
            return null
        }

        private class IntUrbMeta(
            val seqnum: Int,
            val direction: Int,
            val buf: ByteBuffer,
            val cancelled: AtomicBoolean,
            val epAddr: Int,
            val epType: Int,
            val queuedAtMs: Long,
        )

        private fun serveUrbs(
            socket: Socket,
            liveDev: UsbDevice,
            input: DataInputStream,
            output: DataOutputStream,
            conn: UsbDeviceConnection,
            epMap: ConcurrentHashMap<Int, UsbEndpoint>,
            claimed: MutableList<UsbInterface>,
            claimedLock: Any,
        ) {
            var activeConfigId = if (liveDev.configurationCount > 0) liveDev.getConfiguration(0).id else 1
            val writeLock = Any()
            val activeUrbs = ConcurrentHashMap<Int, AtomicBoolean>()
            // 仅对真正返回过 -EPIPE STALL 的端点才下发 CLEAR_FEATURE(ENDPOINT_HALT)，
            // 避免 Windows WinUsb_ResetPipe 在初始化时通过 raw controlTransfer 触发
            // Android Linux xHCI 数据翻转位失步 (HOST=DATA1/DEVICE=DATA0) 并冲掉指纹仪应答！
            val stalledEndpoints = ConcurrentHashMap.newKeySet<Int>()
            // Interrupt 端点专用异步 UsbRequest（Android 17 / Linux 6.x 内核拒绝用 USBDEVFS_BULK 操作 Interrupt 端点，
            // 指纹识别仪 06CB:00F0 ep 3 IN 8B 等中断端点必须走 USBDEVFS_SUBMITURB + requestWait！）
            val pendingIntUrbs = ConcurrentHashMap<Int, Pair<UsbRequest, AtomicBoolean>>()
            val pendingIntData = ConcurrentHashMap<UsbRequest, IntUrbMeta>()
            val isMassStorage = (0 until liveDev.interfaceCount).any {
                liveDev.getInterface(it).interfaceClass == UsbConstants.USB_CLASS_MASS_STORAGE
            }
            val hasAsyncEndpoint = epMap.values.any {
                it.type == UsbConstants.USB_ENDPOINT_XFER_INT ||
                    (!isMassStorage && it.direction == UsbConstants.USB_DIR_IN && it.type == UsbConstants.USB_ENDPOINT_XFER_BULK)
            }

            // 按端点地址独立单线程串行执行：不同端点（EP0 / Bulk OUT / Bulk IN）完全并发互不阻塞，
            // 同时同一端点上的连续 URB（如 U 盘 CBW→Data→CSW、串口流、ADB 包）严格 FIFO 保序！
            val epExecutors = ConcurrentHashMap<Int, java.util.concurrent.ExecutorService>()
            fun executorFor(epKey: Int) = epExecutors.computeIfAbsent(epKey) { key ->
                Executors.newSingleThreadExecutor { r ->
                    Thread(r, "yunshu-usbip-ep-$busid-$key").apply { isDaemon = true }
                }
            }
            val rawDesc = runCatching { conn.rawDescriptors }.getOrNull()

            fun writeRetSubmit(seqnum: Int, status: Int, actualLen: Int, inPayload: ByteArray?) {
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
                synchronized(writeLock) {
                    if (socket.isClosed) return
                    output.write(hdr.array())
                    if (actualLen > 0 && inPayload != null) {
                        output.write(inPayload, 0, actualLen)
                    }
                    output.flush()
                }
            }

            fun writeRetUnlink(seqnum: Int, status: Int) {
                val hdr = ByteBuffer.allocate(48).order(ByteOrder.BIG_ENDIAN)
                hdr.putInt(RET_UNLINK)
                hdr.putInt(seqnum)
                hdr.putInt(0)
                hdr.putInt(0)
                hdr.putInt(0)
                hdr.putInt(status)
                repeat(6) { hdr.putInt(0) }
                synchronized(writeLock) {
                    if (socket.isClosed) return
                    output.write(hdr.array())
                    output.flush()
                }
            }

            // Interrupt 端点完成回收线程（仅在设备含有中断端点时按需启动，也可被动态 SET_INTERFACE/SET_CONFIGURATION 懒启动）
            val intReaperStarted = AtomicBoolean(false)
            val intReaperThread = java.util.concurrent.atomic.AtomicReference<Thread?>(null)
            val zeroInBurst = AtomicInteger(0)
            val lastZeroInMs = AtomicLong(0L)

            fun cancelAllPendingAsyncUrbs(reason: String) {
                val entries = pendingIntUrbs.entries.toList()
                if (entries.isEmpty()) return
                Log.w(TAG, "USB/IP cancelling ${entries.size} pending async URB(s) on $busid ($reason)")
                for ((pendingSeq, pair) in entries) {
                    if (pendingIntUrbs.remove(pendingSeq) != null) {
                        pair.second.set(true)
                        activeUrbs.remove(pendingSeq)
                        runCatching { pair.first.cancel() }
                    }
                }
            }

            fun ensureIntReaper() {
                if (!intReaperStarted.compareAndSet(false, true)) return
                intReaperThread.set(thread(name = "yunshu-usbip-int-$busid", isDaemon = true) {
                    try {
                        while (running.get() && !socket.isClosed) {
                            val req = try {
                                conn.requestWait()
                            } catch (e: Exception) {
                                Log.w(TAG, "USB/IP int reaper stopped: ${e.message}")
                                break
                            } ?: break
                            val meta = pendingIntData.remove(req)
                            runCatching { req.close() }
                            if (meta == null) continue
                            pendingIntUrbs.remove(meta.seqnum)
                            val wasActive = activeUrbs.remove(meta.seqnum) != null
                            if (!wasActive || meta.cancelled.get() || !running.get()) continue
                            val actual = meta.buf.position().coerceIn(0, meta.buf.capacity())
                            if (meta.direction == 1) {
                                if (actual > 0) {
                                    zeroInBurst.set(0)
                                    val out = ByteArray(actual)
                                    meta.buf.rewind()
                                    meta.buf.get(out, 0, actual)
                                    writeRetSubmit(meta.seqnum, 0, actual, out)
                                } else {
                                    val now = SystemClock.elapsedRealtime()
                                    val elapsed = (now - meta.queuedAtMs).coerceAtLeast(0L)
                                    val prevZero = lastZeroInMs.getAndSet(now)
                                    val burst = if (now - prevZero < 500L) zeroInBurst.incrementAndGet() else {
                                        zeroInBurst.set(1)
                                        1
                                    }
                                    if (usbManager.deviceList.values.none { it.deviceName == liveDev.deviceName }) {
                                        Log.w(TAG, "USB/IP device gone during async IN ($busid ${liveDev.deviceName} ep=0x${meta.epAddr.toString(16)}); closing")
                                        runCatching { socket.close() }
                                        continue
                                    }
                                    if (meta.epType == UsbConstants.USB_ENDPOINT_XFER_INT) {
                                        // Android requestWait() masks urb->status; Interrupt IN never legitimately completes with 0 bytes.
                                        val probeFailed = burst >= 2 &&
                                            conn.controlTransfer(0x80, 0x00, 0, 0, ByteArray(2), 2, 150) < 0
                                        if (probeFailed || burst >= 3) {
                                            Log.w(
                                                TAG,
                                                "USB/IP int IN zero-byte error burst=$burst probeFailed=$probeFailed on $busid ep=0x${meta.epAddr.toString(16)} elapsed=${elapsed}ms; closing",
                                            )
                                            runCatching { socket.close() }
                                            continue
                                        }
                                        Log.w(
                                            TAG,
                                            "USB/IP int IN zero-byte completion on $busid ep=0x${meta.epAddr.toString(16)} burst=$burst elapsed=${elapsed}ms; returning -EPROTO",
                                        )
                                        writeRetSubmit(meta.seqnum, -71, 0, null)
                                    } else {
                                        val shouldProbe = burst >= 3 || elapsed < 20L
                                        val probeFailed = shouldProbe &&
                                            conn.controlTransfer(0x80, 0x00, 0, 0, ByteArray(2), 2, 150) < 0
                                        if (probeFailed) {
                                            Log.w(
                                                TAG,
                                                "USB/IP bulk IN zero-byte error burst=$burst probeFailed=true on $busid ep=0x${meta.epAddr.toString(16)} elapsed=${elapsed}ms; closing",
                                            )
                                            runCatching { socket.close() }
                                            continue
                                        }
                                        if (burst >= 3) {
                                            Log.w(
                                                TAG,
                                                "USB/IP bulk IN zero-byte error burst=$burst on $busid ep=0x${meta.epAddr.toString(16)} elapsed=${elapsed}ms; returning -EPROTO",
                                            )
                                            writeRetSubmit(meta.seqnum, -71, 0, null)
                                        } else {
                                            writeRetSubmit(meta.seqnum, 0, 0, ByteArray(0))
                                        }
                                    }
                                }
                            } else {
                                writeRetSubmit(meta.seqnum, 0, actual, null)
                            }
                        }
                    } finally {
                        Log.d(TAG, "USB/IP int reaper exited for $busid")
                    }
                })
            }
            if (hasAsyncEndpoint) ensureIntReaper()

            try {
                while (running.get() && !socket.isClosed) {
                    val cmd = input.readInt()
                    val seqnum = input.readInt()
                    input.readInt() // devid
                    val direction = input.readInt() // 0 = OUT, 1 = IN
                    val epNum = input.readInt()
                    when (cmd) {
                        CMD_SUBMIT -> {
                            input.readInt() // transfer_flags
                            val bufLen = input.readInt().coerceIn(0, 1024 * 1024)
                            input.readInt() // start_frame
                            input.readInt() // number_of_packets
                            input.readInt() // interval
                            val setup = ByteArray(8)
                            input.readFully(setup)

                            val outPayload = if (direction == 0 && bufLen > 0) {
                                ByteArray(bufLen).also { input.readFully(it) }
                            } else null

                            val cancelled = AtomicBoolean(false)
                            activeUrbs[seqnum] = cancelled

                            // 中断端点与非存储设备 Bulk IN（≤16KB，遵守 AOSP MAX_USBFS_BUFFER_SIZE 上限）统一走
                            // Android UsbRequest 异步提交 + requestWait 回收；
                            // U 盘 Mass Storage 与 >16KB Bulk IN 走 bulkTransfer 以保留 -EPIPE STALL 检测并避开单 URB 截断
                            if (epNum != 0) {
                                val addr = epNum or (if (direction == 1) UsbConstants.USB_DIR_IN else UsbConstants.USB_DIR_OUT)
                                val ep = epMap[addr]
                                val useAsyncUsbReq = ep != null && (
                                    ep.type == UsbConstants.USB_ENDPOINT_XFER_INT ||
                                        (!isMassStorage && direction == 1 && ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK && bufLen in 1..16384)
                                    )
                                if (useAsyncUsbReq) {
                                    ensureIntReaper()
                                    val allocLen = bufLen.coerceAtLeast(ep.maxPacketSize.coerceAtLeast(1))
                                    // Direct buffer 保障 AOSP USBDEVFS_SUBMITURB 零拷贝异步中断传递
                                    val byteBuf = ByteBuffer.allocateDirect(allocLen)
                                    byteBuf.limit(bufLen.coerceIn(0, allocLen))
                                    if (direction == 0 && outPayload != null) {
                                        byteBuf.put(outPayload, 0, minOf(outPayload.size, byteBuf.limit()))
                                        byteBuf.flip()
                                    }
                                    val req = UsbRequest()
                                    val initialized = runCatching { req.initialize(conn, ep) }.getOrDefault(false)
                                    if (!initialized) {
                                        runCatching { req.close() }
                                        if (activeUrbs.remove(seqnum) != null) {
                                            Log.w(TAG, "USB/IP int init failed ep=0x${addr.toString(16)} seq=$seqnum")
                                            writeRetSubmit(seqnum, -32, 0, null)
                                        }
                                        continue
                                    }
                                    pendingIntData[req] = IntUrbMeta(
                                        seqnum = seqnum,
                                        direction = direction,
                                        buf = byteBuf,
                                        cancelled = cancelled,
                                        epAddr = addr,
                                        epType = ep.type,
                                        queuedAtMs = SystemClock.elapsedRealtime(),
                                    )
                                    pendingIntUrbs[seqnum] = req to cancelled
                                    val queued = runCatching {
                                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                            req.queue(byteBuf)
                                        } else {
                                            @Suppress("DEPRECATION")
                                            req.queue(byteBuf, byteBuf.remaining())
                                        }
                                    }.getOrDefault(false)
                                    if (!queued) {
                                        pendingIntData.remove(req)
                                        pendingIntUrbs.remove(seqnum)
                                        runCatching { req.close() }
                                        if (activeUrbs.remove(seqnum) != null) {
                                            Log.w(TAG, "USB/IP int queue failed ep=0x${addr.toString(16)} seq=$seqnum")
                                            writeRetSubmit(seqnum, -32, 0, null)
                                        }
                                    }
                                    continue
                                }
                            }

                            val isClearHaltEp0 = epNum == 0 &&
                                (setup[0].toInt() and 0xFF) == 0x02 &&
                                (setup[1].toInt() and 0xFF) == 0x01 &&
                                (setup[2].toInt() and 0xFF) == 0 &&
                                (setup[3].toInt() and 0xFF) == 0
                            val targetEpForClear = (setup[4].toInt() and 0xFF) or ((setup[5].toInt() and 0xFF) shl 8)
                            // 将真正需要下发的 CLEAR_FEATURE(ENDPOINT_HALT) 序列化到目标端点线程执行，防止与在途 Bulk 包并发乱序
                            val epKey = when {
                                isClearHaltEp0 -> targetEpForClear
                                epNum == 0 -> 0
                                else -> epNum or (if (direction == 1) UsbConstants.USB_DIR_IN else UsbConstants.USB_DIR_OUT)
                            }

                            executorFor(epKey).execute {
                                try {
                                    var status = 0
                                    var actualLen = 0
                                    var inPayload: ByteArray? = null
                                    val isIn = if (epNum == 0) (setup[0].toInt() and 0x80) != 0 else direction == 1

                                    if (epNum == 0) {
                                        val reqType = setup[0].toInt() and 0xFF
                                        val req = setup[1].toInt() and 0xFF
                                        val value = (setup[2].toInt() and 0xFF) or ((setup[3].toInt() and 0xFF) shl 8)
                                        val index = (setup[4].toInt() and 0xFF) or ((setup[5].toInt() and 0xFF) shl 8)
                                        val length = (setup[6].toInt() and 0xFF) or ((setup[7].toInt() and 0xFF) shl 8)

                                        when {
                                            // SET_FEATURE(USB_PORT_FEAT_RESET) 拦截：取消旧异步挂起 URB 防止残留包污染重启后的驱动，并避免向设备控制管道发非法请求
                                            reqType == 0x23 && req == 0x03 && value == 0x0004 -> {
                                                cancelAllPendingAsyncUrbs("USB_PORT_FEAT_RESET")
                                                status = 0
                                                actualLen = 0
                                            }
                                            // SET_FEATURE / CLEAR_FEATURE (DEVICE_REMOTE_WAKEUP)：Windows DFx Selective Suspend (D0<->D2) 切换时
                                            // Android 物理总线并未挂起，直接本地应答成功防止 Synaptics Biometric_Install_DFx 触发 Code 43
                                            reqType == 0x00 && (req == 0x03 || req == 0x01) && value == 0x0001 && index == 0 -> {
                                                status = 0
                                                actualLen = 0
                                            }
                                            // CLEAR_FEATURE(ENDPOINT_HALT)：未真正 STALL 的端点直接本地应答成功，
                                            // 防止 WinUsb_ResetPipe 引发 Android usbfs/xHCI DATA0/DATA1 失步并卡死 Synaptics 指纹仪；
                                            // 若确实 STALL 过，则已串行化在目标端点线程内下发清halt
                                            reqType == 0x02 && req == 0x01 && value == 0 -> {
                                                if (stalledEndpoints.remove(index)) {
                                                    conn.controlTransfer(reqType, req, value, index, null, 0, 1000)
                                                }
                                                status = 0
                                                actualLen = 0
                                            }
                                            // GET_DESCRIPTOR(Device/Config) 快速路径：优先直接返回 Android 枚举缓存的 rawDescriptors，
                                            // 避免干扰敏感外设 EP0 或阻塞 3s 超时
                                            reqType == 0x80 && req == 0x06 && isIn &&
                                                (((value ushr 8) and 0xFF) == 1 || ((value ushr 8) and 0xFF) == 2) &&
                                                fallbackDescriptor(rawDesc, (value ushr 8) and 0xFF, value and 0xFF, minOf(length, bufLen)) != null -> {
                                                val fb = fallbackDescriptor(rawDesc, (value ushr 8) and 0xFF, value and 0xFF, minOf(length, bufLen))!!
                                                actualLen = minOf(fb.size, bufLen)
                                                inPayload = fb
                                                status = 0
                                            }
                                            // SET_CONFIGURATION：先取消残留异步挂起 URB；Android 内核枚举时已处于配置 1，
                                            // 重复下发 USBDEVFS_SETCONFIGURATION 会让 Synaptics FS7605 指纹仪等敏感外设掉线重枚举！仅在配置号真正变化时才切换
                                            reqType == 0x00 && req == 0x09 -> {
                                                cancelAllPendingAsyncUrbs("SET_CONFIGURATION")
                                                if (value != activeConfigId && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                                                    val cfg = (0 until liveDev.configurationCount)
                                                        .map { liveDev.getConfiguration(it) }
                                                        .firstOrNull { it.id == value }
                                                    if (cfg != null) {
                                                        synchronized(claimedLock) {
                                                            claimed.forEach { runCatching { conn.releaseInterface(it) } }
                                                            claimed.clear()
                                                            runCatching { conn.setConfiguration(cfg) }
                                                            epMap.clear()
                                                            for (i in 0 until cfg.interfaceCount) {
                                                                val intf = cfg.getInterface(i)
                                                                if (conn.claimInterface(intf, true)) claimed.add(intf)
                                                                for (e in 0 until intf.endpointCount) {
                                                                    val ep = intf.getEndpoint(e)
                                                                    epMap[ep.address] = ep
                                                                }
                                                            }
                                                            activeConfigId = value
                                                        }
                                                    }
                                                }
                                                status = 0
                                                actualLen = 0
                                            }
                                            // SET_INTERFACE：切换备用接口配置并刷新端点映射（alternate=0 且已占用的接口直接成功）
                                            reqType == 0x01 && req == 0x0B -> {
                                                val target = (0 until liveDev.interfaceCount)
                                                    .map { liveDev.getInterface(it) }
                                                    .firstOrNull { it.id == index && it.alternateSetting == value }
                                                if (target != null && !(value == 0 && claimed.any { it.id == index && it.alternateSetting == 0 })) {
                                                    synchronized(claimedLock) {
                                                        runCatching { conn.claimInterface(target, true) }
                                                        runCatching { conn.setInterface(target) }
                                                        for (e in 0 until target.endpointCount) {
                                                            val ep = target.getEndpoint(e)
                                                            epMap[ep.address] = ep
                                                        }
                                                    }
                                                }
                                                status = 0
                                                actualLen = 0
                                            }
                                            else -> {
                                                val transferLen = if (isIn) minOf(length, bufLen) else (outPayload?.size ?: 0)
                                                val transferBuf = if (isIn) ByteArray(transferLen) else outPayload
                                                val n = conn.controlTransfer(
                                                    reqType,
                                                    req,
                                                    value,
                                                    index,
                                                    transferBuf,
                                                    transferLen,
                                                    2000,
                                                )
                                                if (n >= 0) {
                                                    actualLen = minOf(n, bufLen)
                                                    if (isIn && transferBuf != null) {
                                                        val dType = (value ushr 8) and 0xFF
                                                        inPayload = if (reqType == 0x80 && req == 0x06 && dType == 1) {
                                                            sanitizeDeviceDescriptor(transferBuf)
                                                        } else if (reqType == 0x80 && req == 0x06 && dType == 2) {
                                                            sanitizeConfigDescriptor(transferBuf)
                                                        } else {
                                                            transferBuf
                                                        }
                                                    }
                                                } else if (reqType == 0x80 && req == 0x06 && isIn) {
                                                    // GET_DESCRIPTOR 兜底：从 Android 缓存的 rawDescriptors/属性合成设备、配置或字符串描述符
                                                    val descType = (value ushr 8) and 0xFF
                                                    val descIdx = value and 0xFF
                                                    val fb = if (descType == 3) {
                                                        fallbackStringDescriptor(liveDev, rawDesc, descIdx, minOf(length, bufLen))
                                                    } else {
                                                        fallbackDescriptor(rawDesc, descType, descIdx, minOf(length, bufLen))
                                                    }
                                                    if (fb != null) {
                                                        actualLen = minOf(fb.size, bufLen)
                                                        inPayload = fb
                                                    } else {
                                                        status = -32 // -EPIPE
                                                    }
                                                } else if (reqType == 0x02 && req == 0x01 && value == 0) {
                                                    // CLEAR_FEATURE(ENDPOINT_HALT) 容错，避免 Windows 循环重置管道
                                                    status = 0
                                                } else {
                                                    status = -32 // -EPIPE
                                                }
                                            }
                                        }
                                        if (status != 0) {
                                            Log.w(
                                                TAG,
                                                "USB/IP EP0 err=$status seq=$seqnum reqType=0x${reqType.toString(16)} req=0x${req.toString(16)} val=0x${value.toString(16)} idx=$index len=$length",
                                            )
                                        }
                                    } else {
                                        val addr = epNum or (if (isIn) UsbConstants.USB_DIR_IN else UsbConstants.USB_DIR_OUT)
                                        val ep = epMap[addr]
                                        val maxChunk = 16384 // Android USBFS 单次 ioctl 16KB 安全上限（保障 U 盘 64KB 块读写稳定）
                                        if (ep == null) {
                                            status = -2 // -ENOENT
                                        } else if (isIn) {
                                            val buf = ByteArray(bufLen)
                                            var total = 0
                                            if (bufLen == 0) {
                                                val n = conn.bulkTransfer(ep, buf, 0, 250)
                                                if (n < 0) status = -32
                                            } else {
                                                // 首片放宽至 1500ms 减少空闲时的 usb_kill_urb 频率，收到数据后继续读满本 URB 直到短包结束
                                                while (total < bufLen && running.get() && !cancelled.get() && !socket.isClosed) {
                                                    val chunk = minOf(bufLen - total, maxChunk)
                                                    val timeout = if (total == 0) 1500 else 3000
                                                    val t0 = SystemClock.elapsedRealtime()
                                                    val n = conn.bulkTransfer(ep, buf, total, chunk, timeout)
                                                    if (n >= 0) {
                                                        total += n
                                                        if (n < chunk) break // USB 短包自然结束本次 URB
                                                    } else if (total > 0) {
                                                        break
                                                    } else {
                                                        val elapsed = SystemClock.elapsedRealtime() - t0
                                                        if (elapsed < 35L) {
                                                            status = -32 // 设备断开或端点 STALL
                                                            if (usbManager.deviceList.values.none { it.deviceName == liveDev.deviceName }) {
                                                                Log.w(TAG, "USB/IP device gone during bulk IN ($busid ${liveDev.deviceName}); closing")
                                                                runCatching { socket.close() }
                                                            }
                                                            break
                                                        }
                                                    }
                                                }
                                            }
                                            actualLen = total
                                            if (total > 0) inPayload = buf
                                        } else {
                                            val buf = outPayload ?: ByteArray(0)
                                            var total = 0
                                            if (buf.isEmpty()) {
                                                val n = conn.bulkTransfer(ep, buf, 0, 3000)
                                                if (n < 0) status = -110
                                            } else {
                                                while (total < buf.size && running.get() && !cancelled.get() && !socket.isClosed) {
                                                    val chunk = minOf(buf.size - total, maxChunk)
                                                    val n = conn.bulkTransfer(ep, buf, total, chunk, 5000)
                                                    if (n >= 0) {
                                                        total += n
                                                        if (n < chunk) break
                                                    } else {
                                                        if (total == 0) status = -110
                                                        break
                                                    }
                                                }
                                            }
                                            actualLen = total
                                        }
                                        if (status == -32) {
                                            stalledEndpoints.add(addr)
                                        }
                                        if (status != 0) {
                                            Log.w(
                                                TAG,
                                                "USB/IP Bulk err=$status seq=$seqnum ep=0x${addr.toString(16)} len=$bufLen actual=$actualLen",
                                            )
                                        }
                                    }

                                    // 若在执行期间已被 CMD_UNLINK 取消，不再发送 RET_SUBMIT（由 RET_UNLINK 完成应答）
                                    if (activeUrbs.remove(seqnum) != null && !cancelled.get() && running.get()) {
                                        writeRetSubmit(seqnum, status, actualLen, if (isIn) inPayload else null)
                                    }
                                } catch (e: Exception) {
                                    activeUrbs.remove(seqnum)
                                    Log.d(TAG, "USB/IP URB $seqnum ended: ${e.message}")
                                }
                            }
                        }
                        CMD_UNLINK -> {
                            val unlinkSeq = input.readInt()
                            val skip = ByteArray(24)
                            input.readFully(skip)
                            val intPair = pendingIntUrbs.remove(unlinkSeq)
                            val target = activeUrbs.remove(unlinkSeq)
                            val unlinkStatus = if (intPair != null) {
                                intPair.second.set(true)
                                runCatching { intPair.first.cancel() }
                                -104 // -ECONNRESET
                            } else if (target != null) {
                                target.set(true)
                                -104 // -ECONNRESET: successfully unlinked in-flight URB
                            } else {
                                0 // already completed
                            }
                            writeRetUnlink(seqnum, unlinkStatus)
                        }
                        else -> break
                    }
                }
            } finally {
                activeUrbs.values.forEach { it.set(true) }
                activeUrbs.clear()
                pendingIntUrbs.values.forEach { (req, flag) ->
                    flag.set(true)
                    runCatching { req.cancel() }
                    runCatching { req.close() }
                }
                pendingIntUrbs.clear()
                pendingIntData.clear()
                intReaperThread.get()?.interrupt()
                epExecutors.values.forEach { runCatching { it.shutdownNow() } }
                epExecutors.clear()
            }
        }
    }
}
