package ca.ordilogic.ologicos

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import ca.ordilogic.ologicos.core.SendResult
import java.util.concurrent.Executors

private const val CHANNEL = "connection"
private const val ALERT_CHANNEL = "account"
private const val NOTIFICATION = 1
private const val REVOKED_NOTIFICATION = 2

/**
 * Service de premier plan : un envoi à chaque échéance (alarme qui réveille aussi en veille) et au retour du réseau,
 * et le flux des messages du serveur ([Connection]).
 * La notification permanente indique à l'utilisateur que des données sont transmises.
 */
class TelemetryService : Service() {
    private val executor = Executors.newSingleThreadExecutor()
    private var watcher: ConnectivityManager.NetworkCallback? = null
    private val connection by lazy { Connection(applicationContext) { tick() } }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.channel_connection), NotificationManager.IMPORTANCE_LOW))
        manager.createNotificationChannel(NotificationChannel(ALERT_CHANNEL, getString(R.string.channel_account), NotificationManager.IMPORTANCE_DEFAULT))
        Inbox.channels(this)
        watcher = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                connection.restart()
                // Seulement s'il reste des mesures à envoyer : pas d'envoi à chaque bascule Wi-Fi / cellulaire.
                if (Telemetry.queue(this@TelemetryService).size() > 0) tick()
            }
        }.also { getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(it) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        foreground()
        if (Store(this).token == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == STOP_RING) {
            Inbox.stopRinging(this)
            return START_STICKY
        }
        connection.ensure() // l'alarme périodique relance aussi le flux après une veille
        tick()
        return START_STICKY
    }

    /** Le type « localisation » n'est demandé que si la position est réellement partagée. */
    private fun foreground() {
        val base = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        val location = if (Collect.sharing(this).location) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
        try {
            startForeground(NOTIFICATION, notification(), base or location)
        } catch (_: SecurityException) {
            startForeground(NOTIFICATION, notification(), base) // permission retirée entre-temps
        }
    }

    private fun open(): PendingIntent =
        PendingIntent.getActivity(this, 0, Intent(this, StatusActivity::class.java), PendingIntent.FLAG_IMMUTABLE)

    private fun notification(): Notification = Notification.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_status)
        .setContentTitle(getString(R.string.notification_title))
        .setContentText(getString(R.string.notification_text, shared(), Store(this).url.orEmpty()))
        .setContentIntent(open())
        .setOngoing(true)
        .build()

    /** Ce qui part, affiché en permanence. */
    private fun shared(): String {
        val sharing = Collect.sharing(this)
        return listOfNotNull(
            getString(R.string.shared_base),
            getString(R.string.shared_location).takeIf { sharing.location },
            getString(R.string.shared_network).takeIf { sharing.network },
            getString(R.string.shared_usage).takeIf { sharing.usage },
        ).joinToString(", ")
    }

    private fun tick() {
        val wake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ologicos:telemetry")
        wake.acquire(60_000)
        executor.execute {
            try {
                if (Telemetry.collectAndSend(this) == SendResult.Revoked) revoked() else schedule()
            } catch (_: Exception) {
                schedule() // une erreur imprévue ne doit pas arrêter les envois suivants
            } finally {
                if (wake.isHeld) wake.release()
            }
        }
    }

    private fun alarm(): PendingIntent =
        PendingIntent.getForegroundService(this, 0, Intent(this, TelemetryService::class.java), PendingIntent.FLAG_IMMUTABLE)

    private fun schedule() {
        val at = SystemClock.elapsedRealtime() + Store(this).telemetryMin * 60_000L
        getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, alarm())
    }

    private fun revoked() {
        val notice = Notification.Builder(this, ALERT_CHANNEL)
            .setSmallIcon(R.drawable.ic_status)
            .setContentTitle(getString(R.string.revoked_title))
            .setContentText(getString(R.string.revoked_text))
            .setContentIntent(open())
            .setAutoCancel(true)
            .build()
        getSystemService(NotificationManager::class.java).notify(REVOKED_NOTIFICATION, notice)
        stopSelf()
    }

    override fun onDestroy() {
        connection.stop()
        Inbox.stopRinging(this)
        watcher?.let { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) }
        executor.shutdown()
        super.onDestroy()
    }

    companion object {
        const val STOP_RING = "ca.ordilogic.ologicos.STOP_RING"

        fun start(context: Context) {
            if (Store(context).token == null) return
            context.startForegroundService(Intent(context, TelemetryService::class.java))
        }

        fun stop(context: Context) {
            val alarm = PendingIntent.getForegroundService(context, 0, Intent(context, TelemetryService::class.java), PendingIntent.FLAG_IMMUTABLE)
            context.getSystemService(AlarmManager::class.java).cancel(alarm)
            context.stopService(Intent(context, TelemetryService::class.java))
        }
    }
}
