package ca.ordilogic.ologicos

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Environment
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import ca.ordilogic.ologicos.core.FilesApi
import ca.ordilogic.ologicos.core.httpClient
import okhttp3.Call
import java.util.concurrent.Executors

private const val CHANNEL = "transfers"
private const val PROGRESS_NOTIFICATION = 10
private const val DONE_NOTIFICATION = 11
private const val CANCEL = "ca.ordilogic.ologicos.CANCEL_TRANSFERS"
private const val DOWNLOAD = "download"
private const val UPLOAD = "upload"

/** Transferts en premier plan, l'un après l'autre : ils continuent quand on quitte l'écran. */
class TransferService : Service() {
    private val executor = Executors.newSingleThreadExecutor()
    @Volatile private var current: Call? = null
    @Volatile private var generation = 0
    // Fil principal seulement.
    private var pending = 0
    private var succeeded = 0
    private var failed = 0
    private var shownAt = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.channel_transfers), NotificationManager.IMPORTANCE_LOW))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(PROGRESS_NOTIFICATION, progress(getString(R.string.files_transferring), -1), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        if (intent?.action == CANCEL) {
            cancel()
            return START_NOT_STICKY
        }
        if (intent != null) enqueue(intent)
        if (pending == 0) finish()
        return START_NOT_STICKY
    }

    private fun enqueue(intent: Intent) {
        val share = intent.getStringExtra("share") ?: return
        val path = intent.getStringExtra("path") ?: return
        val run = generation
        if (intent.action == DOWNLOAD) {
            val name = intent.getStringExtra("name") ?: return
            job(run, name) { api -> download(api, share, path, name) }
        } else if (intent.action == UPLOAD) {
            SharedUris.from(this, intent).forEach { uri ->
                val (name, size) = SharedUris.info(this, uri)
                job(run, name) { api ->
                    api.upload(share, path, name, size, { contentResolver.openInputStream(uri)!! }, { current = it }) { done, total -> report(name, done, total) }
                }
            }
        }
    }

    private fun job(run: Int, name: String, work: (FilesApi) -> Unit) {
        pending++
        executor.execute {
            val wake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ologicos:transfer")
            wake.acquire(60 * 60_000L)
            val ok = run == generation && runCatching {
                val store = Store(this)
                val api = FilesApi(httpClient(store.pin), store.url!!, store.token!!)
                report(name, 0, -1)
                work(api)
            }.isSuccess
            current = null
            if (wake.isHeld) wake.release()
            mainExecutor.execute {
                pending--
                if (run == generation) if (ok) succeeded++ else failed++
                if (pending == 0) finish()
            }
        }
    }

    /** Fichier invisible des autres applications tant qu'il n'est pas complet ; effacé en cas d'échec. */
    private fun download(api: FilesApi, share: String, path: String, name: String) {
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/OlogicOS")
            MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())?.let { put(MediaStore.Downloads.MIME_TYPE, it) }
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri: Uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
        try {
            contentResolver.openOutputStream(uri)!!.use { out ->
                api.download(share, path, out, { current = it }) { done, total -> report(name, done, total) }
            }
            contentResolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
        } catch (e: Exception) {
            contentResolver.delete(uri, null, null)
            throw e
        }
    }

    private fun report(name: String, done: Long, total: Long) {
        val now = SystemClock.elapsedRealtime()
        if (done > 0 && now - shownAt < 1000) return
        shownAt = now
        val percent = if (total > 0) (done * 100 / total).toInt() else -1
        getSystemService(NotificationManager::class.java).notify(PROGRESS_NOTIFICATION, progress(name, percent))
    }

    private fun progress(text: String, percent: Int): Notification {
        val cancel = PendingIntent.getService(this, 0, Intent(this, TransferService::class.java).setAction(CANCEL), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_status)
            .setContentTitle(getString(R.string.files_transferring))
            .setContentText(text)
            .setProgress(100, percent.coerceAtLeast(0), percent < 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(Notification.Action.Builder(null, getString(android.R.string.cancel), cancel).build())
            .build()
    }

    private fun cancel() {
        generation++
        current?.cancel()
        succeeded = 0
        failed = 0
        if (pending == 0) finish()
    }

    private fun finish() {
        if (succeeded + failed > 0) {
            val done = Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_status)
                .setContentTitle(getString(if (failed == 0) R.string.files_done else R.string.files_failed))
                .setContentText(getString(R.string.files_summary, succeeded, failed))
                .setAutoCancel(true)
                .build()
            getSystemService(NotificationManager::class.java).notify(DONE_NOTIFICATION, done)
            android.widget.Toast.makeText(this, getString(R.string.files_summary, succeeded, failed), android.widget.Toast.LENGTH_LONG).show()
        }
        succeeded = 0
        failed = 0
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    /** Android borne la durée d'un service `dataSync` : il faut s'arrêter dès qu'il le demande. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        cancel()
        stopSelf()
    }

    override fun onDestroy() {
        current?.cancel()
        executor.shutdown()
        super.onDestroy()
    }

    companion object {
        fun download(context: Context, share: String, path: String, name: String) {
            context.startForegroundService(
                Intent(context, TransferService::class.java).setAction(DOWNLOAD).putExtra("share", share).putExtra("path", path).putExtra("name", name),
            )
        }

        /** Les URI voyagent dans `clipData` : le droit de lecture reçu par l'écran passe ainsi au service. */
        fun upload(context: Context, share: String, path: String, uris: List<Uri>) {
            val clip = ClipData.newRawUri(null, uris.first())
            uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
            val intent = Intent(context, TransferService::class.java).setAction(UPLOAD).putExtra("share", share).putExtra("path", path)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            intent.clipData = clip
            context.startForegroundService(intent)
        }
    }
}
