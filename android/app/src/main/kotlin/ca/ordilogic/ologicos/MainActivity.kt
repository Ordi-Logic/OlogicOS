package ca.ordilogic.ologicos

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import android.widget.Button
import android.widget.TextView
import ca.ordilogic.ologicos.core.ActionTarget
import ca.ordilogic.ologicos.core.Api
import ca.ordilogic.ologicos.core.PairResult
import ca.ordilogic.ologicos.core.PairingPayload
import ca.ordilogic.ologicos.core.httpClient
import ca.ordilogic.ologicos.core.probeFingerprint
import com.google.zxing.integration.android.IntentIntegrator
import java.util.concurrent.Executors
import javax.net.ssl.SSLException

const val EXTRA_PAIR_AGAIN = "pairAgain"

/** Écran d'appairage tant que le téléphone n'est relié à aucun serveur, puis interface web de ce serveur. */
class MainActivity : Activity() {
    private val executor = Executors.newSingleThreadExecutor()
    private lateinit var store: Store
    private var portal: Portal? = null
    /** Demande touchée dans une notification, à montrer une fois le téléphone déverrouillé. */
    private var target: ActionTarget? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        render(intent?.getBooleanExtra(EXTRA_PAIR_AGAIN, false) == true)
        if (savedInstanceState == null) openTarget(intent)
    }

    private fun openTarget(intent: Intent?) {
        target = ActionTarget.of(intent?.getStringExtra(EXTRA_MODULE), intent?.getStringExtra(EXTRA_REF)) ?: return
        if (DeviceLock.locked(this)) DeviceLock.ask(this, R.string.approval_title, R.string.approval_unlock) else showTarget()
    }

    private fun showTarget() {
        target?.let { portal?.open(it) }
        target = null
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.getBooleanExtra(EXTRA_PAIR_AGAIN, false) || (portal != null && store.url == null)) render(intent.getBooleanExtra(EXTRA_PAIR_AGAIN, false))
        openTarget(intent)
    }

    private fun render(pairAgain: Boolean) {
        val url = store.url
        portal?.view?.destroy()
        portal = null
        if (url == null || pairAgain) {
            setContentView(R.layout.activity_setup)
            findViewById<Button>(R.id.scan).setOnClickListener { scan() }
        } else {
            setContentView(R.layout.activity_main)
            portal = Portal(this, findViewById<WebView>(R.id.web), url, store.pin)
            TelemetryService.start(this)
        }
        invalidateOptionsMenu()
    }

    private fun scan() {
        IntentIntegrator(this)
            .setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
            .setPrompt(getString(R.string.scan_prompt))
            .setBeepEnabled(false)
            .setOrientationLocked(false)
            .initiateScan()
    }

    @Deprecated("API Activity sans AndroidX")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == FILE_CHOOSER) {
            portal?.onFileChosen(resultCode, data)
            return
        }
        if (requestCode == UNLOCK_REQUEST) {
            if (resultCode == RESULT_OK) {
                DeviceLock.unlocked()
                showTarget()
            } else {
                target = null
            }
            return
        }
        val scanned = IntentIntegrator.parseActivityResult(requestCode, resultCode, data)
        if (scanned == null) {
            @Suppress("DEPRECATION")
            super.onActivityResult(requestCode, resultCode, data)
            return
        }
        val contents = scanned.contents ?: return
        val payload = PairingPayload.parse(contents)
        if (payload == null) {
            message(getString(R.string.invalid_qr))
            return
        }
        // Un QR peut venir de n'importe où : l'adresse est montrée avant tout contact.
        confirm(getString(R.string.confirm_server, payload.url)) { pair(payload, null) }
    }

    private fun pair(payload: PairingPayload, pin: String?) {
        status(getString(R.string.pairing))
        executor.execute {
            val device = Telemetry.deviceInfo()
            val outcome = runCatching { Api(httpClient(pin), payload.url).pair(payload.code, "${device.manufacturer} ${device.model}", device) }
            // Certificat non reconnu : rien n'a été envoyé. On lit son empreinte pour la faire confirmer.
            val presented = if (pin == null && outcome.exceptionOrNull() is SSLException) runCatching { probeFingerprint(payload.url) }.getOrNull() else null
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                if (presented != null) {
                    confirm(getString(R.string.confirm_certificate, presented)) { pair(payload, presented) }
                    status("")
                } else {
                    finishPairing(payload, pin, outcome.getOrNull())
                }
            }
        }
    }

    private fun finishPairing(payload: PairingPayload, pin: String?, result: PairResult?) {
        status("")
        when (result) {
            is PairResult.Paired -> {
                if (store.url != null && store.url != payload.url) forgetSession()
                TelemetryService.stop(this)
                Telemetry.queue(this).clear()
                store.url = payload.url
                store.pin = pin
                store.name = result.name
                store.telemetryMin = result.telemetryMin
                store.token = result.token
                store.policy = result.policy
                store.resetSharing() // un nouvel appairage redemande le consentement
                store.lastResult = null
                store.lastSentAt = 0
                if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
                render(false)
                if (result.policy != null) startActivity(Intent(this, ConsentActivity::class.java))
            }
            PairResult.InvalidCode -> message(getString(R.string.invalid_code))
            PairResult.LimitReached -> message(getString(R.string.limit_reached))
            is PairResult.Failed -> message(getString(R.string.pair_failed, result.status.toString()))
            null -> message(getString(R.string.unreachable))
        }
    }

    private fun forgetSession() {
        CookieManager.getInstance().removeAllCookies(null)
        WebStorage.getInstance().deleteAllData()
    }

    private fun status(text: String) {
        findViewById<TextView>(R.id.status)?.text = text
        findViewById<Button>(R.id.scan)?.isEnabled = text.isEmpty()
    }

    private fun message(text: String) {
        AlertDialog.Builder(this).setMessage(text).setPositiveButton(android.R.string.ok, null).show()
    }

    private fun confirm(text: String, action: () -> Unit) {
        AlertDialog.Builder(this)
            .setMessage(text)
            .setPositiveButton(R.string.continue_action) { _, _ -> action() }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menuInflater.inflate(R.menu.main, menu)
        return true
    }

    override fun onPrepareOptionsMenu(menu: Menu): Boolean {
        menu.findItem(R.id.reload).isVisible = portal != null
        menu.findItem(R.id.status_item).isVisible = store.url != null
        menu.findItem(R.id.files_item).isVisible = store.url != null
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean = when (item.itemId) {
        R.id.reload -> true.also { portal?.view?.reload() }
        R.id.files_item -> true.also { startActivity(Intent(this, FilesActivity::class.java)) }
        R.id.status_item -> true.also { startActivity(Intent(this, StatusActivity::class.java)) }
        else -> super.onOptionsItemSelected(item)
    }

    @Deprecated("API Activity sans AndroidX")
    override fun onBackPressed() {
        if (portal?.back() == true) return
        // Retour sur l'écran d'appairage ouvert depuis un téléphone déjà relié.
        if (portal == null && store.url != null && findViewById<View>(R.id.scan) != null) {
            render(false)
            return
        }
        @Suppress("DEPRECATION")
        super.onBackPressed()
    }

    override fun onDestroy() {
        executor.shutdown()
        portal?.view?.destroy()
        super.onDestroy()
    }
}
