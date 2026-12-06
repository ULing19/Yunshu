package app.airhand.android.ui

import android.app.Activity
import android.content.Intent
import android.graphics.BitmapFactory
import android.os.SystemClock
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.VerifiedUser
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import app.airhand.android.AirhandApp
import app.airhand.android.R
import app.airhand.android.core.AirhandInvite
import app.airhand.android.core.QrInvite
import app.airhand.android.data.AccountManager
import app.airhand.android.ui.theme.Brand
import app.airhand.android.ui.theme.resolveDarkTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

private enum class AndroidAuthTab { SMS, PASSWORD, RESET }

/**
 * 私有版 Android 强制受邀用户登录门禁界面：
 * 支持手机号验证码登录/注册（可同步设密码）、密码登录、短信重置密码，
 * 也支持先扫描电脑端登录二维码再完成登录并自动弹出授权确认。
 */
@Composable
fun AuthScreen(
    pendingAuthQrId: String?,
    onPendingAuthQrScanned: (String) -> Unit,
    onAuthenticated: () -> Unit,
    showQrScanButton: Boolean = true,
) {
    val app = AirhandApp.instance
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val accountState by app.account.state.collectAsState()
    val settings by app.settings.flow.collectAsState()
    val isDark = resolveDarkTheme(settings.themeMode)
    val goodColor = Brand.goodText(isDark)

    var tab by remember { mutableStateOf(AndroidAuthTab.SMS) }
    var phone by remember { mutableStateOf("") }
    var smsCode by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var confirmPassword by remember { mutableStateOf("") }
    var alsoSetPassword by remember { mutableStateOf(false) }

    var cooldown by remember { mutableIntStateOf(0) }
    var sendingSms by remember { mutableStateOf(false) }
    var submitting by remember { mutableStateOf(false) }
    var error by remember(accountState.notice) {
        mutableStateOf(accountState.notice?.let { AccountManager.formatError(ctx, it) })
    }
    var infoMsg by remember { mutableStateOf<String?>(null) }
    var captchaPurpose by remember { mutableStateOf<String?>(null) }
    var pendingCaptchaAction by remember { mutableStateOf<((String) -> Unit)?>(null) }

    LaunchedEffect(cooldown) {
        if (cooldown > 0) {
            delay(1000L)
            cooldown -= 1
        }
    }

    val qrLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        if (res.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val raw = res.data?.getStringExtra(QrScannerActivity.EXTRA_QR_RESULT)?.trim().orEmpty()
        val inv = QrInvite.parse(raw)
        if (inv is AirhandInvite.AuthQr) {
            onPendingAuthQrScanned(inv.qrId)
            infoMsg = ctx.getString(R.string.auth_qr_pending_after_login)
            error = null
        } else {
            error = ctx.getString(R.string.auth_qr_scan_login_first)
        }
    }

    fun sendSmsCode() {
        if (sendingSms || cooldown > 0) return
        val p = phone.trim()
        if (p.isEmpty()) {
            error = ctx.getString(R.string.auth_err_invalid_phone)
            return
        }
        error = null
        infoMsg = null
        captchaPurpose = "sms"
        pendingCaptchaAction = { captchaToken ->
            sendingSms = true
            scope.launch {
                val res = withContext(Dispatchers.IO) { app.account.sendSms(p, captchaToken) }
                sendingSms = false
                res.onSuccess {
                    cooldown = 60
                    infoMsg = ctx.getString(R.string.auth_sms_sent)
                }.onFailure { e ->
                    val raw = e.message.orEmpty()
                    Regex("""AUTH:cooldown:(\d+)""").find(raw)?.groupValues?.getOrNull(1)?.toIntOrNull()?.let {
                        cooldown = it
                    }
                    error = AccountManager.formatError(ctx, raw)
                }
            }
        }
    }

    fun submit() {
        if (submitting) return
        val p = phone.trim()
        error = null
        infoMsg = null
        if (p.isEmpty()) {
            error = ctx.getString(R.string.auth_err_invalid_phone)
            return
        }
        when (tab) {
            AndroidAuthTab.SMS -> {
                if (!smsCode.trim().matches(Regex("""^\d{4,8}$"""))) {
                    error = ctx.getString(R.string.auth_err_otp_invalid)
                    return
                }
                if (alsoSetPassword) {
                    if (!AccountManager.validatePassword(password)) {
                        error = ctx.getString(R.string.auth_err_password_rule)
                        return
                    }
                    if (password != confirmPassword) {
                        error = ctx.getString(R.string.auth_err_password_mismatch)
                        return
                    }
                }
            }
            AndroidAuthTab.PASSWORD -> {
                if (password.isEmpty()) {
                    error = ctx.getString(R.string.auth_err_invalid_credentials)
                    return
                }
            }
            AndroidAuthTab.RESET -> {
                if (!smsCode.trim().matches(Regex("""^\d{4,8}$"""))) {
                    error = ctx.getString(R.string.auth_err_otp_invalid)
                    return
                }
                if (!AccountManager.validatePassword(password)) {
                    error = ctx.getString(R.string.auth_err_password_rule)
                    return
                }
                if (password != confirmPassword) {
                    error = ctx.getString(R.string.auth_err_password_mismatch)
                    return
                }
            }
        }
        val activeTab = tab
        val codeClean = smsCode.trim()
        val pwVal = password
        val setPw = alsoSetPassword
        captchaPurpose = if (activeTab == AndroidAuthTab.RESET) "reset" else "login"
        pendingCaptchaAction = { captchaToken ->
            submitting = true
            scope.launch {
                val res = withContext(Dispatchers.IO) {
                    when (activeTab) {
                        AndroidAuthTab.SMS -> app.account.verifySms(p, codeClean, if (setPw) pwVal else null, captchaToken)
                        AndroidAuthTab.PASSWORD -> app.account.loginPassword(p, pwVal, captchaToken)
                        AndroidAuthTab.RESET -> app.account.resetPassword(p, codeClean, pwVal, captchaToken)
                    }
                }
                submitting = false
                res.onSuccess {
                    app.onAccountLoggedIn()
                    onAuthenticated()
                }.onFailure { e ->
                    error = AccountManager.formatError(ctx, e.message)
                }
            }
        }
    }

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
        color = MaterialTheme.colorScheme.background,
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 24.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .widthIn(max = 420.dp)
                    .fillMaxWidth(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Logo(52.dp)
                Text(
                    stringResource(R.string.auth_title),
                    style = MaterialTheme.typography.headlineSmall,
                )
                Text(
                    stringResource(R.string.auth_subtitle),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = MaterialTheme.colorScheme.primary.copy(alpha = 0.12f),
                ) {
                    Row(
                        Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            Icons.Outlined.VerifiedUser,
                            null,
                            modifier = Modifier.size(14.dp),
                            tint = MaterialTheme.colorScheme.primary,
                        )
                        Text(
                            stringResource(R.string.auth_invite_only_badge),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }

                if (!pendingAuthQrId.isNullOrBlank()) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = goodColor.copy(alpha = 0.12f),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            stringResource(R.string.auth_qr_pending_after_login),
                            style = MaterialTheme.typography.bodySmall,
                            color = goodColor,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }

                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    val items = listOf(
                        AndroidAuthTab.SMS to R.string.auth_tab_sms,
                        AndroidAuthTab.PASSWORD to R.string.auth_tab_password,
                        AndroidAuthTab.RESET to R.string.auth_tab_reset,
                    )
                    items.forEachIndexed { idx, (tVal, resId) ->
                        SegmentedButton(
                            selected = tab == tVal,
                            onClick = {
                                tab = tVal
                                error = null
                                infoMsg = null
                            },
                            shape = SegmentedButtonDefaults.itemShape(index = idx, count = items.size),
                        ) {
                            Text(stringResource(resId), maxLines = 1)
                        }
                    }
                }

                if (!error.isNullOrBlank()) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.errorContainer,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            error!!,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }
                if (!infoMsg.isNullOrBlank()) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = goodColor.copy(alpha = 0.14f),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            infoMsg!!,
                            style = MaterialTheme.typography.bodySmall,
                            color = goodColor,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }

                OutlinedTextField(
                    value = phone,
                    onValueChange = { phone = it; error = null },
                    label = { Text(stringResource(R.string.auth_phone)) },
                    placeholder = { Text(stringResource(R.string.auth_phone_placeholder)) },
                    singleLine = true,
                    enabled = !submitting,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                    modifier = Modifier.fillMaxWidth(),
                )

                if (tab == AndroidAuthTab.SMS || tab == AndroidAuthTab.RESET) {
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedTextField(
                            value = smsCode,
                            onValueChange = { smsCode = it.filter(Char::isDigit).take(8); error = null },
                            label = { Text(stringResource(R.string.auth_sms_code)) },
                            singleLine = true,
                            enabled = !submitting,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            modifier = Modifier.weight(1f),
                        )
                        FilledTonalButton(
                            onClick = { sendSmsCode() },
                            enabled = !sendingSms && cooldown <= 0 && phone.isNotBlank() && !submitting,
                            shape = RoundedCornerShape(12.dp),
                        ) {
                            Text(
                                when {
                                    cooldown > 0 -> stringResource(R.string.auth_resend_after, cooldown)
                                    sendingSms -> stringResource(R.string.auth_sending)
                                    else -> stringResource(R.string.auth_send_code)
                                },
                                maxLines = 1,
                            )
                        }
                    }
                }

                if (tab == AndroidAuthTab.SMS) {
                    Row(
                        Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(
                            checked = alsoSetPassword,
                            onCheckedChange = { alsoSetPassword = it },
                            enabled = !submitting,
                        )
                        Text(
                            stringResource(R.string.auth_also_set_password),
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }

                if (tab == AndroidAuthTab.PASSWORD || tab == AndroidAuthTab.RESET || (tab == AndroidAuthTab.SMS && alsoSetPassword)) {
                    OutlinedTextField(
                        value = password,
                        onValueChange = { password = it; error = null },
                        label = {
                            Text(
                                stringResource(
                                    if (tab == AndroidAuthTab.PASSWORD) R.string.auth_password else R.string.auth_new_password,
                                ),
                            )
                        },
                        supportingText = if (tab != AndroidAuthTab.PASSWORD) {
                            { Text(stringResource(R.string.auth_password_rule_hint)) }
                        } else null,
                        singleLine = true,
                        enabled = !submitting,
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                if (tab == AndroidAuthTab.RESET || (tab == AndroidAuthTab.SMS && alsoSetPassword)) {
                    OutlinedTextField(
                        value = confirmPassword,
                        onValueChange = { confirmPassword = it; error = null },
                        label = { Text(stringResource(R.string.auth_confirm_password)) },
                        singleLine = true,
                        enabled = !submitting,
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                Button(
                    onClick = { submit() },
                    enabled = !submitting,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp),
                ) {
                    if (submitting) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        Spacer(Modifier.width(8.dp))
                    }
                    Text(
                        stringResource(
                            when (tab) {
                                AndroidAuthTab.SMS -> R.string.auth_sms_submit
                                AndroidAuthTab.PASSWORD -> R.string.auth_login_btn
                                AndroidAuthTab.RESET -> R.string.auth_reset_submit
                            },
                        ),
                    )
                }

                if (tab == AndroidAuthTab.SMS) {
                    Text(
                        stringResource(R.string.auth_auto_register_hint),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                    )
                }

                if (showQrScanButton) {
                    OutlinedButton(
                        onClick = { qrLauncher.launch(Intent(ctx, QrScannerActivity::class.java)) },
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(Icons.Outlined.QrCodeScanner, null, Modifier.size(17.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(stringResource(R.string.auth_scan_pc_qr))
                    }
                }
            }
        }
    }

    val activeCaptchaPurpose = captchaPurpose
    val activeCaptchaAction = pendingCaptchaAction
    if (activeCaptchaPurpose != null && activeCaptchaAction != null) {
        SliderCaptchaDialog(
            purpose = activeCaptchaPurpose,
            onDismiss = {
                captchaPurpose = null
                pendingCaptchaAction = null
            },
            onVerified = { token ->
                captchaPurpose = null
                pendingCaptchaAction = null
                activeCaptchaAction(token)
            },
        )
    }
}

/**
 * Android 扫描 Windows 登录二维码后的授权确认弹窗：
 * 先调用 `/v1/auth/qr/scan` 通知电脑端「已扫码」，用户确认后调用 `/v1/auth/qr/confirm`。
 */
@Composable
fun AuthQrConfirmDialog(
    qrId: String,
    onResult: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val app = AirhandApp.instance
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var info by remember(qrId) { mutableStateOf<AccountManager.QrScanInfo?>(null) }
    var loading by remember(qrId) { mutableStateOf(true) }
    var busy by remember(qrId) { mutableStateOf(false) }
    var error by remember(qrId) { mutableStateOf<String?>(null) }

    LaunchedEffect(qrId) {
        loading = true
        error = null
        val res = withContext(Dispatchers.IO) { app.account.qrScan(qrId) }
        loading = false
        res.onSuccess { info = it }
            .onFailure { error = AccountManager.formatError(ctx, it.message) }
    }

    fun confirm(approve: Boolean) {
        if (busy) return
        busy = true
        scope.launch {
            val res = withContext(Dispatchers.IO) { app.account.qrConfirm(qrId, approve) }
            busy = false
            res.onSuccess {
                onResult(
                    ctx.getString(
                        if (approve) R.string.auth_qr_approved_toast else R.string.auth_qr_rejected_toast,
                    ),
                )
                onDismiss()
            }.onFailure { e ->
                error = AccountManager.formatError(ctx, e.message)
            }
        }
    }

    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        icon = { Icon(Icons.Outlined.Computer, null) },
        title = { Text(stringResource(R.string.auth_qr_confirm_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                when {
                    loading -> Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        Text(stringResource(R.string.auth_qr_loading_info))
                    }
                    error != null -> Text(error!!, color = MaterialTheme.colorScheme.error)
                    info != null -> {
                        Text(
                            stringResource(
                                R.string.auth_qr_confirm_body,
                                info!!.deviceName,
                                info!!.platform.uppercase(),
                                AccountManager.maskPhone(info!!.phone),
                            ),
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
            }
        },
        dismissButton = {
            TextButton(
                enabled = !busy,
                onClick = {
                    if (info != null) confirm(false) else onDismiss()
                },
            ) {
                Text(stringResource(R.string.cancel))
            }
        },
        confirmButton = {
            Button(
                enabled = !loading && !busy && info != null,
                onClick = { confirm(true) },
            ) {
                Text(stringResource(R.string.auth_qr_confirm_approve))
            }
        },
    )
}

/** 已登录状态下在 Android 设置里设置 / 修改 / 短信重置密码弹窗 */
@Composable
fun ChangePasswordDialog(
    phone: String,
    passwordSet: Boolean,
    onDone: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val app = AirhandApp.instance
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var useSms by remember { mutableStateOf(false) }
    var curPw by remember { mutableStateOf("") }
    var smsCode by remember { mutableStateOf("") }
    var newPw by remember { mutableStateOf("") }
    var confirmPw by remember { mutableStateOf("") }
    var cooldown by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var captchaPurpose by remember { mutableStateOf<String?>(null) }
    var pendingCaptchaAction by remember { mutableStateOf<((String) -> Unit)?>(null) }

    LaunchedEffect(cooldown) {
        if (cooldown > 0) {
            delay(1000L)
            cooldown -= 1
        }
    }

    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(stringResource(if (passwordSet) R.string.account_change_password else R.string.account_set_password)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (passwordSet) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(onClick = { useSms = false; error = null }) {
                            Text(
                                stringResource(R.string.account_by_current_password),
                                color = if (!useSms) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        TextButton(onClick = { useSms = true; error = null }) {
                            Text(
                                stringResource(R.string.account_by_sms_verify),
                                color = if (useSms) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
                if (passwordSet && !useSms) {
                    OutlinedTextField(
                        value = curPw,
                        onValueChange = { curPw = it; error = null },
                        label = { Text(stringResource(R.string.account_current_password)) },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (useSms) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(
                            value = smsCode,
                            onValueChange = { smsCode = it.filter(Char::isDigit).take(8); error = null },
                            label = { Text(stringResource(R.string.auth_sms_code)) },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            modifier = Modifier.weight(1f),
                        )
                        FilledTonalButton(
                            enabled = cooldown <= 0 && !busy,
                            onClick = {
                                error = null
                                captchaPurpose = "sms"
                                pendingCaptchaAction = { token ->
                                    scope.launch {
                                        val r = withContext(Dispatchers.IO) { app.account.sendSms(phone, token) }
                                        r.onSuccess { cooldown = 60 }
                                            .onFailure { error = AccountManager.formatError(ctx, it.message) }
                                    }
                                }
                            },
                        ) {
                            Text(if (cooldown > 0) stringResource(R.string.auth_resend_after, cooldown) else stringResource(R.string.auth_send_code))
                        }
                    }
                }
                OutlinedTextField(
                    value = newPw,
                    onValueChange = { newPw = it; error = null },
                    label = { Text(stringResource(R.string.auth_new_password)) },
                    supportingText = { Text(stringResource(R.string.auth_password_rule_hint)) },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = confirmPw,
                    onValueChange = { confirmPw = it; error = null },
                    label = { Text(stringResource(R.string.auth_confirm_password)) },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth(),
                )
                if (!error.isNullOrBlank()) {
                    Text(error!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        dismissButton = {
            TextButton(enabled = !busy, onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        },
        confirmButton = {
            Button(
                enabled = !busy,
                onClick = {
                    if (!AccountManager.validatePassword(newPw)) {
                        error = ctx.getString(R.string.auth_err_password_rule)
                        return@Button
                    }
                    if (newPw != confirmPw) {
                        error = ctx.getString(R.string.auth_err_password_mismatch)
                        return@Button
                    }
                    if (useSms) {
                        if (!smsCode.trim().matches(Regex("""^\d{4,8}$"""))) {
                            error = ctx.getString(R.string.auth_err_otp_invalid)
                            return@Button
                        }
                        val codeVal = smsCode.trim()
                        val pwVal = newPw
                        captchaPurpose = "reset"
                        pendingCaptchaAction = { token ->
                            busy = true
                            scope.launch {
                                val res = withContext(Dispatchers.IO) {
                                    app.account.resetPassword(phone, codeVal, pwVal, token)
                                }
                                busy = false
                                res.onSuccess {
                                    onDone(ctx.getString(R.string.account_password_updated))
                                    onDismiss()
                                }.onFailure { e ->
                                    error = AccountManager.formatError(ctx, e.message)
                                }
                            }
                        }
                        return@Button
                    }
                    busy = true
                    scope.launch {
                        val res = withContext(Dispatchers.IO) {
                            app.account.setPassword(newPw, if (passwordSet && curPw.isNotEmpty()) curPw else null)
                        }
                        busy = false
                        res.onSuccess {
                            onDone(ctx.getString(R.string.account_password_updated))
                            onDismiss()
                        }.onFailure { e ->
                            error = AccountManager.formatError(ctx, e.message)
                        }
                    }
                },
            ) {
                Text(stringResource(R.string.account_save_password))
            }
        },
    )

    val activePurpose = captchaPurpose
    val activeAction = pendingCaptchaAction
    if (activePurpose != null && activeAction != null) {
        SliderCaptchaDialog(
            purpose = activePurpose,
            onDismiss = {
                captchaPurpose = null
                pendingCaptchaAction = null
            },
            onVerified = { token ->
                captchaPurpose = null
                pendingCaptchaAction = null
                activeAction(token)
            },
        )
    }
}

private fun decodeDataUrlBitmap(dataUrl: String): ImageBitmap? = runCatching {
    val clean = dataUrl.substringAfter("base64,", dataUrl).trim()
    if (clean.isEmpty()) return null
    val bytes = Base64.decode(clean, Base64.DEFAULT)
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
}.getOrNull()

/**
 * 服务端校验的滑块拼图人机验证弹窗（用于发送验证码、短信/密码登录与重置密码）。
 */
@Composable
fun SliderCaptchaDialog(
    purpose: String,
    onVerified: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val app = AirhandApp.instance
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val settings by app.settings.flow.collectAsState()
    val isDark = resolveDarkTheme(settings.themeMode)
    val goodColor = Brand.goodText(isDark)

    var challenge by remember { mutableStateOf<AccountManager.CaptchaChallenge?>(null) }
    var bgBmp by remember { mutableStateOf<ImageBitmap?>(null) }
    var pieceBmp by remember { mutableStateOf<ImageBitmap?>(null) }
    var status by remember { mutableStateOf("loading") } // loading | ready | verifying | passed | failed | error
    var offsetX by remember { mutableFloatStateOf(0f) }
    var reloadSeq by remember { mutableIntStateOf(0) }

    LaunchedEffect(purpose, reloadSeq) {
        status = "loading"
        offsetX = 0f
        bgBmp = null
        pieceBmp = null
        val res = withContext(Dispatchers.IO) { app.account.captchaChallenge(purpose) }
        res.onSuccess { ch ->
            val bg = withContext(Dispatchers.Default) { decodeDataUrlBitmap(ch.bgPng) }
            val pc = withContext(Dispatchers.Default) { decodeDataUrlBitmap(ch.piecePng) }
            if (bg != null && pc != null) {
                challenge = ch
                bgBmp = bg
                pieceBmp = pc
                status = "ready"
            } else {
                status = "error"
            }
        }.onFailure {
            status = "error"
        }
    }

    fun verifyResult(finalLogicalX: Int, durationMs: Long, trail: List<IntArray>) {
        val ch = challenge ?: return
        if (status != "ready") return
        status = "verifying"
        scope.launch {
            val res = withContext(Dispatchers.IO) {
                app.account.captchaVerify(ch.challengeId, finalLogicalX, durationMs, trail)
            }
            res.onSuccess { tok ->
                status = "passed"
                delay(280L)
                onVerified(tok)
            }.onFailure {
                status = "failed"
                delay(650L)
                reloadSeq += 1
            }
        }
    }

    val isTv = remember { AirhandApp.isTv(ctx) }

    AlertDialog(
        onDismissRequest = { if (status != "verifying" && status != "passed") onDismiss() },
        title = {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(stringResource(R.string.auth_captcha_title), style = MaterialTheme.typography.titleMedium)
                IconButton(
                    enabled = status == "ready" || status == "error" || status == "failed",
                    onClick = { reloadSeq += 1 },
                    modifier = Modifier.size(32.dp),
                ) {
                    Icon(Icons.Outlined.Refresh, stringResource(R.string.auth_captcha_refresh), Modifier.size(18.dp))
                }
            }
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                val ch = challenge
                val bg = bgBmp
                val pc = pieceBmp
                if (ch != null && bg != null && pc != null) {
                    val maxLogical = (ch.width - ch.pieceSize).coerceAtLeast(1).toFloat()
                    BoxWithConstraints(
                        modifier = Modifier
                            .fillMaxWidth()
                            .aspectRatio(ch.width.toFloat() / ch.height.toFloat())
                            .clip(RoundedCornerShape(10.dp))
                            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(10.dp)),
                    ) {
                        val boxW = maxWidth
                        val boxH = maxHeight
                        val pieceW = boxW * (ch.pieceSize.toFloat() / ch.width.toFloat())
                        val pieceH = boxH * (ch.pieceSize.toFloat() / ch.height.toFloat())
                        val topDp = boxH * (ch.y.toFloat() / ch.height.toFloat())
                        val leftDp = boxW * (offsetX / ch.width.toFloat())
                        Image(
                            bitmap = bg,
                            contentDescription = null,
                            contentScale = ContentScale.FillBounds,
                            modifier = Modifier.fillMaxSize(),
                        )
                        Image(
                            bitmap = pc,
                            contentDescription = null,
                            contentScale = ContentScale.FillBounds,
                            modifier = Modifier
                                .offset(x = leftDp, y = topDp)
                                .size(width = pieceW, height = pieceH),
                        )
                        if (status == "verifying" || status == "passed") {
                            Box(
                                Modifier
                                    .fillMaxSize()
                                    .background(
                                        if (status == "passed") Color(0xB8057A55) else Color(0x880F172A),
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                if (status == "passed") {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Icon(Icons.Outlined.Check, null, tint = Color.White)
                                        Text(stringResource(R.string.auth_captcha_passed), color = Color.White)
                                    }
                                } else {
                                    CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.5.dp, color = Color.White)
                                }
                            }
                        }
                    }

                    // 滑块轨道
                    val density = LocalDensity.current
                    val thumbDp = 44.dp
                    val thumbPx = with(density) { thumbDp.toPx() }
                    BoxWithConstraints(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(42.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(MaterialTheme.colorScheme.surfaceContainerHighest)
                            .border(
                                1.dp,
                                when (status) {
                                    "passed" -> goodColor
                                    "failed" -> MaterialTheme.colorScheme.error
                                    else -> MaterialTheme.colorScheme.outlineVariant
                                },
                                RoundedCornerShape(10.dp),
                            ),
                    ) {
                        val trackWidthPx = with(density) { maxWidth.toPx() }
                        val maxTravelPx = (trackWidthPx - thumbPx).coerceAtLeast(1f)
                        val frac = (offsetX / maxLogical).coerceIn(0f, 1f)
                        val fillWidth = maxWidth * frac + (thumbDp / 2) * (1f - frac)

                        Box(
                            Modifier
                                .fillMaxHeight()
                                .width(fillWidth)
                                .background(
                                    when (status) {
                                        "passed" -> goodColor.copy(alpha = 0.25f)
                                        "failed" -> MaterialTheme.colorScheme.error.copy(alpha = 0.22f)
                                        else -> MaterialTheme.colorScheme.primary.copy(alpha = 0.20f)
                                    },
                                ),
                        )

                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            Text(
                                text = when (status) {
                                    "passed" -> stringResource(R.string.auth_captcha_passed)
                                    "failed" -> stringResource(R.string.auth_captcha_mismatch)
                                    "verifying" -> stringResource(R.string.auth_captcha_verifying)
                                    else -> stringResource(R.string.auth_captcha_hint)
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = when (status) {
                                    "passed" -> goodColor
                                    "failed" -> MaterialTheme.colorScheme.error
                                    else -> MaterialTheme.colorScheme.onSurfaceVariant
                                },
                            )
                        }

                        val thumbOffsetPx = (frac * maxTravelPx).roundToInt()
                        Box(
                            modifier = Modifier
                                .offset { IntOffset(thumbOffsetPx, 0) }
                                .padding(3.dp)
                                .size(width = 40.dp, height = 36.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(
                                    when (status) {
                                        "passed" -> goodColor
                                        "failed" -> MaterialTheme.colorScheme.error
                                        else -> MaterialTheme.colorScheme.primary
                                    },
                                )
                                .pointerInput(ch.challengeId, status, maxTravelPx) {
                                    if (status != "ready") return@pointerInput
                                    var dragPx = 0f
                                    var t0 = 0L
                                    val trail = ArrayList<IntArray>()
                                    detectHorizontalDragGestures(
                                        onDragStart = {
                                            dragPx = 0f
                                            offsetX = 0f
                                            t0 = SystemClock.elapsedRealtime()
                                            trail.clear()
                                            trail.add(intArrayOf(0, 0, 0))
                                        },
                                        onHorizontalDrag = { change, dragAmount ->
                                            change.consume()
                                            dragPx = (dragPx + dragAmount).coerceIn(0f, maxTravelPx)
                                            val lx = (dragPx / maxTravelPx) * maxLogical
                                            offsetX = lx
                                            val dt = (SystemClock.elapsedRealtime() - t0).coerceAtLeast(0L).toInt()
                                            if (trail.size < 400) {
                                                trail.add(intArrayOf(lx.roundToInt(), 0, dt))
                                            }
                                        },
                                        onDragCancel = {
                                            offsetX = 0f
                                            trail.clear()
                                        },
                                        onDragEnd = {
                                            val finalX = offsetX.roundToInt()
                                            val dur = (SystemClock.elapsedRealtime() - t0).coerceAtLeast(1L)
                                            if (finalX < 25) {
                                                offsetX = 0f
                                            } else {
                                                if (trail.size < 4) {
                                                    trail.add(intArrayOf((finalX * 0.35f).roundToInt(), 0, (dur * 0.35).toInt()))
                                                    trail.add(intArrayOf((finalX * 0.7f).roundToInt(), 1, (dur * 0.7).toInt()))
                                                }
                                                trail.add(intArrayOf(finalX, 0, dur.toInt()))
                                                verifyResult(finalX, dur, trail.toList())
                                            }
                                        },
                                    )
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                if (status == "passed") Icons.Outlined.Check else Icons.AutoMirrored.Outlined.ArrowForward,
                                null,
                                tint = Color.White,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }

                    // TV 遥控器回退微调控制
                    if (isTv && status == "ready") {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedButton(
                                onClick = { offsetX = (offsetX - 8f).coerceAtLeast(0f) },
                                modifier = Modifier.weight(1f),
                            ) { Text("←") }
                            OutlinedButton(
                                onClick = { offsetX = (offsetX + 8f).coerceAtMost(maxLogical) },
                                modifier = Modifier.weight(1f),
                            ) { Text("→") }
                            Button(
                                enabled = offsetX >= 25f,
                                onClick = {
                                    val fx = offsetX.roundToInt()
                                    val trail = listOf(
                                        intArrayOf(0, 0, 0),
                                        intArrayOf((fx * 0.33f).roundToInt(), 0, 120),
                                        intArrayOf((fx * 0.66f).roundToInt(), 1, 240),
                                        intArrayOf(fx, 0, 380),
                                    )
                                    verifyResult(fx, 380L, trail)
                                },
                                modifier = Modifier.weight(1.4f),
                            ) { Text(stringResource(R.string.auth_captcha_confirm)) }
                        }
                    }
                } else {
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .height(130.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(MaterialTheme.colorScheme.surfaceContainerHighest),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (status == "error") {
                            Column(
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    stringResource(R.string.auth_captcha_load_fail),
                                    color = MaterialTheme.colorScheme.error,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                                FilledTonalButton(onClick = { reloadSeq += 1 }) {
                                    Text(stringResource(R.string.auth_captcha_refresh))
                                }
                            }
                        } else {
                            Column(
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                                Text(
                                    stringResource(R.string.auth_captcha_loading),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(
                enabled = status != "verifying" && status != "passed",
                onClick = onDismiss,
            ) { Text(stringResource(R.string.cancel)) }
        },
    )
}
