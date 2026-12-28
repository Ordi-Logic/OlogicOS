package ca.ordilogic.ologicos.core

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject

/** Contenu du QR affiché par la console : `{"v":1,"url":"https://…","code":"…"}`. */
data class PairingPayload(val url: String, val code: String) {
    companion object {
        /** `null` si le code scanné n'est pas un appairage OlogicOS valide (HTTPS obligatoire). */
        fun parse(text: String): PairingPayload? = try {
            val json = JSONObject(text)
            val url = json.getString("url").toHttpUrlOrNull()
            val code = json.getString("code")
            if (json.getInt("v") != 1 || url == null || !url.isHttps || url.username.isNotEmpty() || url.password.isNotEmpty() || code.length !in 1..64) null
            else PairingPayload(originOf(url.toString())!!, code)
        } catch (_: Exception) {
            null
        }
    }
}

/** Origine (`schéma://hôte[:port]`) d'une adresse http(s), sinon `null`. */
fun originOf(address: String): String? {
    val u = address.toHttpUrlOrNull() ?: return null
    val host = if (u.host.contains(':')) "[${u.host}]" else u.host
    val port = if (u.port == okhttp3.HttpUrl.defaultPort(u.scheme)) "" else ":${u.port}"
    return "${u.scheme}://$host$port"
}
