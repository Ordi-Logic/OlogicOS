package ca.ordilogic.ologicos

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Reprend les envois après un redémarrage ou une mise à jour de l'application. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) TelemetryService.start(context)
    }
}
