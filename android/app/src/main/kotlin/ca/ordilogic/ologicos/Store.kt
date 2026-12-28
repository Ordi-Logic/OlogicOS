package ca.ordilogic.ologicos

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import ca.ordilogic.ologicos.core.Policy
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val KEY_ALIAS = "ologicos.device"

/** Réglages de l'appareil. Le jeton est chiffré par une clé du Keystore, qui ne quitte jamais le téléphone. */
class Store(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("ologicos", Context.MODE_PRIVATE)

    var url: String?
        get() = prefs.getString("url", null)
        set(v) = prefs.edit().putString("url", v).apply()
    var pin: String?
        get() = prefs.getString("pin", null)
        set(v) = prefs.edit().putString("pin", v).apply()
    var name: String?
        get() = prefs.getString("name", null)
        set(v) = prefs.edit().putString("name", v).apply()
    var telemetryMin: Int
        get() = prefs.getInt("telemetryMin", 15)
        set(v) = prefs.edit().putInt("telemetryMin", v.coerceIn(5, 720)).apply()
    var lastSentAt: Long
        get() = prefs.getLong("lastSentAt", 0)
        set(v) = prefs.edit().putLong("lastSentAt", v).apply()
    /** Code du dernier envoi : `ok`, `retry`, `disabled`, `rejected`, `revoked`. */
    var lastResult: String?
        get() = prefs.getString("lastResult", null)
        set(v) = prefs.edit().putString("lastResult", v).apply()

    /** Messages déjà affichés (voir `SeenIds`). */
    var seenIds: String?
        get() = prefs.getString("seenIds", null)
        set(v) = prefs.edit().putString("seenIds", v).apply()

    /** Consentement donné sur ce téléphone, catégorie par catégorie ; tout est refusé au départ. */
    var shareLocation: Boolean
        get() = prefs.getBoolean("shareLocation", false)
        set(v) = prefs.edit().putBoolean("shareLocation", v).apply()
    var shareNetwork: Boolean
        get() = prefs.getBoolean("shareNetwork", false)
        set(v) = prefs.edit().putBoolean("shareNetwork", v).apply()
    var shareUsage: Boolean
        get() = prefs.getBoolean("shareUsage", false)
        set(v) = prefs.edit().putBoolean("shareUsage", v).apply()

    /** Dernière politique reçue du serveur ; `null` = serveur sans position ni réseau. */
    var policy: Policy?
        get() = prefs.getString("policy", null)?.let { runCatching { Policy.parse(JSONObject(it)) }.getOrNull() }
        set(v) = prefs.edit().putString("policy", v?.toJson()?.toString()).apply()

    fun resetSharing() {
        shareLocation = false
        shareNetwork = false
        shareUsage = false
    }

    var token: String?
        get() = try {
            prefs.getString("token", null)?.let { stored ->
                val (iv, data) = stored.split(":").map { Base64.decode(it, Base64.NO_WRAP) }
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
                String(cipher.doFinal(data))
            }
        } catch (_: Exception) {
            null // clé perdue (restauration, réinitialisation) : il faudra appairer de nouveau
        }
        set(v) {
            if (v == null) {
                prefs.edit().remove("token").apply()
                return
            }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key())
            val data = cipher.doFinal(v.toByteArray())
            val encode = { b: ByteArray -> Base64.encodeToString(b, Base64.NO_WRAP) }
            prefs.edit().putString("token", "${encode(cipher.iv)}:${encode(data)}").apply()
        }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build(),
        )
        return generator.generateKey()
    }

    fun clear() = prefs.edit().clear().apply()
}
