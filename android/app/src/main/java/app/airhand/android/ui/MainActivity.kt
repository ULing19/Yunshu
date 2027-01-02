package app.airhand.android.ui

import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ScreenShare
import androidx.compose.material.icons.automirrored.outlined.ScreenShare
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Devices
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.airhand.android.AirhandApp
import app.airhand.android.BuildConfig
import app.airhand.android.R
import app.airhand.android.controller.RemoteSession
import app.airhand.android.core.AirhandInvite
import app.airhand.android.core.CrashLog
import app.airhand.android.core.QrInvite
import app.airhand.android.core.UpdateState
import app.airhand.android.host.HostState
import app.airhand.android.ui.phone.ConnectTab
import app.airhand.android.ui.phone.SettingsTab
import app.airhand.android.ui.phone.ShareTab
import app.airhand.android.ui.phone.TransferTab
import app.airhand.android.ui.session.SessionActivity
import app.airhand.android.ui.theme.AirhandTheme
import app.airhand.android.ui.theme.Brand
import app.airhand.android.ui.theme.resolveDarkTheme
import app.airhand.android.ui.tv.TvActivity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 手机 / 平板主界面（4 个清晰职责分离页签）：
 * * **远程**：连接控制码、无线副屏、常用设备列表；
 * * **传文件**：原生 ScanDrop 扫码快传（不跳浏览器）、远控直连状态、可点击打开的持久化传输记录；
 * * **共享**：被控端控制码、配对分享与系统权限；
 * * **设置**：5 大规整分类设置。
 */
class MainActivity : ComponentActivity() {
    private val tab = mutableIntStateOf(TAB_DEVICES)
    private val pendingAuthQr = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (AirhandApp.isTv(this)) {
            startActivity(Intent(this, TvActivity::class.java))
            finish()
            return
        }
        if (savedInstanceState != null) {
            tab.intValue = savedInstanceState.getInt(EXTRA_TAB, TAB_DEVICES)
        } else intent?.let {
            tab.intValue = it.getIntExtra(EXTRA_TAB, tab.intValue)
            handleInviteIntent(it)
        }
        AirhandApp.instance.updater.observeInstallation(this)
        enableEdgeToEdge()
        setContent {
            val settings by AirhandApp.instance.settings.flow.collectAsState()
            val account by AirhandApp.instance.account.state.collectAsState()
            val prefs = remember { getSharedPreferences("airhand_pw_prompt", MODE_PRIVATE) }
            var pwSkipVersion by remember { mutableIntStateOf(0) }
            // 首次登录（还没有设置密码）时进入设置密码页；点“稍后设置”后记住，不再自动弹出。
            val pwPromptSkipped = remember(account.userId, pwSkipVersion) {
                account.userId.isNotBlank() && prefs.getBoolean("skipped_${account.userId}", false)
            }
            val needsSetPassword = account.enabled && account.loggedIn && !account.passwordSet && !pwPromptSkipped
            AirhandTheme(dark = resolveDarkTheme(settings.themeMode)) {
                FullScreenToolOverlayHost {
                    if (account.enabled && !account.loggedIn) {
                        AuthScreen(
                            onAuthenticated = {},
                        )
                    } else if (needsSetPassword) {
                        SetPasswordScreen(
                            onDone = {},
                            onSkip = {
                                prefs.edit().putBoolean("skipped_${account.userId}", true).apply()
                                pwSkipVersion++
                            },
                        )
                    } else {
                        PhoneHome(
                            tab = tab.intValue,
                            onTab = { tab.intValue = it },
                            pendingAuthQrId = pendingAuthQr.value,
                            onRequestAuthQr = { pendingAuthQr.value = it },
                            onClearAuthQr = { pendingAuthQr.value = null },
                        )
                    }
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putInt(EXTRA_TAB, tab.intValue)
        super.onSaveInstanceState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.hasExtra(EXTRA_TAB)) tab.intValue = intent.getIntExtra(EXTRA_TAB, TAB_CONNECT)
        handleInviteIntent(intent)
    }

    private fun handleInviteIntent(intent: Intent) {
        val raw = intent.dataString ?: return
        val inv = QrInvite.parse(raw) ?: return
        if (!AirhandApp.instance.account.isAuthenticatedLocal()) {
            Toast.makeText(this, R.string.auth_login_required_toast, Toast.LENGTH_SHORT).show()
            return
        }
        val err = applyAirhandInvite(
            context = this,
            invite = inv,
            onSwitchTab = { tab.intValue = it },
            onMessage = { msg -> Toast.makeText(this, msg, Toast.LENGTH_SHORT).show() },
            onAuthQr = { pendingAuthQr.value = it },
        )
        if (err != null) {
            Toast.makeText(this, err, Toast.LENGTH_SHORT).show()
        }
    }

    companion object {
        const val EXTRA_TAB = "tab"
        const val TAB_CONNECT = 0
        const val TAB_DEVICES = 1
        const val TAB_TRANSFER = 2
        const val TAB_SHARE = 3
        const val TAB_SETTINGS = 4
    }
}

/**
 * 全应用统一二维码/配置码导入处理：
 * * ScanDrop 房间码直接写入手机端并接入内置客户端（不再跳转外部浏览器）；
 * * 同时自动保存 ScanDrop 服务地址，后续可直接创建房间。
 */
fun applyAirhandInvite(
    context: android.content.Context,
    invite: AirhandInvite,
    onSwitchTab: (Int) -> Unit,
    onMessage: (String) -> Unit,
    onAuthQr: (String) -> Unit = {},
): String? {
    val app = AirhandApp.instance
    val privateLocked = BuildConfig.LOCK_SERVERS || BuildConfig.AUTH_URL.isNotBlank()
    return when (invite) {
        is AirhandInvite.AuthQr -> {
            onAuthQr(invite.qrId)
            null
        }
        is AirhandInvite.Server -> {
            if (privateLocked) {
                return context.getString(R.string.qr_invalid)
            }
            app.updateSettings {
                it.copy(server = invite.addr, fingerprint = invite.fp, trustedServer = "", trustedFp = "")
            }
            onMessage(context.getString(R.string.qr_server_imported))
            null
        }
        is AirhandInvite.Device -> {
            if (!privateLocked && !invite.server.isNullOrBlank() && invite.server != app.settings.value.server) {
                app.updateSettings {
                    it.copy(
                        server = invite.server,
                        fingerprint = invite.fp ?: "",
                        trustedServer = "",
                        trustedFp = "",
                    )
                }
            }
            var joinedDrop = false
            if (!invite.sdRoom.isNullOrBlank() && !invite.sdKey.isNullOrBlank()) {
                val dropErr = app.scandrop.joinRoomByCredentials(invite.sdRoom, invite.sdKey)
                joinedDrop = dropErr == null
            }
            onSwitchTab(MainActivity.TAB_CONNECT)
            app.startSession(invite.code, viewOnly = false, pairing = invite.pairing)
            if (joinedDrop) {
                onMessage(context.getString(R.string.qr_unified_paired_notice))
            }
            null
        }
        is AirhandInvite.WebDav -> {
            if (privateLocked) {
                return context.getString(R.string.qr_invalid)
            }
            app.updateSettings(skipAutoSync = true) {
                it.copy(
                    webdavUrl = invite.url,
                    webdavUser = invite.username ?: it.webdavUser,
                    webdavPassword = invite.password ?: it.webdavPassword,
                    webdavRemoteFile = invite.remoteFile ?: it.webdavRemoteFile,
                )
            }
            onMessage(context.getString(R.string.qr_webdav_imported))
            null
        }
        is AirhandInvite.ScanDropServer -> {
            if (privateLocked) {
                return context.getString(R.string.qr_invalid)
            }
            app.updateSettings(skipAutoSync = true) { it.copy(scandropUrl = invite.url) }
            onMessage(context.getString(R.string.qr_scandrop_imported))
            onSwitchTab(MainActivity.TAB_TRANSFER)
            null
        }
        is AirhandInvite.ScanDropRoom -> {
            app.scandrop.joinScannedRoom(invite) { error ->
                if (error != null) {
                    onMessage(error)
                } else {
                    onMessage(context.getString(R.string.scandrop_joined_notice))
                    onSwitchTab(MainActivity.TAB_TRANSFER)
                }
            }
            null
        }
    }
}

@Composable
private fun TabLabel(label: Int, shortLabel: Int = label, selected: Boolean = false) {
    val config = LocalConfiguration.current
    val compact = compactPhoneLayout()
    val fullText = stringResource(label)
    Text(
        if (compact) stringResource(shortLabel) else fullText,
        fontSize = if (compact && config.fontScale > 1.15f) 11.sp else 11.5.sp,
        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
        maxLines = 1,
        modifier = Modifier.clearAndSetSemantics { contentDescription = fullText },
    )
}

@Composable
private fun PhoneHome(
    tab: Int,
    onTab: (Int) -> Unit,
    pendingAuthQrId: String?,
    onRequestAuthQr: (String) -> Unit,
    onClearAuthQr: () -> Unit,
) {
    val app = AirhandApp.instance
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val host by HostState.flow.collectAsState()
    val dropState by app.scandrop.state.collectAsState()
    val session by app.session.collectAsState()

    val handleInvite: (AirhandInvite) -> String? = remember(ctx, onTab, snackbar, scope, onRequestAuthQr) {
        { inv ->
            applyAirhandInvite(
                context = ctx,
                invite = inv,
                onSwitchTab = onTab,
                onMessage = { msg -> scope.launch { snackbar.showSnackbar(msg) } },
                onAuthQr = onRequestAuthQr,
            )
        }
    }

    if (!pendingAuthQrId.isNullOrBlank()) {
        AuthQrConfirmDialog(
            qrId = pendingAuthQrId,
            onResult = { msg -> scope.launch { snackbar.showSnackbar(msg) } },
            onDismiss = onClearAuthQr,
        )
    }

    // 连上了（或者在等对方上线时对方上线了）：打开远程画面（若用户主动挂起后台则不自动抢回前台）
    LaunchedEffect(session) {
        val s = session ?: return@LaunchedEffect
        var opened = app.sessionSuspended.value
        s.phase.collect { p ->
            if (p is RemoteSession.Phase.Live && !opened && !app.sessionSuspended.value) {
                opened = true
                ctx.startActivity(Intent(ctx, SessionActivity::class.java))
            }
        }
    }

    // 自动检查更新（打开了的话，最多 6 小时一次）
    LaunchedEffect(Unit) {
        app.updater.autoCheck()
        app.updater.state.collect { st ->
            if (st is UpdateState.Available && app.updater.announce(st.release)) {
                val r = snackbar.showSnackbar(
                    ctx.getString(R.string.update_found, st.release.version),
                    ctx.getString(R.string.update_now),
                    withDismissAction = true,
                    duration = SnackbarDuration.Long,
                )
                if (r == SnackbarResult.ActionPerformed) app.updater.install(ctx)
            }
        }
    }

    // 之前意外退出过：提示查看崩溃日志
    LaunchedEffect(Unit) {
        CrashLog.unseen.first { it }
        withContext(Dispatchers.IO) { CrashLog.markSeen() }
        val r = snackbar.showSnackbar(
            ctx.getString(R.string.crash_log_notice),
            ctx.getString(R.string.crash_log_view),
            withDismissAction = true,
            duration = SnackbarDuration.Long,
        )
        if (r == SnackbarResult.ActionPerformed) onTab(MainActivity.TAB_SETTINGS)
    }

    val useTabletRail = isTabletLayout()
    val useLandscapeRail = !useTabletRail && isPhoneLandscape()
    val useRail = useTabletRail || useLandscapeRail
    val activePhase = session?.phase?.collectAsState()?.value
    val activeHostName = session?.hostName?.collectAsState()?.value.orEmpty()
    val showRailSessionCard = session != null && (
        activePhase is RemoteSession.Phase.Live || activePhase is RemoteSession.Phase.Reconnecting
    )

    @Composable
    fun RailActiveSessionCard(compact: Boolean = false) {
        val s = session ?: return
        val reconnecting = activePhase is RemoteSession.Phase.Reconnecting
        val label = activeHostName.ifBlank { s.directAddr ?: s.code }
        val statusRes = if (reconnecting) R.string.rail_session_reconnecting else R.string.rail_session_live
        val dotColor = if (reconnecting) Color(0xFFFBBF24) else Color(0xFF4ADE80)
        Surface(
            onClick = { ctx.startActivity(Intent(ctx, SessionActivity::class.java)) },
            shape = RoundedCornerShape(12.dp),
            color = Color.Transparent,
            shadowElevation = 2.dp,
            modifier = Modifier
                .width(if (compact) 60.dp else 68.dp)
                .padding(top = if (compact) 2.dp else 4.dp),
        ) {
            Column(
                modifier = Modifier
                    .background(
                        Brush.linearGradient(
                            listOf(Color(0xFF1565F0), Color(0xFF00B8A9)),
                        ),
                    )
                    .padding(horizontal = 6.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        Box(Modifier.size(5.5.dp).clip(CircleShape).background(dotColor))
                        Text(
                            stringResource(statusRes),
                            color = Color.White,
                            fontSize = 9.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                    Icon(
                        Icons.Outlined.Close,
                        contentDescription = stringResource(R.string.disconnect),
                        tint = Color.White.copy(alpha = 0.85f),
                        modifier = Modifier
                            .size(13.dp)
                            .clip(CircleShape)
                            .clickable { app.endSession(s) },
                    )
                }
                Text(
                    label,
                    color = Color.White,
                    fontSize = 9.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        snackbarHost = { SnackbarHost(snackbar) },
        bottomBar = {
            if (!useRail) {
                val navColors = NavigationBarItemDefaults.colors(
                    selectedIconColor = MaterialTheme.colorScheme.primary,
                    selectedTextColor = MaterialTheme.colorScheme.primary,
                    indicatorColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.14f),
                    unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Column {
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .height(0.75.dp)
                            .background(MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f)),
                    )
                    NavigationBar(containerColor = MaterialTheme.colorScheme.surfaceContainerLow, tonalElevation = 0.dp) {
                        NavigationBarItem(
                            selected = tab == MainActivity.TAB_DEVICES,
                            onClick = { onTab(MainActivity.TAB_DEVICES) },
                            colors = navColors,
                            icon = { Icon(if (tab == MainActivity.TAB_DEVICES) Icons.Filled.Devices else Icons.Outlined.Devices, null) },
                            label = { TabLabel(R.string.tab_devices, R.string.tab_devices_short, tab == MainActivity.TAB_DEVICES) },
                        )
                        NavigationBarItem(
                            selected = tab == MainActivity.TAB_CONNECT,
                            onClick = { onTab(MainActivity.TAB_CONNECT) },
                            colors = navColors,
                            icon = { Icon(if (tab == MainActivity.TAB_CONNECT) Icons.Filled.Bolt else Icons.Outlined.Bolt, null) },
                            label = { TabLabel(R.string.tab_connect, R.string.tab_home_short, tab == MainActivity.TAB_CONNECT) },
                        )
                        NavigationBarItem(
                            selected = tab == MainActivity.TAB_TRANSFER,
                            onClick = { onTab(MainActivity.TAB_TRANSFER) },
                            colors = navColors,
                            icon = {
                                BadgedBox(badge = { if (dropState.connected) Badge(containerColor = Brand.good) }) {
                                    Icon(if (tab == MainActivity.TAB_TRANSFER) Icons.Filled.SwapHoriz else Icons.Outlined.SwapHoriz, null)
                                }
                            },
                            label = { TabLabel(R.string.tab_transfer, R.string.transfer_files, tab == MainActivity.TAB_TRANSFER) },
                        )
                        NavigationBarItem(
                            selected = tab == MainActivity.TAB_SHARE,
                            onClick = { onTab(MainActivity.TAB_SHARE) },
                            colors = navColors,
                            icon = {
                                BadgedBox(badge = { if (host.running) Badge(containerColor = Brand.good) }) {
                                    @Suppress("DEPRECATION")
                                    Icon(
                                        if (tab == MainActivity.TAB_SHARE) Icons.AutoMirrored.Filled.ScreenShare
                                        else Icons.AutoMirrored.Outlined.ScreenShare,
                                        null,
                                    )
                                }
                            },
                            label = { TabLabel(R.string.tab_share, selected = tab == MainActivity.TAB_SHARE) },
                        )
                        NavigationBarItem(
                            selected = tab == MainActivity.TAB_SETTINGS,
                            onClick = { onTab(MainActivity.TAB_SETTINGS) },
                            colors = navColors,
                            icon = { Icon(if (tab == MainActivity.TAB_SETTINGS) Icons.Filled.Settings else Icons.Outlined.Settings, null) },
                            label = { TabLabel(R.string.tab_settings, R.string.tab_settings_short, tab == MainActivity.TAB_SETTINGS) },
                        )
                    }
                }
            }
        },
    ) { padding ->
        fun visualOrder(t: Int): Int = when (t) {
            MainActivity.TAB_DEVICES -> 0
            MainActivity.TAB_CONNECT -> 1
            MainActivity.TAB_TRANSFER -> 2
            MainActivity.TAB_SHARE -> 3
            else -> 4
        }
        val contentHost: @Composable (Modifier) -> Unit = { contentMod ->
            AnimatedContent(
                targetState = tab,
                transitionSpec = {
                    val forward = visualOrder(targetState) > visualOrder(initialState)
                    val enterSlide = slideInHorizontally(tween(260, easing = FastOutSlowInEasing)) {
                        if (forward) it / 10 else -it / 10
                    }
                    val exitSlide = slideOutHorizontally(tween(180, easing = FastOutSlowInEasing)) {
                        if (forward) -it / 12 else it / 12
                    }
                    (enterSlide + fadeIn(tween(240, easing = FastOutSlowInEasing)))
                        .togetherWith(exitSlide + fadeOut(tween(150, easing = FastOutSlowInEasing)))
                },
                modifier = contentMod,
                label = "homeTabSharedAxis",
            ) { activeTab ->
                when (activeTab) {
                    MainActivity.TAB_DEVICES -> ConnectTab(
                        modifier = Modifier.fillMaxSize(),
                        snackbar = snackbar,
                        onOpenSettings = { onTab(MainActivity.TAB_SETTINGS) },
                        onScannedInvite = handleInvite,
                        devicesOnly = true,
                        onOpenDevices = { onTab(MainActivity.TAB_DEVICES) },
                        onOpenConnect = { onTab(MainActivity.TAB_CONNECT) },
                    )
                    MainActivity.TAB_TRANSFER -> TransferTab(
                        modifier = Modifier.fillMaxSize(),
                        snackbar = snackbar,
                        onOpenSettings = { onTab(MainActivity.TAB_SETTINGS) },
                        onScannedInvite = handleInvite,
                    )
                    MainActivity.TAB_SHARE -> ShareTab(Modifier.fillMaxSize(), snackbar)
                    MainActivity.TAB_SETTINGS -> SettingsTab(Modifier.fillMaxSize(), snackbar, onScannedInvite = handleInvite)
                    else -> ConnectTab(
                        modifier = Modifier.fillMaxSize(),
                        snackbar = snackbar,
                        onOpenSettings = { onTab(MainActivity.TAB_SETTINGS) },
                        onScannedInvite = handleInvite,
                        devicesOnly = false,
                        onOpenDevices = { onTab(MainActivity.TAB_DEVICES) },
                        onOpenConnect = { onTab(MainActivity.TAB_CONNECT) },
                    )
                }
            }
        }
        if (useTabletRail) {
            // 真平板 / 展开折叠屏：UU 远程 Pad 版左侧常驻导航轨，设备首位、我的/设置沉底
            Row(Modifier.fillMaxSize().padding(padding)) {
                val railColors = NavigationRailItemDefaults.colors(
                    selectedIconColor = MaterialTheme.colorScheme.primary,
                    selectedTextColor = MaterialTheme.colorScheme.primary,
                    indicatorColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.15f),
                    unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                NavigationRail(
                    containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                    windowInsets = WindowInsets(0, 0, 0, 0),
                    header = {
                        Column(
                            modifier = Modifier.padding(top = 12.dp, bottom = 10.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Logo(32.dp)
                            if (showRailSessionCard) {
                                RailActiveSessionCard(compact = false)
                            }
                        }
                    },
                ) {
                    Spacer(Modifier.height(4.dp))
                    NavigationRailItem(
                        selected = tab == MainActivity.TAB_DEVICES,
                        onClick = { onTab(MainActivity.TAB_DEVICES) },
                        colors = railColors,
                        icon = { Icon(if (tab == MainActivity.TAB_DEVICES) Icons.Filled.Devices else Icons.Outlined.Devices, null) },
                        label = { TabLabel(R.string.tab_devices, R.string.tab_devices_short, tab == MainActivity.TAB_DEVICES) },
                    )
                    NavigationRailItem(
                        selected = tab == MainActivity.TAB_CONNECT,
                        onClick = { onTab(MainActivity.TAB_CONNECT) },
                        colors = railColors,
                        icon = { Icon(if (tab == MainActivity.TAB_CONNECT) Icons.Filled.Bolt else Icons.Outlined.Bolt, null) },
                        label = { TabLabel(R.string.tab_connect, R.string.tab_home_short, tab == MainActivity.TAB_CONNECT) },
                    )
                    NavigationRailItem(
                        selected = tab == MainActivity.TAB_TRANSFER,
                        onClick = { onTab(MainActivity.TAB_TRANSFER) },
                        colors = railColors,
                        icon = {
                            BadgedBox(badge = { if (dropState.connected) Badge(containerColor = Brand.good) }) {
                                Icon(if (tab == MainActivity.TAB_TRANSFER) Icons.Filled.SwapHoriz else Icons.Outlined.SwapHoriz, null)
                            }
                        },
                        label = { TabLabel(R.string.tab_transfer, R.string.transfer_files, tab == MainActivity.TAB_TRANSFER) },
                    )
                    NavigationRailItem(
                        selected = tab == MainActivity.TAB_SHARE,
                        onClick = { onTab(MainActivity.TAB_SHARE) },
                        colors = railColors,
                        icon = {
                            BadgedBox(badge = { if (host.running) Badge(containerColor = Brand.good) }) {
                                @Suppress("DEPRECATION")
                                Icon(
                                    if (tab == MainActivity.TAB_SHARE) Icons.AutoMirrored.Filled.ScreenShare
                                    else Icons.AutoMirrored.Outlined.ScreenShare,
                                    null,
                                )
                            }
                        },
                        label = { TabLabel(R.string.tab_share, selected = tab == MainActivity.TAB_SHARE) },
                    )
                    Spacer(Modifier.weight(1f))
                    NavigationRailItem(
                        selected = tab == MainActivity.TAB_SETTINGS,
                        onClick = { onTab(MainActivity.TAB_SETTINGS) },
                        colors = railColors,
                        icon = { Icon(if (tab == MainActivity.TAB_SETTINGS) Icons.Filled.Settings else Icons.Outlined.Settings, null) },
                        label = { TabLabel(R.string.tab_settings, R.string.tab_settings_short, tab == MainActivity.TAB_SETTINGS) },
                    )
                    Spacer(Modifier.height(10.dp))
                }
                Box(
                    Modifier
                        .fillMaxHeight()
                        .width(0.75.dp)
                        .background(MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f)),
                )
                contentHost(Modifier.weight(1f).fillMaxHeight())
            }
        } else if (useLandscapeRail) {
            // 手机横屏专属紧凑可滚动左侧导航轨：适配挖孔安全区、零底栏挤压、5 项永不裁切
            Row(Modifier.fillMaxSize().padding(padding)) {
                Column(
                    modifier = Modifier
                        .width(68.dp)
                        .fillMaxHeight()
                        .background(MaterialTheme.colorScheme.surfaceContainerLow)
                        .verticalScroll(rememberScrollState())
                        .padding(vertical = 6.dp, horizontal = 4.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
                ) {
                    if (showRailSessionCard) {
                        RailActiveSessionCard(compact = true)
                    }
                    @Composable
                    fun CompactRailItem(
                        selected: Boolean,
                        icon: androidx.compose.ui.graphics.vector.ImageVector,
                        labelRes: Int,
                        badge: Boolean = false,
                        onClick: () -> Unit,
                    ) {
                        val fg = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
                        val bg = if (selected) MaterialTheme.colorScheme.primary.copy(alpha = 0.14f) else Color.Transparent
                        Surface(
                            onClick = onClick,
                            shape = RoundedCornerShape(12.dp),
                            color = bg,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier.padding(vertical = 6.dp, horizontal = 2.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                BadgedBox(badge = { if (badge) Badge(containerColor = Brand.good) }) {
                                    Icon(icon, null, tint = fg, modifier = Modifier.size(20.dp))
                                }
                                Text(
                                    stringResource(labelRes),
                                    color = fg,
                                    fontSize = 10.sp,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                    maxLines = 1,
                                    softWrap = false,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                    CompactRailItem(
                        selected = tab == MainActivity.TAB_DEVICES,
                        icon = if (tab == MainActivity.TAB_DEVICES) Icons.Filled.Devices else Icons.Outlined.Devices,
                        labelRes = R.string.tab_devices_short,
                        onClick = { onTab(MainActivity.TAB_DEVICES) },
                    )
                    CompactRailItem(
                        selected = tab == MainActivity.TAB_CONNECT,
                        icon = if (tab == MainActivity.TAB_CONNECT) Icons.Filled.Bolt else Icons.Outlined.Bolt,
                        labelRes = R.string.tab_home_short,
                        onClick = { onTab(MainActivity.TAB_CONNECT) },
                    )
                    CompactRailItem(
                        selected = tab == MainActivity.TAB_TRANSFER,
                        icon = if (tab == MainActivity.TAB_TRANSFER) Icons.Filled.SwapHoriz else Icons.Outlined.SwapHoriz,
                        labelRes = R.string.tab_transfer,
                        badge = dropState.connected,
                        onClick = { onTab(MainActivity.TAB_TRANSFER) },
                    )
                    @Suppress("DEPRECATION")
                    CompactRailItem(
                        selected = tab == MainActivity.TAB_SHARE,
                        icon = if (tab == MainActivity.TAB_SHARE) Icons.AutoMirrored.Filled.ScreenShare else Icons.AutoMirrored.Outlined.ScreenShare,
                        labelRes = R.string.tab_share,
                        badge = host.running,
                        onClick = { onTab(MainActivity.TAB_SHARE) },
                    )
                    CompactRailItem(
                        selected = tab == MainActivity.TAB_SETTINGS,
                        icon = if (tab == MainActivity.TAB_SETTINGS) Icons.Filled.Settings else Icons.Outlined.Settings,
                        labelRes = R.string.tab_settings_short,
                        onClick = { onTab(MainActivity.TAB_SETTINGS) },
                    )
                }
                Box(
                    Modifier
                        .fillMaxHeight()
                        .width(0.75.dp)
                        .background(MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f)),
                )
                contentHost(Modifier.weight(1f).fillMaxHeight())
            }
        } else {
            contentHost(Modifier.fillMaxSize().padding(padding))
        }
    }
}
