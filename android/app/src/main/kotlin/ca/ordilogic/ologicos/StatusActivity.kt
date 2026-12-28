package ca.ordilogic.ologicos

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.TextView
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.Executors

/** Ce que le téléphone transmet, quand, et les moyens d'arrêter. */
class StatusActivity : Activity() {
    private val executor = Executors.newSingleThreadExecutor()
    private lateinit var store: Store

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        setContentView(R.layout.activity_status)
        findViewById<Button>(R.id.send).setOnClickListener { send(it) }
        findViewById<Button>(R.id.shared).setOnClickListener { startActivity(Intent(this, ConsentActivity::class.java)) }
        findViewById<Button>(R.id.battery).setOnClickListener { exemptFromBatteryOptimization() }
        findViewById<Button>(R.id.again).setOnClickListener {
            startActivity(Intent(this, MainActivity::class.java).putExtra(EXTRA_PAIR_AGAIN, true))
            finish()
        }
        findViewById<Button>(R.id.unpair).setOnClickListener { unpair() }
    }

    override fun onResume() {
        super.onResume()
        refresh()
    }

    private fun refresh() {
        val paired = store.token != null
        val sent = if (store.lastSentAt > 0) DateFormat.getDateTimeInstance().format(Date(store.lastSentAt)) else getString(R.string.never)
        val result = when (store.lastResult) {
            "ok" -> R.string.result_ok
            "retry" -> R.string.result_retry
            "disabled" -> R.string.result_disabled
            "rejected" -> R.string.result_rejected
            "revoked" -> R.string.result_revoked
            else -> R.string.result_none
        }
        val summary = getString(
            R.string.status_details,
            store.name.orEmpty(), store.url.orEmpty(), getString(result), sent, Telemetry.queue(this).size(), store.telemetryMin,
        )
        val certificate = store.pin?.let { getString(R.string.pinned_certificate, it) }
        val instant = if (paired) getString(if (Connection.connected) R.string.instant_on else R.string.instant_off) else null
        findViewById<TextView>(R.id.details).text = listOfNotNull(summary, instant, certificate).joinToString("\n\n")
        findViewById<Button>(R.id.send).isEnabled = paired
        findViewById<View>(R.id.shared).visibility = if (paired && store.policy != null) View.VISIBLE else View.GONE
        val exempt = getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)
        findViewById<View>(R.id.battery_block).visibility = if (paired && !exempt) View.VISIBLE else View.GONE
    }

    private fun send(button: View) {
        button.isEnabled = false
        executor.execute {
            runCatching { Telemetry.collectAndSend(this) }
            runOnUiThread { if (!isDestroyed) refresh() }
        }
    }

    // Distribution par APK : la demande directe est permise, sans elle Android suspend les envois en veille.
    @SuppressLint("BatteryLife")
    private fun exemptFromBatteryOptimization() {
        startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
    }

    private fun unpair() {
        AlertDialog.Builder(this)
            .setMessage(R.string.confirm_unpair)
            .setPositiveButton(R.string.unpair) { _, _ ->
                TelemetryService.stop(this)
                Telemetry.queue(this).clear()
                store.clear()
                android.webkit.CookieManager.getInstance().removeAllCookies(null)
                android.webkit.WebStorage.getInstance().deleteAllData()
                startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP).putExtra(EXTRA_PAIR_AGAIN, true))
                finish()
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    override fun onDestroy() {
        executor.shutdown()
        super.onDestroy()
    }
}
