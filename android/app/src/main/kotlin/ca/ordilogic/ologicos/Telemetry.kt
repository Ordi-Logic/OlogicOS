package ca.ordilogic.ologicos

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.os.StatFs
import ca.ordilogic.ologicos.core.Api
import ca.ordilogic.ologicos.core.DeviceInfo
import ca.ordilogic.ologicos.core.SampleQueue
import ca.ordilogic.ologicos.core.SendResult
import ca.ordilogic.ologicos.core.flush
import ca.ordilogic.ologicos.core.httpClient
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.time.temporal.ChronoUnit

object Telemetry {
    private var queue: SampleQueue? = null

    private val queueLock = Any()

    /** Verrou distinct de [collectAndSend] : l'interface lit la file sans attendre la position ni le réseau. */
    fun queue(context: Context): SampleQueue = synchronized(queueLock) {
        queue ?: SampleQueue(File(context.applicationContext.filesDir, "samples.json")).also { queue = it }
    }

    fun deviceInfo(context: Context? = null): DeviceInfo {
        val collect = context?.takeIf { Store(it).policy != null }?.let { Collect.sharing(it) }
        return DeviceInfo(Build.MANUFACTURER, Build.MODEL, Build.VERSION.RELEASE, BuildConfig.VERSION_NAME, collect)
    }

    /** Batterie et stockage sans permission ; le reste selon le consentement et la politique du serveur (voir [Collect]). */
    fun sample(context: Context): JSONObject {
        val sample = JSONObject().put("at", Instant.now().truncatedTo(ChronoUnit.SECONDS).toString())
        val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
        if (level >= 0 && scale > 0) {
            val plugged = battery!!.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
            sample.put("battery", JSONObject().put("level", level * 100 / scale).put("charging", plugged))
        }
        val stats = StatFs(Environment.getDataDirectory().path)
        sample.put("storage", JSONObject().put("freeBytes", stats.availableBytes).put("totalBytes", stats.totalBytes))
        Collect.addTo(context, sample)
        return sample
    }

    /** Mesure puis envoie tout ce qui attend. À appeler hors du fil principal. */
    @Synchronized
    fun collectAndSend(context: Context): SendResult? {
        val store = Store(context)
        val url = store.url ?: return null
        val token = store.token ?: return null
        val pending = queue(context)
        val sharing = Collect.sharing(context)
        if (!sharing.location) pending.strip("location")
        if (!sharing.network) pending.strip("network")
        if (!sharing.usage) pending.strip("usage")
        pending.add(sample(context))
        val result = flush(pending, Api(httpClient(store.pin), url), token, deviceInfo(context))
        if (store.token != token) return result // dissocié ou appairé de nouveau pendant l'envoi : ne rien écraser
        when (result) {
            is SendResult.Accepted -> {
                store.telemetryMin = result.telemetryMin
                store.policy = result.policy
                store.lastSentAt = System.currentTimeMillis()
                store.lastResult = "ok"
            }
            SendResult.Revoked -> {
                store.token = null
                pending.clear()
                store.lastResult = "revoked"
            }
            SendResult.Disabled -> store.lastResult = "disabled"
            SendResult.Rejected -> store.lastResult = "rejected"
            SendResult.Retry -> store.lastResult = "retry"
            null -> Unit
        }
        return result
    }
}
