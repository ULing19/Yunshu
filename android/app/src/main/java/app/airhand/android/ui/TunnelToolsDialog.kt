package app.airhand.android.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Router
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material.icons.outlined.Usb
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.airhand.android.AirhandApp
import app.airhand.android.R
import app.airhand.android.controller.RemoteSession
import app.airhand.android.core.OtgUsbBridge
import app.airhand.android.data.SavedDevice
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.Locale

private data class RemoteSerialItem(
    val port: String,
    val name: String,
    val vid: Int?,
    val pid: Int?,
    val chip: String?,
)

private data class RemoteUsbItem(
    val busid: String,
    val vid: Int,
    val pid: Int,
    val name: String,
    val state: String,
    val serialPort: String?,
    val kind: String?,
)

private data class RemoteDeviceReport(
    val platform: String,
    val usbipServerReady: Boolean,
    val usbipClientReady: Boolean,
    val serials: List<RemoteSerialItem>,
    val usbDevices: List<RemoteUsbItem>,
)

private data class PortPreset(
    val label: String,
    val host: String,
    val remotePort: Int,
    val localPort: Int,
)

private val ANDROID_PORT_PRESETS = listOf(
    PortPreset("OpenOCD / GDB", "127.0.0.1", 3333, 3333),
    PortPreset("J-Link GDB", "127.0.0.1", 2331, 2331),
    PortPreset("ADB Server", "127.0.0.1", 5037, 5037),
    PortPreset("Web / Vite", "127.0.0.1", 8080, 8080),
    PortPreset("SSH", "127.0.0.1", 22, 2222),
    PortPreset("Router", "192.168.1.1", 80, 18080),
)

private val ANDROID_BAUDS = listOf(9600, 57600, 115200, 460800, 921600)

private data class PendingRemoteShare(
    val reqId: Int,
    val kind: String,
    val id: String,
    val label: String,
)

private fun usbKindLabelRes(kind: String?): Int = when (kind) {
    "debugger" -> R.string.tunnel_usb_kind_debugger
    "serial" -> R.string.tunnel_usb_kind_serial
    "storage" -> R.string.tunnel_usb_kind_storage
    "hid" -> R.string.tunnel_usb_kind_hid
    "audio" -> R.string.tunnel_usb_kind_audio
    "video" -> R.string.tunnel_usb_kind_video
    "adb" -> R.string.tunnel_usb_kind_adb
    "printer" -> R.string.tunnel_usb_kind_printer
    "network" -> R.string.tunnel_usb_kind_network
    "smartcard" -> R.string.tunnel_usb_kind_smartcard
    "biometric" -> R.string.tunnel_usb_kind_biometric
    else -> R.string.tunnel_usb_kind_generic
}

/**
 * Android 端双向内网端口转发 + 免 Root USB-OTG 烧录/外设共享中心：
 * 1) OTG 共享给电脑：手机/平板插上 ESP32/STM32/Arduino/CH340/CP210x/FTDI/ST-LINK/J-Link/U 盘，
 *    免 Root 直接共享到正在控制的 Windows / macOS / Linux 电脑进行远程烧录与调试；
 * 2) 内网端口转发：正向（远端/远端局域网 -> 手机本机）与反向（手机 -> 电脑）TCP 映射；
 * 3) 远端外设：查看并一键映射被控电脑上的串口与 USB 外设。
 */
/**
 * Standalone entry point for opening Port Mapping / OTG / Remote Peripherals directly
 * from a device card without entering full remote desktop control.
 */
@Composable
fun DeviceTunnelDialog(
    device: SavedDevice,
    initialTab: Int = 0,
    onDismiss: () -> Unit,
) {
    val app = AirhandApp.instance
    val c = MaterialTheme.colorScheme
    var handle by remember(device.code) { mutableStateOf<ToolLinkHandle?>(null) }
    var errorMsg by remember(device.code) { mutableStateOf<String?>(null) }

    DisposableEffect(device.code) {
        onDispose {
            handle?.close()
            handle = null
        }
    }

    LaunchedEffect(device.code) {
        errorMsg = null
        val res = acquireToolLink(app, device)
        if (res.isSuccess) {
            handle = res.getOrNull()
        } else {
            errorMsg = res.exceptionOrNull()?.message ?: "connect failed"
        }
    }

    val active = handle
    if (active != null) {
        TunnelToolsDialog(
            session = active.session,
            initialTab = initialTab,
            onDismiss = onDismiss,
        )
    } else {
        Dialog(
            onDismissRequest = onDismiss,
            properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
        ) {
            Box(
                Modifier
                    .fillMaxSize()
                    .windowInsetsPadding(WindowInsets.safeDrawing)
                    .imePadding()
                    .padding(16.dp),
                contentAlignment = Alignment.Center,
            ) {
                Surface(
                    shape = RoundedCornerShape(22.dp),
                    color = c.surfaceContainer,
                    border = BorderStroke(1.dp, c.outlineVariant.copy(alpha = 0.7f)),
                    modifier = Modifier.fillMaxWidth(0.92f).widthIn(max = 420.dp),
                ) {
                Column(
                    Modifier.padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Row(
                        Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Outlined.Router, null, tint = c.primary, modifier = Modifier.size(20.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(
                            device.title().ifBlank { device.code },
                            style = MaterialTheme.typography.titleMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(onClick = onDismiss, modifier = Modifier.size(30.dp)) {
                            Icon(Icons.Outlined.Close, stringResource(R.string.close), modifier = Modifier.size(18.dp))
                        }
                    }
                    if (errorMsg != null) {
                        Text(errorMsg!!, style = MaterialTheme.typography.bodySmall, color = c.error)
                        OutlinedButton(onClick = onDismiss) { Text(stringResource(R.string.close)) }
                    } else {
                        CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.5.dp)
                        Text(
                            stringResource(R.string.session_connecting, device.title().ifBlank { device.code }),
                            style = MaterialTheme.typography.bodySmall,
                            color = c.onSurfaceVariant,
                        )
                    }
                }
            }
            }
        }
    }
}

@Composable
fun TunnelToolsInlinePanel(
    session: RemoteSession,
    initialTab: Int = 0,
    isOverlay: Boolean = true,
    modifier: Modifier = Modifier,
) {
    TunnelToolsCore(
        session = session,
        initialTab = initialTab,
        overlayAlpha = if (isOverlay) 0.58f else null,
        isInline = true,
        modifier = modifier,
        onDismiss = {},
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TunnelToolsDialog(
    session: RemoteSession,
    initialTab: Int = 0,
    overlayAlpha: Float? = null,
    onDismiss: () -> Unit,
) {
    if (overlayAlpha != null) {
        SessionOverlayTheme {
            TunnelToolsCore(session, initialTab, overlayAlpha, isInline = false, onDismiss = onDismiss)
        }
    } else {
        TunnelToolsCore(session, initialTab, null, isInline = false, onDismiss = onDismiss)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TunnelToolsCore(
    session: RemoteSession,
    initialTab: Int,
    overlayAlpha: Float?,
    isInline: Boolean,
    modifier: Modifier = Modifier,
    onDismiss: () -> Unit,
) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val rules by session.tunnelRules.collectAsState()
    val hostName by session.hostName.collectAsState()
    val c = MaterialTheme.colorScheme

    var activeTab by remember(initialTab) { mutableIntStateOf(initialTab.coerceIn(0, 2)) } // 0 = Ports, 1 = OTG, 2 = Remote
    var otgDevices by remember { mutableStateOf<List<OtgUsbBridge.OtgDeviceItem>>(emptyList()) }
    var remoteReport by remember { mutableStateOf<RemoteDeviceReport?>(null) }
    var baud by remember { mutableIntStateOf(115200) }
    var statusBanner by remember { mutableStateOf<Pair<Boolean, String>?>(null) }
    var busyKey by remember { mutableStateOf<String?>(null) }

    // 端口转发输入
    var dirReverse by remember { mutableStateOf(false) }
    var targetHost by remember { mutableStateOf("127.0.0.1") }
    var targetPort by remember { mutableStateOf("8080") }
    var listenPort by remember { mutableStateOf("8080") }
    var ruleLabel by remember { mutableStateOf("") }

    // 记录远端串口映射请求（收到 deviceShared 后按 reqId 精准匹配并自动建立正向端口映射）
    var pendingRemoteShare by remember { mutableStateOf<PendingRemoteShare?>(null) }

    fun copyText(text: String) {
        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        cm?.setPrimaryClip(ClipData.newPlainText("yunshu", text))
        Toast.makeText(ctx, R.string.tunnel_copied, Toast.LENGTH_SHORT).show()
    }

    fun refreshAll() {
        otgDevices = OtgUsbBridge.listOtgDevices(ctx)
        session.probeRemoteDevices()
    }

    LaunchedEffect(session) {
        OtgUsbBridge.ensureHotplugReceiver(ctx)
        launch {
            OtgUsbBridge.deviceEvents.collect {
                otgDevices = OtgUsbBridge.listOtgDevices(ctx)
            }
        }
        refreshAll()
        session.tunnelEvents.collect { msg ->
            when (msg.optString("op")) {
                "devicesReport" -> {
                    val sArr = msg.optJSONArray("serialPorts")
                    val serials = buildList {
                        if (sArr != null) {
                            for (i in 0 until sArr.length()) {
                                val o = sArr.optJSONObject(i) ?: continue
                                add(
                                    RemoteSerialItem(
                                        port = o.optString("port"),
                                        name = o.optString("name"),
                                        vid = if (o.has("vid") && !o.isNull("vid")) o.optInt("vid") else null,
                                        pid = if (o.has("pid") && !o.isNull("pid")) o.optInt("pid") else null,
                                        chip = o.optString("chip").takeIf { it.isNotEmpty() && !o.isNull("chip") },
                                    ),
                                )
                            }
                        }
                    }
                    val uArr = msg.optJSONArray("usbDevices")
                    val usbs = buildList {
                        if (uArr != null) {
                            for (i in 0 until uArr.length()) {
                                val o = uArr.optJSONObject(i) ?: continue
                                add(
                                    RemoteUsbItem(
                                        busid = o.optString("busid"),
                                        vid = o.optInt("vid"),
                                        pid = o.optInt("pid"),
                                        name = o.optString("name"),
                                        state = o.optString("state"),
                                        serialPort = o.optString("serialPort").takeIf { it.isNotEmpty() && !o.isNull("serialPort") },
                                        kind = o.optString("kind").takeIf { it.isNotEmpty() && !o.isNull("kind") },
                                    ),
                                )
                            }
                        }
                    }
                    remoteReport = RemoteDeviceReport(
                        platform = msg.optString("platform", ""),
                        usbipServerReady = msg.optBoolean("usbipServerReady", false),
                        usbipClientReady = msg.optBoolean("usbipClientReady", false),
                        serials = serials,
                        usbDevices = usbs,
                    )
                }
                "deviceShared" -> {
                    val pending = pendingRemoteShare ?: return@collect
                    val reqId = msg.optInt("reqId", -1)
                    if (reqId != pending.reqId) return@collect
                    pendingRemoteShare = null
                    busyKey = null
                    val port = msg.optInt("port", 0)
                    if (port <= 0) {
                        statusBanner = false to (msg.optString("error").ifBlank { ctx.getString(R.string.tunnel_share_failed) })
                    } else {
                        val ruleId = session.nextTunnelRuleId()
                        session.addForwardTunnel(
                            ruleId = ruleId,
                            localPort = 0,
                            remoteHost = "127.0.0.1",
                            remotePort = port,
                            kind = pending.kind,
                            label = pending.label,
                        )
                        statusBanner = true to ctx.getString(R.string.tunnel_mapped_ok, pending.label)
                    }
                }
            }
        }
    }

    fun startOtgShare(item: OtgUsbBridge.OtgDeviceItem, mode: String) {
        val key = "${item.deviceId}:$mode"
        busyKey = key
        statusBanner = null
        OtgUsbBridge.requestPermission(ctx, item.raw) { granted ->
            if (!granted) {
                busyKey = null
                statusBanner = false to ctx.getString(R.string.tunnel_otg_perm_denied)
                return@requestPermission
            }
            scope.launch {
                val res = withContext(Dispatchers.IO) {
                    runCatching {
                        if (mode == "serial") {
                            OtgUsbBridge.startSerialBridge(ctx, item, baud)
                        } else {
                            OtgUsbBridge.startUsbIpServer(ctx, item)
                        }
                    }
                }
                busyKey = null
                res.onSuccess { bridge ->
                    val ruleId = session.nextTunnelRuleId()
                    OtgUsbBridge.registerBridge(ruleId, bridge) {
                        session.removeTunnel(ruleId)
                    }
                    val ok = session.addReverseTunnel(
                        ruleId = ruleId,
                        remotePort = 0,
                        localHost = "127.0.0.1",
                        localPort = bridge.localPort,
                        kind = mode,
                        label = "OTG · ${item.title}",
                        busid = if (mode == "usbip") bridge.busid else null,
                    )
                    if (ok) {
                        OtgUsbBridge.rememberAutoShare(item.raw, mode, baud, ruleId)
                        statusBanner = true to ctx.getString(R.string.tunnel_shared_to_pc, item.title)
                        otgDevices = OtgUsbBridge.listOtgDevices(ctx)
                    } else {
                        OtgUsbBridge.stopBridge(ruleId)
                        statusBanner = false to ctx.getString(R.string.tunnel_share_failed)
                    }
                }.onFailure { err ->
                    statusBanner = false to (err.message ?: ctx.getString(R.string.tunnel_share_failed))
                }
            }
        }
    }

    val isOverlay = overlayAlpha != null
    val panelAlpha = (overlayAlpha ?: 1f).coerceIn(0.32f, 0.96f)
    val containerBg = if (isOverlay) sessionOverlayColor(panelAlpha, minAlpha = 0.32f) else c.surfaceContainer
    val cardBg = sessionOverlayCardColor(isOverlay, c.surfaceContainerHigh)
    val cardBorder = sessionOverlayBorderColor(isOverlay, c.outlineVariant.copy(alpha = 0.55f))
    val hairline = if (isOverlay) Color.White.copy(alpha = 0.10f) else c.outlineVariant.copy(alpha = 0.45f)
    val copyBg = if (isOverlay) Color.White.copy(alpha = 0.06f) else c.surfaceContainerLowest

    @Composable
    fun ColumnScope.TabContent() {
        statusBanner?.let { (ok, text) ->
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = if (ok) c.primary.copy(alpha = 0.14f) else c.errorContainer.copy(alpha = 0.45f),
                border = BorderStroke(
                    1.dp,
                    if (ok) c.primary.copy(alpha = 0.35f) else c.error.copy(alpha = 0.4f),
                ),
            ) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text,
                        style = MaterialTheme.typography.bodySmall,
                        color = if (ok) c.onSurface else c.error,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(onClick = { statusBanner = null }, modifier = Modifier.size(24.dp)) {
                        Icon(Icons.Outlined.Close, null, modifier = Modifier.size(15.dp))
                    }
                }
            }
        }

        when (activeTab) {
            1 -> {
                // OTG 共享给被控电脑（烧录 / 调试 / USB/IP）
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = cardBg,
                    border = BorderStroke(1.dp, cardBorder),
                ) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            stringResource(R.string.tunnel_otg_intro),
                            style = MaterialTheme.typography.bodySmall,
                            color = c.onSurfaceVariant,
                        )
                        Row(
                            Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            ANDROID_BAUDS.forEach { b ->
                                FilterChip(
                                    selected = baud == b,
                                    onClick = { baud = b },
                                    label = { Text("$b", fontSize = 11.5.sp) },
                                )
                            }
                        }
                    }
                }

                // 若被控端是 Windows 且尚未安装 usbip-win2 驱动，醒目提示原因与解决方法
                if (remoteReport?.platform == "windows" && remoteReport?.usbipClientReady == false) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = Color(0xFFF59E0B).copy(alpha = 0.14f),
                        border = BorderStroke(1.dp, Color(0xFFF59E0B).copy(alpha = 0.45f)),
                    ) {
                        Text(
                            stringResource(R.string.tunnel_pc_driver_missing),
                            style = MaterialTheme.typography.bodySmall,
                            color = c.onSurface,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                        )
                    }
                }

                if (otgDevices.isEmpty()) {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = cardBg,
                        border = BorderStroke(1.dp, cardBorder),
                    ) {
                        Column(
                            Modifier
                                .fillMaxWidth()
                                .padding(18.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Icon(
                                Icons.Outlined.Usb,
                                null,
                                tint = c.onSurfaceVariant,
                                modifier = Modifier.size(28.dp),
                            )
                            Text(
                                stringResource(R.string.tunnel_otg_empty),
                                style = MaterialTheme.typography.bodyMedium,
                                color = c.onSurfaceVariant,
                            )
                            OutlinedButton(onClick = { refreshAll() }) {
                                Icon(Icons.Outlined.Refresh, null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(stringResource(R.string.tunnel_otg_rescan))
                            }
                        }
                    }
                } else {
                    otgDevices.forEach { dev ->
                        val activeRule = rules.firstOrNull {
                            it.direction == "reverse" &&
                                (OtgUsbBridge.activeForRule(it.ruleId)?.let { b ->
                                    b.deviceName == dev.deviceName || b.deviceKey == dev.deviceKey
                                } ?: (it.busid == dev.busid))
                        }
                        val sharedToRemote = activeRule != null
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = cardBg,
                            border = BorderStroke(
                                1.dp,
                                if (sharedToRemote) c.primary.copy(alpha = 0.5f) else cardBorder,
                            ),
                        ) {
                            Column(
                                Modifier
                                    .fillMaxWidth()
                                    .padding(12.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Row(
                                    Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            Text(
                                                dev.title,
                                                style = MaterialTheme.typography.titleSmall,
                                                fontWeight = FontWeight.SemiBold,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f, fill = false),
                                            )
                                            Surface(
                                                shape = RoundedCornerShape(6.dp),
                                                color = c.primary.copy(alpha = 0.14f),
                                            ) {
                                                Text(
                                                    stringResource(usbKindLabelRes(dev.kind)),
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = c.primary,
                                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                                )
                                            }
                                        }
                                        Text(
                                            buildString {
                                                append(dev.vidPidHex.uppercase(Locale.US))
                                                append(" · ")
                                                append(dev.busid)
                                                dev.chip?.let { append(" · ").append(it.displayName) }
                                            },
                                            style = MaterialTheme.typography.bodySmall,
                                            color = c.onSurfaceVariant,
                                        )
                                    }
                                }
                                // 独占使用端切换：在本机使用 <-> 在被控电脑使用（切回本机立即释放 OTG 句柄）
                                YunshuSegmentedBar(
                                    items = listOf(
                                        YunshuSegment(stringResource(R.string.tunnel_otg_use_local)),
                                        YunshuSegment(stringResource(R.string.tunnel_otg_use_remote)),
                                    ),
                                    selectedIndex = if (sharedToRemote) 1 else 0,
                                    onSelect = { idx ->
                                        if (idx == 0 && activeRule != null) {
                                            OtgUsbBridge.forgetAutoShare(dev.raw)
                                            OtgUsbBridge.forgetAutoShareByRule(activeRule.ruleId)
                                            session.removeTunnel(activeRule.ruleId)
                                            OtgUsbBridge.stopBridge(activeRule.ruleId)
                                            statusBanner = true to ctx.getString(R.string.tunnel_otg_returned_local, dev.title)
                                        } else if (idx == 1 && !sharedToRemote && busyKey == null) {
                                            startOtgShare(dev, if (dev.chip != null) "serial" else "usbip")
                                        }
                                    },
                                    showIcons = false,
                                    height = 34.dp,
                                )
                                if (dev.chip != null && !sharedToRemote) {
                                    Row(
                                        Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Button(
                                            onClick = { startOtgShare(dev, "serial") },
                                            enabled = busyKey == null,
                                            modifier = Modifier.weight(1f),
                                        ) {
                                            Icon(Icons.Outlined.Bolt, null, modifier = Modifier.size(16.dp))
                                            Spacer(Modifier.width(5.dp))
                                            Text(stringResource(R.string.tunnel_otg_share_serial), maxLines = 1)
                                        }
                                        FilledTonalButton(
                                            onClick = { startOtgShare(dev, "usbip") },
                                            enabled = busyKey == null,
                                            modifier = Modifier.weight(1f),
                                        ) {
                                            Icon(Icons.Outlined.Usb, null, modifier = Modifier.size(16.dp))
                                            Spacer(Modifier.width(5.dp))
                                            Text(stringResource(R.string.tunnel_otg_share_usbip), maxLines = 1)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            0 -> {
                // 双向内网端口转发
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    ANDROID_PORT_PRESETS.forEach { preset ->
                        FilterChip(
                            selected = false,
                            onClick = {
                                dirReverse = false
                                targetHost = preset.host
                                targetPort = preset.remotePort.toString()
                                listenPort = preset.localPort.toString()
                                ruleLabel = preset.label
                            },
                            label = { Text("${preset.label} :${preset.remotePort}", fontSize = 11.5.sp) },
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = cardBg,
                    border = BorderStroke(1.dp, cardBorder),
                ) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        YunshuSegmentedBar(
                            items = listOf(
                                YunshuSegment(stringResource(R.string.tunnel_dir_forward)),
                                YunshuSegment(stringResource(R.string.tunnel_dir_reverse)),
                            ),
                            selectedIndex = if (dirReverse) 1 else 0,
                            onSelect = { dirReverse = it == 1 },
                            showIcons = false,
                            height = 34.dp,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = targetHost,
                                onValueChange = { targetHost = it },
                                label = { Text(stringResource(R.string.tunnel_target_host)) },
                                singleLine = true,
                                modifier = Modifier.weight(1.4f),
                            )
                            OutlinedTextField(
                                value = targetPort,
                                onValueChange = { targetPort = it.filter { ch -> ch.isDigit() }.take(5) },
                                label = { Text(stringResource(R.string.tunnel_target_port)) },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                modifier = Modifier.weight(1f),
                            )
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = listenPort,
                                onValueChange = { listenPort = it.filter { ch -> ch.isDigit() }.take(5) },
                                label = { Text(stringResource(R.string.tunnel_listen_port)) },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                modifier = Modifier.weight(1f),
                            )
                            OutlinedTextField(
                                value = ruleLabel,
                                onValueChange = { ruleLabel = it },
                                label = { Text(stringResource(R.string.tunnel_label_opt)) },
                                singleLine = true,
                                modifier = Modifier.weight(1.4f),
                            )
                        }
                        Button(
                            onClick = {
                                val tp = targetPort.toIntOrNull()
                                val lp = listenPort.toIntOrNull() ?: 0
                                val h = targetHost.trim().ifEmpty { "127.0.0.1" }
                                if (tp == null || tp !in 1..65535 || lp !in 0..65535) {
                                    statusBanner = false to ctx.getString(R.string.tunnel_invalid_port)
                                    return@Button
                                }
                                val ruleId = session.nextTunnelRuleId()
                                val lbl = ruleLabel.trim().ifEmpty { "$h:$tp" }
                                val ok = if (dirReverse) {
                                    session.addReverseTunnel(ruleId, lp, h, tp, "tcp", lbl, null)
                                } else {
                                    session.addForwardTunnel(ruleId, lp, h, tp, "tcp", lbl)
                                }
                                if (ok) {
                                    ruleLabel = ""
                                    statusBanner = true to ctx.getString(R.string.tunnel_rule_added)
                                } else {
                                    statusBanner = false to ctx.getString(R.string.tunnel_share_failed)
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Icon(Icons.Outlined.Add, null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(stringResource(R.string.tunnel_add_rule))
                        }
                    }
                }
            }

            else -> {
                // 远端电脑的串口与 USB 外设
                val rep = remoteReport
                if (rep == null) {
                    Text(
                        stringResource(R.string.tunnel_scanning),
                        style = MaterialTheme.typography.bodyMedium,
                        color = c.onSurfaceVariant,
                        modifier = Modifier.padding(12.dp),
                    )
                } else {
                    Text(
                        stringResource(R.string.tunnel_remote_serials, rep.serials.size),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    if (rep.serials.isEmpty()) {
                        Text(
                            stringResource(R.string.tunnel_no_serials),
                            style = MaterialTheme.typography.bodySmall,
                            color = c.onSurfaceVariant,
                        )
                    } else {
                        rep.serials.forEach { sp ->
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = cardBg,
                                border = BorderStroke(1.dp, cardBorder),
                            ) {
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Text(
                                            sp.chip?.let { "${sp.port} · $it" } ?: sp.port,
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.SemiBold,
                                        )
                                        Text(
                                            sp.name,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = c.onSurfaceVariant,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    FilledTonalButton(
                                        onClick = {
                                            val reqId = session.shareRemoteDevice("serial", sp.port, baud)
                                            if (reqId > 0) {
                                                busyKey = "r-ser:${sp.port}"
                                                pendingRemoteShare = PendingRemoteShare(reqId, "serial", sp.port, sp.port)
                                            } else {
                                                statusBanner = false to ctx.getString(R.string.tunnel_share_failed)
                                            }
                                        },
                                        enabled = busyKey == null,
                                    ) {
                                        Text(stringResource(R.string.tunnel_map_to_phone))
                                    }
                                }
                            }
                        }
                    }

                    Spacer(Modifier.height(4.dp))
                    Text(
                        stringResource(R.string.tunnel_remote_usbs, rep.usbDevices.size),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    if (rep.usbDevices.isEmpty()) {
                        Text(
                            stringResource(R.string.tunnel_no_usbs),
                            style = MaterialTheme.typography.bodySmall,
                            color = c.onSurfaceVariant,
                        )
                    } else {
                        rep.usbDevices.forEach { u ->
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = cardBg,
                                border = BorderStroke(1.dp, cardBorder),
                            ) {
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            Text(
                                                u.name,
                                                style = MaterialTheme.typography.titleSmall,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f, fill = false),
                                            )
                                            Surface(
                                                shape = RoundedCornerShape(6.dp),
                                                color = c.primary.copy(alpha = 0.14f),
                                            ) {
                                                Text(
                                                    stringResource(usbKindLabelRes(u.kind)),
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = c.primary,
                                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                                )
                                            }
                                        }
                                        Text(
                                            "${u.busid} · %04X:%04X".format(u.vid, u.pid) +
                                                (u.serialPort?.let { " · $it" } ?: ""),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = c.onSurfaceVariant,
                                        )
                                    }
                                    if (u.serialPort != null) {
                                        FilledTonalButton(
                                            onClick = {
                                                val reqId = session.shareRemoteDevice("serial", u.serialPort, baud)
                                                if (reqId > 0) {
                                                    busyKey = "r-ser:${u.serialPort}"
                                                    pendingRemoteShare = PendingRemoteShare(reqId, "serial", u.serialPort, u.serialPort)
                                                } else {
                                                    statusBanner = false to ctx.getString(R.string.tunnel_share_failed)
                                                }
                                            },
                                            enabled = busyKey == null,
                                        ) {
                                            Text(stringResource(R.string.tunnel_map_serial_short))
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    @Composable
    fun ColumnScope.ActiveRulesContent() {
        Text(
            stringResource(R.string.tunnel_active_rules, rules.size),
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
        )
        if (rules.isEmpty()) {
            Text(
                stringResource(R.string.tunnel_no_rules),
                style = MaterialTheme.typography.bodySmall,
                color = c.onSurfaceVariant,
            )
        } else {
            rules.forEach { r ->
                val isFwd = r.direction == "forward"
                val listenHost = if (isFwd) r.localHost.ifBlank { "127.0.0.1" } else "127.0.0.1"
                val listen = if (isFwd) r.localPort else r.remotePort
                val endpoint = "$listenHost:$listen"
                val rfcCmd = "esptool --port ${r.ptyPath ?: "rfc2217://$endpoint?ign_set_control"} chip_id"
                val usbCmd = r.busid?.let {
                    if (listen == 3240) "usbip attach -r $listenHost -b $it"
                    else "usbip --tcp-port $listen attach -r $listenHost -b $it"
                }
                val dotColor = when (r.state) {
                    "active" -> Color(0xFF10B981)
                    "error" -> c.error
                    else -> Color(0xFFF59E0B)
                }
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = cardBg,
                    border = BorderStroke(
                        1.dp,
                        if (r.state == "error") c.error.copy(alpha = 0.45f) else cardBorder,
                    ),
                ) {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Box(
                                Modifier
                                    .size(8.dp)
                                    .clip(CircleShape)
                                    .background(dotColor),
                            )
                            Text(
                                r.label.ifBlank { endpoint },
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            IconButton(
                                onClick = {
                                    OtgUsbBridge.forgetAutoShareByRule(r.ruleId)
                                    session.removeTunnel(r.ruleId)
                                    OtgUsbBridge.stopBridge(r.ruleId)
                                },
                                modifier = Modifier.size(28.dp),
                            ) {
                                Icon(
                                    Icons.Outlined.DeleteOutline,
                                    stringResource(R.string.tunnel_stop),
                                    tint = c.error,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                        Text(
                            if (isFwd) {
                                "${r.remoteHost}:${r.remotePort} → $endpoint"
                            } else {
                                "${r.localHost}:${r.localPort} → PC $endpoint"
                            } + (if (r.usbipAttached == true) " · USB 已挂载" else ""),
                            style = MaterialTheme.typography.bodySmall,
                            fontFamily = FontFamily.Monospace,
                            color = c.onSurfaceVariant,
                        )
                        r.ptyPath?.let { pty ->
                            TunnelCopyRow("PTY: $pty", copyBg, cardBorder) { copyText(pty) }
                        }
                        if (r.kind == "serial" && listen > 0) {
                            TunnelCopyRow(rfcCmd, copyBg, cardBorder) { copyText(rfcCmd) }
                        }
                        if (r.kind == "usbip" && r.usbipAttached != true && usbCmd != null && listen > 0) {
                            TunnelCopyRow(usbCmd, copyBg, cardBorder) { copyText(usbCmd) }
                        }
                        r.error?.let { err ->
                            Text(err, style = MaterialTheme.typography.bodySmall, color = c.error)
                        }
                    }
                }
            }
        }
    }

    if (isInline) {
        Column(
            modifier = modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(Modifier.size(7.dp).clip(CircleShape).background(Color(0xFF10B981)))
                Text(
                    stringResource(R.string.tunnel_connected),
                    style = MaterialTheme.typography.labelSmall,
                    color = Color(0xFF10B981),
                )
                Text(
                    hostName.ifBlank { session.code },
                    style = MaterialTheme.typography.bodySmall,
                    color = c.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = { refreshAll() }, modifier = Modifier.size(30.dp)) {
                    Icon(
                        Icons.Outlined.Refresh,
                        stringResource(R.string.tunnel_refresh),
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
            YunshuSegmentedBar(
                items = listOf(
                    YunshuSegment(stringResource(R.string.tunnel_tab_ports), Icons.Outlined.Router),
                    YunshuSegment(stringResource(R.string.tunnel_tab_otg), Icons.Outlined.Usb),
                    YunshuSegment(stringResource(R.string.tunnel_tab_remote), Icons.Outlined.Terminal),
                ),
                selectedIndex = activeTab,
                onSelect = { activeTab = it },
                showIcons = false,
                height = 34.dp,
            )
            TabContent()
            HorizontalDivider(color = hairline)
            ActiveRulesContent()
        }
        return
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        Box(
            Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = if (isOverlay) 0.12f * panelAlpha else 0.32f))
                .clickable(remember { MutableInteractionSource() }, indication = null, onClick = onDismiss)
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .imePadding()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            contentAlignment = Alignment.Center,
        ) {
            BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                val compactHeight = maxHeight < 460.dp
                val wideLandscape = maxWidth >= 640.dp
                Surface(
                    shape = RoundedCornerShape(if (compactHeight) 18.dp else 24.dp),
                    color = containerBg,
                    border = BorderStroke(
                        1.dp,
                        if (isOverlay) Color.White.copy(alpha = 0.14f) else c.outlineVariant.copy(alpha = 0.7f),
                    ),
                    modifier = Modifier
                        .fillMaxWidth(if (wideLandscape) 0.96f else 0.97f)
                        .widthIn(max = if (wideLandscape) 820.dp else 600.dp)
                        .fillMaxHeight(if (compactHeight) 0.96f else 0.88f)
                        .clickable(remember { MutableInteractionSource() }, indication = null) {},
                ) {
                    Column(Modifier.fillMaxWidth()) {
                        // 顶栏
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .padding(
                                    start = 14.dp,
                                    end = 6.dp,
                                    top = if (compactHeight) 8.dp else 12.dp,
                                    bottom = if (compactHeight) 6.dp else 10.dp,
                                ),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Box(
                                Modifier
                                    .size(if (compactHeight) 32.dp else 36.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(c.primary.copy(alpha = 0.14f)),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Outlined.Usb, null, tint = c.primary, modifier = Modifier.size(19.dp))
                            }
                            Column(Modifier.weight(1f)) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Text(
                                        hostName.ifBlank { session.code },
                                        style = MaterialTheme.typography.titleMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        Box(Modifier.size(7.dp).clip(CircleShape).background(Color(0xFF10B981)))
                                        Text(
                                            stringResource(R.string.tunnel_connected),
                                            style = MaterialTheme.typography.labelSmall,
                                            color = Color(0xFF10B981),
                                        )
                                    }
                                }
                                Text(
                                    stringResource(R.string.tunnel_title),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = c.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            IconButton(onClick = { refreshAll() }) {
                                Icon(Icons.Outlined.Refresh, stringResource(R.string.tunnel_refresh))
                            }
                            IconButton(onClick = onDismiss) {
                                Icon(Icons.Outlined.Close, stringResource(R.string.close))
                            }
                        }

                        // 分段切换
                        Box(Modifier.padding(horizontal = 14.dp, vertical = if (compactHeight) 2.dp else 4.dp)) {
                            YunshuSegmentedBar(
                                items = listOf(
                                    YunshuSegment(stringResource(R.string.tunnel_tab_ports), Icons.Outlined.Router),
                                    YunshuSegment(stringResource(R.string.tunnel_tab_otg), Icons.Outlined.Usb),
                                    YunshuSegment(stringResource(R.string.tunnel_tab_remote), Icons.Outlined.Terminal),
                                ),
                                selectedIndex = activeTab,
                                onSelect = { activeTab = it },
                                showIcons = false,
                                height = if (compactHeight) 34.dp else 38.dp,
                            )
                        }

                        HorizontalDivider(
                            Modifier.padding(top = if (compactHeight) 6.dp else 8.dp),
                            color = hairline,
                        )

                        if (wideLandscape) {
                            Row(Modifier.weight(1f).fillMaxWidth()) {
                                Column(
                                    Modifier
                                        .weight(1.15f)
                                        .fillMaxHeight()
                                        .verticalScroll(rememberScrollState())
                                        .padding(horizontal = 14.dp, vertical = 10.dp),
                                    verticalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    TabContent()
                                }
                                VerticalDivider(thickness = 0.75.dp, color = hairline)
                                Column(
                                    Modifier
                                        .weight(0.85f)
                                        .fillMaxHeight()
                                        .verticalScroll(rememberScrollState())
                                        .padding(horizontal = 14.dp, vertical = 10.dp),
                                    verticalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    ActiveRulesContent()
                                }
                            }
                        } else {
                            Column(
                                Modifier
                                    .weight(1f)
                                    .verticalScroll(rememberScrollState())
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                TabContent()
                                HorizontalDivider(color = hairline)
                                ActiveRulesContent()
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TunnelCopyRow(
    text: String,
    bg: Color = MaterialTheme.colorScheme.surfaceContainerLowest,
    border: Color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f),
    onCopy: () -> Unit,
) {
    val c = MaterialTheme.colorScheme
    Surface(
        onClick = onCopy,
        shape = RoundedCornerShape(9.dp),
        color = bg,
        border = BorderStroke(1.dp, border),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 9.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text,
                style = MaterialTheme.typography.labelSmall,
                fontFamily = FontFamily.Monospace,
                color = c.onSurface,
                modifier = Modifier.weight(1f),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Icon(Icons.Outlined.ContentCopy, null, tint = c.primary, modifier = Modifier.size(14.dp))
        }
    }
}
