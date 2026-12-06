package app.airhand.android.core

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import app.airhand.android.AirhandApp
import app.airhand.android.R
import app.airhand.android.controller.RemoteSession
import app.airhand.android.host.HostState
import app.airhand.android.ui.MainActivity
import app.airhand.android.ui.QuickTransferActivity

/**
 * 通知栏 / 任务栏固定快捷传文件通知：
 * * 开启设置项 `transferNotificationPinned` 后常驻通知栏，支持不切进悬浮菜单即可一键发文件、发图片、发剪贴板；
 * * 直接复用当前远程控制会话（或被控端会话），无需任何额外配对。
 */
object TransferNotification {
    private const val CHANNEL_ID = "airhand_quick_transfer"
    private const val NOTIFICATION_ID = 4102

    fun refresh(context: Context) {
        val app = AirhandApp.instance
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (!app.settings.value.transferNotificationPinned) {
            nm.cancel(NOTIFICATION_ID)
            return
        }
        ensureChannel(context, nm)

        val session = app.session.value
        val liveSession = session?.takeIf { it.phase.value is RemoteSession.Phase.Live }
        val host = HostState.flow.value
        val hostConnected = host.running && host.viewers.isNotEmpty()
        val bgLive = app.backgroundTransfer.liveSession()
        val bgTarget = app.backgroundTransfer.resolveTarget()
        val dropState = app.scandrop.state.value

        val title = context.getString(R.string.transfer_notif_title)
        val text = when {
            liveSession != null -> {
                val target = liveSession.hostName.value.ifBlank { Code.format(liveSession.code) }
                context.getString(R.string.transfer_notif_connected, target)
            }
            hostConnected -> context.getString(R.string.transfer_notif_host_connected, host.viewers.size)
            bgLive != null -> {
                val target = bgLive.hostName.value.ifBlank { Code.format(bgLive.code) }
                context.getString(R.string.transfer_notif_bg_connected, target)
            }
            app.settings.value.quickTransferBackground && bgTarget != null -> {
                val target = bgTarget.title().ifBlank { Code.format(bgTarget.code) }
                context.getString(R.string.transfer_notif_bg_standby, target)
            }
            dropState.connected -> context.getString(
                R.string.transfer_notif_connected,
                dropState.peerName ?: "ScanDrop",
            )
            else -> context.getString(R.string.transfer_notif_idle)
        }

        val openAppIntent = PendingIntent.getActivity(
            context,
            100,
            Intent(context, MainActivity::class.java)
                .putExtra(MainActivity.EXTRA_TAB, MainActivity.TAB_TRANSFER)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        fun actionPi(reqCode: Int, action: String): PendingIntent = PendingIntent.getActivity(
            context,
            reqCode,
            Intent(context, QuickTransferActivity::class.java)
                .setAction(action)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notif = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_airhand)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(openAppIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .addAction(
                0,
                context.getString(R.string.transfer_notif_action_file),
                actionPi(101, QuickTransferActivity.ACTION_PICK_FILES),
            )
            .addAction(
                0,
                context.getString(R.string.transfer_notif_action_image),
                actionPi(102, QuickTransferActivity.ACTION_PICK_IMAGES),
            )
            .addAction(
                0,
                context.getString(R.string.transfer_notif_action_clip),
                actionPi(103, QuickTransferActivity.ACTION_SEND_CLIPBOARD),
            )
            .build()

        runCatching { nm.notify(NOTIFICATION_ID, notif) }
    }

    private fun ensureChannel(context: Context, nm: NotificationManager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val ch = NotificationChannel(
            CHANNEL_ID,
            context.getString(R.string.transfer_notif_channel),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = context.getString(R.string.transfer_notif_channel_desc)
            setShowBadge(false)
        }
        nm.createNotificationChannel(ch)
    }
}
