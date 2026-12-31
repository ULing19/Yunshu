package app.airhand.android.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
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
import androidx.compose.runtime.Composable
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
import app.airhand.android.R
import app.airhand.android.controller.RemoteSession
import app.airhand.android.core.OtgUsbBridge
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

/**
 * Android 端双向内网端口转发 + 免 Root USB-OTG 烧录/外设共享中心：
 * 1) OTG 共享给电脑：手机/平板插上 ESP32/STM32/Arduino/CH340/CP210x/FTDI/ST-LINK/J-Link/U 盘，
 *    免 Root 直接共享到正在控制的 Windows / macOS / Linux 电脑进行远程烧录与调试；
 * 2) 内网端口转发：正向（远端/远端局域网 -> 手机本机）与反向（手机 -> 电脑）TCP 映射；
 * 3) 远端外设：查看并一键映射被控电脑上的串口与 USB 外设。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TunnelToolsDialog(
    session: RemoteSession,
    onDismiss: () -> Unit,
) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val rules by session.tunnelRules.collectAsState()
    val hostName by session.hostName.collectAsState()
    val c = MaterialTheme.colorScheme

    var activeTab by remember { mutableIntStateOf(0) } // 0 = OTG, 1 = Ports, 2 = Remote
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

    // 记录远端串口映射请求（收到 deviceShared 后自动建立正向端口映射）
    var pendingRemoteShare by remember { mutableStateOf<Triple<String, String, String>?>(null) }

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
                    val kind = msg.optString("kind")
                    val id = msg.optString("id")
                    if (pending.first != kind || pending.second != id) return@collect
                    pendingRemoteShare = null
                    busyKey = null
                    val ok = msg.optBoolean("ok", false)
                    val port = msg.optInt("port", 0)
                    if (!ok || port <= 0) {
                        statusBanner = false to (msg.optString("error").ifBlank { ctx.getString(R.string.tunnel_share_failed) })
                    } else {
                        val ruleId = session.nextTunnelRuleId()
                        session.addForwardTunnel(
                            ruleId = ruleId,
                            localPort = 0,
                            remoteHost = "127.0.0.1",
                            remotePort = port,
                            kind = kind,
                            label = pending.third,
                        )
                        statusBanner = true to ctx.getString(R.string.tunnel_mapped_ok, pending.third)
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
                    OtgUsbBridge.registerBridge(ruleId, bridge)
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

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            shape = RoundedCornerShape(24.dp),
            color = c.surfaceContainer,
            border = BorderStroke(1.dp, c.outlineVariant.copy(alpha = 0.7f)),
            modifier = Modifier
                .fillMaxWidth(0.95f)
                .widthIn(max = 620.dp)
                .fillMaxHeight(0.88f),
        ) {
            Column(Modifier.fillMaxWidth()) {
                // 顶栏
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(
                        Modifier
                            .size(36.dp)
                            .clip(RoundedCornerShape(11.dp))
                            .background(c.primary.copy(alpha = 0.14f)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Outlined.Usb, null, tint = c.primary, modifier = Modifier.size(20.dp))
                    }
                    Column(Modifier.weight(1f)) {
                        Text(
                            stringResource(R.string.tunnel_title),
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            stringResource(R.string.tunnel_subtitle, hostName.ifBlank { session.code }),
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
                Box(Modifier.padding(horizontal = 14.dp, vertical = 4.dp)) {
                    YunshuSegmentedBar(
                        items = listOf(
                            YunshuSegment(stringResource(R.string.tunnel_tab_otg), Icons.Outlined.Usb),
                            YunshuSegment(stringResource(R.string.tunnel_tab_ports), Icons.Outlined.Router),
                            YunshuSegment(stringResource(R.string.tunnel_tab_remote), Icons.Outlined.Terminal),
                        ),
                        selectedIndex = activeTab,
                        onSelect = { activeTab = it },
                        showIcons = false,
                        height = 38.dp,
                    )
                }

                HorizontalDivider(
                    Modifier.padding(top = 8.dp),
                    color = c.outlineVariant.copy(alpha = 0.45f),
                )

                Column(
                    Modifier
                        .weight(1f)
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    statusBanner?.let { (ok, text) ->
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = if (ok) c.primary.copy(alpha = 0.12f) else c.errorContainer.copy(alpha = 0.45f),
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
                        0 -> {
                            // OTG 共享给被控电脑（烧录 / 调试 / USB/IP）
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = c.surfaceContainerHigh,
                                border = BorderStroke(1.dp, c.outlineVariant.copy(alpha = 0.55f)),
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

                            if (otgDevices.isEmpty()) {
                                Surface(
                                    shape = RoundedCornerShape(14.dp),
                                    color = c.surfaceContainerHigh.copy(alpha = 0.7f),
                                    border = BorderStroke(1.dp, c.outlineVariant.copy(alpha = 0.45f)),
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
                                    Surface(
                                        shape = RoundedCornerShape(14.dp),
                                        color = c.surfaceContainerHigh,
                                        border = BorderStroke(1.dp, c.outlineVariant.copy(alpha = 0.6f)),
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
                                                    Text(
                                                        dev.title,
                                                        style = MaterialTheme.typography.titleSmall,
                                                        fontWeight = FontWeight.SemiBold,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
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
                                            Row(
                                                Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            ) {
                                                if (dev.chip != null) {
                                                    Button(
                                                        onClick = { startOtgShare(dev, "serial") },
                                                        enabled = busyKey == null,
                                                        modifier = Modifier.weight(1f),
                                                    ) {
                                                        Icon(Icons.Outlined.Bolt, null, modifier = Modifier.size(16.dp))
                                                        Spacer(Modifier.width(5.dp))
                                                        Text(stringResource(R.string.tunnel_otg_share_serial), maxLines = 1)
                                                    }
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

                        1 -> {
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
                                color = c.surfaceContainerHigh,
                                border = BorderStroke(1.dp, c.outlineVariant.copy(alpha = 0.55f)),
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
                                            color = c.surfaceContainerHigh,
                                            border = BorderStroke(1.dp, c.outlineVariant.copy(alpha = 0.55f)),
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
                                                        busyKey = "r-ser:${sp.port}"
                                                        pendingRemoteShare = Triple("serial", sp.port, sp.port)
                                                        session.shareRemoteDevice("serial", sp.port, baud)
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
                                            color = c.surfaceContainerHigh,
                                            border = BorderStroke(1.dp, c.outlineVariant.copy(alpha = 0.55f)),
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
                                                        u.name,
                                                        style = MaterialTheme.typography.titleSmall,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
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
                                                            busyKey = "r-ser:${u.serialPort}"
                                                            pendingRemoteShare = Triple("serial", u.serialPort, u.serialPort)
                                                            session.shareRemoteDevice("serial", u.serialPort, baud)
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

                    // 活跃隧道与已共享设备列表（全 Tab 可见）
                    HorizontalDivider(color = c.outlineVariant.copy(alpha = 0.45f))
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
                            val listen = if (isFwd) r.localPort else r.remotePort
                            val endpoint = "127.0.0.1:$listen"
                            val rfcCmd = "esptool --port ${r.ptyPath ?: "rfc2217://$endpoint?ign_set_control"} chip_id"
                            val usbCmd = r.busid?.let { "usbip attach -r 127.0.0.1 -P $listen -b $it" }
                            val dotColor = when (r.state) {
                                "active" -> Color(0xFF10B981)
                                "error" -> c.error
                                else -> Color(0xFFF59E0B)
                            }
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = c.surfaceContainerHigh,
                                border = BorderStroke(
                                    1.dp,
                                    if (r.state == "error") c.error.copy(alpha = 0.45f) else c.outlineVariant.copy(alpha = 0.55f),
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
                                        TunnelCopyRow("PTY: $pty") { copyText(pty) }
                                    }
                                    if (r.kind == "serial" && listen > 0) {
                                        TunnelCopyRow(rfcCmd) { copyText(rfcCmd) }
                                    }
                                    if (r.kind == "usbip" && r.usbipAttached != true && usbCmd != null && listen > 0) {
                                        TunnelCopyRow(usbCmd) { copyText(usbCmd) }
                                    }
                                    r.error?.let { err ->
                                        Text(err, style = MaterialTheme.typography.bodySmall, color = c.error)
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
private fun TunnelCopyRow(text: String, onCopy: () -> Unit) {
    val c = MaterialTheme.colorScheme
    Surface(
        onClick = onCopy,
        shape = RoundedCornerShape(9.dp),
        color = c.surfaceContainerLowest,
        border = BorderStroke(1.dp, c.outlineVariant.copy(alpha = 0.45f)),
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
