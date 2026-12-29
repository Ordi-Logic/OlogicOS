package ca.ordilogic.ologicos

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import ca.ordilogic.ologicos.core.ApprovalRequest
import ca.ordilogic.ologicos.core.ServerMessage

private const val MESSAGES = "messages"
private const val ALERTS = "server_alerts"
private const val RING = "ring"
private const val RING_NOTIFICATION = 3
private const val UPDATE_NOTIFICATION = 4

/** Ce que le téléphone fait d'un message reçu. */
object Inbox {
    fun channels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        fun create(id: String, name: Int, silent: Boolean = false) {
            val channel = NotificationChannel(id, context.getString(name), NotificationManager.IMPORTANCE_HIGH)
            if (silent) channel.setSound(null, null) // la sonnerie est jouée par Ringer
            manager.createNotificationChannel(channel)
        }
        create(MESSAGES, R.string.channel_messages)
        create(ALERTS, R.string.channel_alerts)
        create(RING, R.string.channel_ring, silent = true)
        create(APPROVALS_CHANNEL, R.string.channel_approvals)
    }

    fun show(context: Context, message: ServerMessage) {
        val manager = context.getSystemService(NotificationManager::class.java)
        when (message.kind) {
            "ring" -> {
                Ringer.start(context) { manager.cancel(RING_NOTIFICATION) }
                val stop = PendingIntent.getService(
                    context, 1, Intent(context, TelemetryService::class.java).setAction(TelemetryService.STOP_RING), PendingIntent.FLAG_IMMUTABLE,
                )
                val notice = builder(context, RING, context.getString(R.string.ring_title), context.getString(R.string.ring_text))
                    .setDeleteIntent(stop)
                    .setContentIntent(stop)
                    .addAction(Notification.Action.Builder(null, context.getString(R.string.ring_stop), stop).build())
                    .build()
                manager.notify(RING_NOTIFICATION, notice)
            }
            // La mesure elle-même est envoyée par le service ; l'utilisateur est prévenu de la demande.
            "locate" -> {
                val shared = Collect.sharing(context).location && Collect.tracksNow(context)
                val text = context.getString(if (shared) R.string.locate_sent else R.string.locate_refused)
                manager.notify(message.id, 0, builder(context, MESSAGES, context.getString(R.string.locate_title), text).build())
                if (shared) TelemetryService.start(context)
            }
            "message" -> {
                val text = message.data.optString("text")
                if (text.isEmpty()) return
                val notice = builder(context, MESSAGES, context.getString(R.string.message_title), text)
                    .setStyle(Notification.BigTextStyle().bigText(text))
                    .build()
                manager.notify(message.id, 0, notice)
            }
            "update" -> Updater.offer(context, message.data)
            "approval" -> ApprovalRequest.parse(message.data, Approvals.language())?.let { Approvals.show(context, it) }
            // Contenu minimal, comme le Web Push : gravité, module et type ; le détail est dans la console.
            "alert" -> {
                val title = if (message.data.optString("severity") == "critical") R.string.alert_critical else R.string.alert_warning
                val text = listOf(message.data.optString("moduleId"), message.data.optString("type").substringAfter('.'))
                    .filter { it.isNotEmpty() && it != "null" }.joinToString(" · ")
                manager.notify(message.id, 0, builder(context, ALERTS, context.getString(title), text).build())
            }
        }
    }

    /** Suivi d'une mise à jour : une seule notification, remplacée à chaque étape. */
    fun updateNotice(context: Context, text: Int, action: PendingIntent? = null) {
        val notice = builder(context, MESSAGES, context.getString(R.string.update_title), context.getString(text))
        action?.let { notice.setContentIntent(it) }
        context.getSystemService(NotificationManager::class.java).notify(UPDATE_NOTIFICATION, notice.build())
    }

    fun stopRinging(context: Context) {
        Ringer.stop()
        context.getSystemService(NotificationManager::class.java).cancel(RING_NOTIFICATION)
    }

    private fun builder(context: Context, channel: String, title: String, text: String): Notification.Builder =
        Notification.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_status)
            .setContentTitle(title)
            .setContentText(text)
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
}
