package ca.ordilogic.ologicos

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.Switch
import android.widget.TextView

/** Consentement, catégorie par catégorie : ce qui est activé ici part vers le serveur, rien d'autre. */
class ConsentActivity : Activity() {
    private lateinit var store: Store

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        setContentView(R.layout.activity_consent)
        findViewById<Switch>(R.id.location).setOnCheckedChangeListener { view, on ->
            if (!view.isPressed) return@setOnCheckedChangeListener
            store.shareLocation = on
            if (on) askLocation()
            changed()
        }
        findViewById<Switch>(R.id.network).setOnCheckedChangeListener { view, on ->
            if (!view.isPressed) return@setOnCheckedChangeListener
            store.shareNetwork = on
            changed()
        }
        findViewById<Switch>(R.id.usage).setOnCheckedChangeListener { view, on ->
            if (!view.isPressed) return@setOnCheckedChangeListener
            store.shareUsage = on
            if (on && !Collect.hasUsageAccess(this)) askUsage()
            changed()
        }
        findViewById<Button>(R.id.location_grant).setOnClickListener { askLocation() }
        findViewById<Button>(R.id.usage_grant).setOnClickListener { askUsage() }
        findViewById<Button>(R.id.done).setOnClickListener { finish() }
    }

    override fun onResume() {
        super.onResume()
        refresh()
        TelemetryService.start(this) // permissions accordées dans les réglages : le service s'ajuste
    }

    /** D'abord la position « pendant l'utilisation », puis « toujours » (Android impose deux demandes). */
    private fun askLocation() {
        val fine = Manifest.permission.ACCESS_FINE_LOCATION
        if (checkSelfPermission(fine) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(fine, Manifest.permission.ACCESS_COARSE_LOCATION), FINE)
        } else if (!Collect.hasLocationPermission(this)) {
            requestPermissions(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION), BACKGROUND)
        }
    }

    private fun askUsage() {
        val settings = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS, Uri.parse("package:$packageName"))
        runCatching { startActivity(settings) }.onFailure { startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)) }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == FINE && grantResults.any { it == android.content.pm.PackageManager.PERMISSION_GRANTED }) askLocation()
        changed()
    }

    private fun changed() {
        refresh()
        TelemetryService.start(this) // notification permanente, type du service et envoi à jour
    }

    private fun refresh() {
        val policy = store.policy
        row(R.id.location, R.id.location_state, R.id.location_grant, store.shareLocation, policy?.location == true, Collect.hasLocationPermission(this))
        row(R.id.network, R.id.network_state, null, store.shareNetwork, policy?.network == true, true)
        row(R.id.usage, R.id.usage_state, R.id.usage_grant, store.shareUsage, policy?.usage == true, Collect.hasUsageAccess(this))
        val hours = findViewById<TextView>(R.id.hours)
        hours.visibility = if (policy != null && policy.from.isNotEmpty()) View.VISIBLE else View.GONE
        if (policy != null) hours.text = getString(R.string.consent_hours, policy.from, policy.to)
    }

    private fun row(switchId: Int, stateId: Int, grantId: Int?, consented: Boolean, allowed: Boolean, permitted: Boolean) {
        findViewById<Switch>(switchId).isChecked = consented
        val state = findViewById<TextView>(stateId)
        val text = when {
            !allowed -> R.string.consent_blocked
            consented && !permitted -> R.string.consent_missing
            else -> null
        }
        state.visibility = if (text == null) View.GONE else View.VISIBLE
        if (text != null) state.setText(text)
        grantId?.let { findViewById<Button>(it).visibility = if (consented && !permitted) View.VISIBLE else View.GONE }
    }

    private companion object {
        const val FINE = 10
        const val BACKGROUND = 11
    }
}
