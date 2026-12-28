package ca.ordilogic.ologicos.core

import org.json.JSONObject

private const val APK_MAX = 30L * 1024 * 1024
private val VERSION = Regex("""(\d{1,4})\.(\d{1,2})\.(\d{1,2})""")
private val SHA256 = Regex("[0-9a-f]{64}")

/** Mise à jour annoncée par le message `update` : jamais d'adresse, l'APK vient du serveur appairé. */
data class UpdateOffer(val version: String, val size: Long, val sha256: String) {
    /** Faux pour une version égale, plus ancienne ou illisible. */
    fun newerThan(installed: String): Boolean {
        val offered = parts(version) ?: return false
        val current = parts(installed) ?: return false
        return offered.zip(current).firstOrNull { it.first != it.second }?.let { it.first > it.second } == true
    }

    companion object {
        fun parse(data: JSONObject): UpdateOffer? {
            val offer = UpdateOffer(data.optString("version"), data.optLong("size"), data.optString("sha256"))
            return offer.takeIf { parts(it.version) != null && it.size in 1..APK_MAX && SHA256.matches(it.sha256) }
        }

        private fun parts(version: String): List<Int>? = VERSION.matchEntire(version)?.destructured?.toList()?.map { it.toInt() }
    }
}
