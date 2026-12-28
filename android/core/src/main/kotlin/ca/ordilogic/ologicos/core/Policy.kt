package ca.ordilogic.ologicos.core

import org.json.JSONObject

/** Ce que le serveur accepte. Il restreint seulement : chaque catégorie doit aussi être acceptée sur le téléphone. */
data class Policy(val location: Boolean, val network: Boolean, val usage: Boolean, val from: String = "", val to: String = "") {
    /** Position et nom du Wi-Fi : dans la plage horaire (minute locale du jour) ; sans plage, toujours. */
    fun tracksAt(minuteOfDay: Int): Boolean {
        val start = minutes(from) ?: return true
        val end = minutes(to) ?: return true
        return if (start <= end) minuteOfDay in start until end else minuteOfDay >= start || minuteOfDay < end
    }

    fun toJson(): JSONObject = JSONObject().put("location", location).put("network", network).put("usage", usage).put("from", from).put("to", to)

    companion object {
        private fun minutes(text: String): Int? =
            Regex("([01]\\d|2[0-3]):([0-5]\\d)").matchEntire(text)?.destructured?.let { (h, m) -> h.toInt() * 60 + m.toInt() }

        /** `null` : serveur sans ces fonctions, rien de plus à envoyer. */
        fun parse(json: JSONObject?): Policy? = json?.let {
            Policy(it.optBoolean("location"), it.optBoolean("network"), it.optBoolean("usage"), it.optString("from"), it.optString("to"))
        }
    }
}

/** Catégories acceptées sur le téléphone ET autorisées par Android. */
data class Sharing(val location: Boolean, val network: Boolean, val usage: Boolean) {
    fun toJson(): JSONObject = JSONObject().put("location", location).put("network", network).put("usage", usage)
}
