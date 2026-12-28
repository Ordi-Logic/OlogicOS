package ca.ordilogic.ologicos

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.os.PowerManager
import ca.ordilogic.ologicos.core.Api
import ca.ordilogic.ologicos.core.UpdateOffer
import ca.ordilogic.ologicos.core.httpClient
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/** Mise à jour demandée par le serveur : téléchargement depuis celui-ci, puis installation par Android. */
object Updater {
    private val executor = Executors.newSingleThreadExecutor() // à part du flux de messages, qui reste libre

    fun offer(context: Context, data: JSONObject) {
        val offer = UpdateOffer.parse(data) ?: return
        if (!offer.newerThan(BuildConfig.VERSION_NAME)) return
        val app = context.applicationContext
        executor.execute {
            val wake = app.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ologicos:update")
            wake.acquire(12 * 60_000L)
            try {
                install(app, offer)
            } catch (_: Exception) {
                Inbox.updateNotice(app, R.string.update_failed)
            } finally {
                if (wake.isHeld) wake.release()
            }
        }
    }

    private fun install(context: Context, offer: UpdateOffer) {
        val store = Store(context)
        val url = store.url ?: return
        val token = store.token ?: return
        Inbox.updateNotice(context, R.string.update_downloading)
        val file = File(context.cacheDir, "update.apk")
        if (!Api(httpClient(store.pin), url).download(token, offer, file)) {
            Inbox.updateNotice(context, R.string.update_failed)
            return
        }
        val installer = context.packageManager.packageInstaller
        // Les demandes restées sans réponse sont abandonnées : une seule installation en attente.
        installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(context.packageName)
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("base.apk", 0, file.length()).use { out ->
                    file.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                // Modifiable : Android y ajoute le résultat.
                val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                val result = PendingIntent.getBroadcast(
                    context, id, Intent(context, InstallReceiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or mutable,
                )
                session.commit(result.intentSender)
            }
        } catch (e: Exception) {
            runCatching { installer.abandonSession(id) }
            throw e
        } finally {
            file.delete()
        }
    }
}

/** Résultat de l'installation. En cas de succès, [BootReceiver] relance le service de la nouvelle version. */
class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION") // la variante typée n'existe qu'à partir d'Android 13
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                // Un récepteur ne peut pas ouvrir d'écran en arrière-plan : l'utilisateur touche la notification.
                val open = PendingIntent.getActivity(context, 0, confirm, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
                Inbox.updateNotice(context, R.string.update_confirm, open)
            }
            PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED -> Unit
            else -> Inbox.updateNotice(context, R.string.update_failed)
        }
    }
}
