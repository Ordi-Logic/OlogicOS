package ca.ordilogic.ologicos

import android.app.Activity
import android.app.KeyguardManager
import android.os.SystemClock

const val UNLOCK_REQUEST = 20
private const val VALID_MS = 5 * 60_000L

/** Les fichiers et les demandes d'approbation demandent le déverrouillage du téléphone (code ou biométrie), s'il en a un ; valable 5 minutes. */
object DeviceLock {
    private var unlockedAt: Long? = null

    fun locked(activity: Activity): Boolean {
        val keyguard = activity.getSystemService(KeyguardManager::class.java)
        if (!keyguard.isDeviceSecure) return false
        return unlockedAt?.let { SystemClock.elapsedRealtime() - it > VALID_MS } ?: true
    }

    @Suppress("DEPRECATION") // sans AndroidX : l'écran système de confirmation suffit
    fun ask(activity: Activity, title: Int = R.string.files_title, text: Int = R.string.files_unlock) {
        val intent = activity.getSystemService(KeyguardManager::class.java)
            .createConfirmDeviceCredentialIntent(activity.getString(title), activity.getString(text))
        if (intent == null) activity.finish() else activity.startActivityForResult(intent, UNLOCK_REQUEST)
    }

    fun unlocked() {
        unlockedAt = SystemClock.elapsedRealtime()
    }
}
