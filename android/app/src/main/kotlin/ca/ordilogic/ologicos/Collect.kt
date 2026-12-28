package ca.ordilogic.ologicos

import android.Manifest
import android.annotation.SuppressLint
import android.app.AppOpsManager
import android.app.usage.NetworkStatsManager
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Build
import android.os.CancellationSignal
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.telephony.TelephonyManager
import ca.ordilogic.ologicos.core.Sharing
import org.json.JSONObject
import java.net.Inet4Address
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

private const val FIX_TIMEOUT_S = 25L
private const val FRESH_MS = 2 * 60_000L

/**
 * Position, réseau et consommation. Chaque catégorie exige le consentement sur le téléphone, la permission Android
 * et l'accord du serveur. À appeler hors du fil principal (attente de la position).
 */
object Collect {
    private fun granted(context: Context, permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    fun hasLocationPermission(context: Context) =
        (granted(context, Manifest.permission.ACCESS_FINE_LOCATION) || granted(context, Manifest.permission.ACCESS_COARSE_LOCATION)) &&
            granted(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION)

    fun hasUsageAccess(context: Context): Boolean {
        val ops = context.getSystemService(AppOpsManager::class.java)
        @Suppress("DEPRECATION")
        val mode = ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
        return mode == AppOpsManager.MODE_ALLOWED
    }

    fun sharing(context: Context): Sharing {
        val store = Store(context)
        return Sharing(
            location = store.shareLocation && hasLocationPermission(context),
            network = store.shareNetwork,
            usage = store.shareUsage && hasUsageAccess(context),
        )
    }

    fun tracksNow(context: Context): Boolean {
        val now = ZonedDateTime.now()
        return Store(context).policy?.tracksAt(now.hour * 60 + now.minute) == true
    }

    fun addTo(context: Context, sample: JSONObject) {
        val policy = Store(context).policy ?: return
        val sharing = sharing(context)
        val located = sharing.location && policy.location && tracksNow(context)
        sample.put("tz", ZonedDateTime.now().offset.totalSeconds / 60)
        // Une collecte qui échoue ne doit pas empêcher l'envoi du reste.
        if (located) runCatching { location(context) }.getOrNull()?.let { sample.put("location", it) }
        if (sharing.network && policy.network) runCatching { network(context, withName = located) }.getOrNull()?.let { sample.put("network", it) }
        if (sharing.usage && policy.usage) runCatching { usage(context) }.getOrNull()?.let { sample.put("usage", it) }
    }

    @SuppressLint("MissingPermission") // vérifiée par hasLocationPermission
    private fun location(context: Context): JSONObject? {
        val manager = context.getSystemService(LocationManager::class.java)
        val providers = manager.getProviders(true)
        // Sans services Google : « fused » du système (Android 12), sinon réseau puis GPS.
        val provider = listOf("fused", LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER).firstOrNull { it in providers } ?: return null
        val latch = CountDownLatch(1)
        var fix: Location? = null
        val cancel = CancellationSignal()
        var listener: LocationListener? = null
        if (Build.VERSION.SDK_INT >= 30) {
            manager.getCurrentLocation(provider, cancel, context.mainExecutor) { fix = it; latch.countDown() }
        } else {
            listener = LocationListener { fix = it; latch.countDown() }
            @Suppress("DEPRECATION")
            manager.requestSingleUpdate(provider, listener, Looper.getMainLooper())
        }
        if (!latch.await(FIX_TIMEOUT_S, TimeUnit.SECONDS)) cancel.cancel()
        listener?.let { manager.removeUpdates(it) }
        // Position en cache seulement si elle est récente : une vieille position serait datée d'aujourd'hui.
        val found = fix ?: providers.mapNotNull { manager.getLastKnownLocation(it) }
            .filter { SystemClock.elapsedRealtimeNanos() - it.elapsedRealtimeNanos < FRESH_MS * 1_000_000 }
            .minByOrNull { it.accuracy }
        return found?.takeIf { it.hasAccuracy() }?.let { JSONObject().put("lat", it.latitude).put("lon", it.longitude).put("accuracy", it.accuracy.toDouble()) }
    }

    @SuppressLint("MissingPermission") // type de réseau refusé sur certains appareils : appel protégé par runCatching
    private fun network(context: Context, withName: Boolean): JSONObject {
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        val active = connectivity.activeNetwork
        val capabilities = active?.let { connectivity.getNetworkCapabilities(it) }
        val type = when {
            capabilities == null -> "none"
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            else -> "other"
        }
        val json = JSONObject().put("type", type)
        val telephony = context.getSystemService(TelephonyManager::class.java)
        telephony.networkOperatorName.takeIf { it.isNotBlank() }?.let { json.put("operator", it.take(60)) }
        telephony.signalStrength?.let { json.put("level", it.level.coerceIn(0, 4)) }
        if (Build.VERSION.SDK_INT >= 33) runCatching { generation(telephony.dataNetworkType) }.getOrNull()?.let { json.put("generation", it) }
        active?.let { connectivity.getLinkProperties(it) }?.linkAddresses
            ?.firstOrNull { it.address is Inet4Address }?.address?.hostAddress?.let { json.put("ip", it) }
        if (withName && type == "wifi") {
            @Suppress("DEPRECATION")
            val ssid = context.applicationContext.getSystemService(WifiManager::class.java).connectionInfo?.ssid?.removeSurrounding("\"")
            if (!ssid.isNullOrBlank() && ssid != "<unknown ssid>") json.put("ssid", ssid.take(64))
        }
        return json
    }

    private fun generation(type: Int): String? = when (type) {
        TelephonyManager.NETWORK_TYPE_GPRS, TelephonyManager.NETWORK_TYPE_EDGE, TelephonyManager.NETWORK_TYPE_CDMA, TelephonyManager.NETWORK_TYPE_GSM -> "2g"
        TelephonyManager.NETWORK_TYPE_UMTS, TelephonyManager.NETWORK_TYPE_HSDPA, TelephonyManager.NETWORK_TYPE_HSUPA,
        TelephonyManager.NETWORK_TYPE_HSPA, TelephonyManager.NETWORK_TYPE_HSPAP, TelephonyManager.NETWORK_TYPE_EVDO_0 -> "3g"
        TelephonyManager.NETWORK_TYPE_LTE -> "4g"
        TelephonyManager.NETWORK_TYPE_NR -> "5g"
        else -> null
    }

    @Suppress("DEPRECATION") // constantes TYPE_* : seules acceptées par NetworkStatsManager
    private fun usage(context: Context): JSONObject {
        val stats = context.getSystemService(NetworkStatsManager::class.java)
        val since = ZonedDateTime.now(ZoneId.systemDefault()).toLocalDate().withDayOfMonth(1).atStartOfDay(ZoneId.systemDefault()).toInstant()
        fun total(type: Int): Long {
            val bucket = stats.querySummaryForDevice(type, null, since.toEpochMilli(), Instant.now().toEpochMilli())
            return bucket.rxBytes + bucket.txBytes
        }
        return JSONObject().put("since", since.toString())
            .put("mobileBytes", total(ConnectivityManager.TYPE_MOBILE)).put("wifiBytes", total(ConnectivityManager.TYPE_WIFI))
    }
}
