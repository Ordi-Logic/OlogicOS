package ca.ordilogic.ologicos.core

import org.json.JSONObject

/** Message poussé par le serveur : `ring`, `locate`, `message`, `alert` ou `update`. */
data class ServerMessage(val id: String, val kind: String, val data: JSONObject)

/** Lit un flux `text/event-stream` ligne par ligne ; les commentaires (`: ping`) et `retry` sont ignorés. */
class SseParser(private val onMessage: (ServerMessage) -> Unit) {
    private var event = ""
    private val data = StringBuilder()

    fun line(line: String) {
        when {
            line.isEmpty() -> dispatch()
            line.startsWith("event:") -> event = line.substring(6).trim()
            line.startsWith("data:") -> {
                if (data.isNotEmpty()) data.append('\n')
                data.append(line.substring(5).removePrefix(" "))
            }
        }
    }

    private fun dispatch() {
        val json = try { if (data.isEmpty()) null else JSONObject(data.toString()) } catch (_: Exception) { null }
        val id = json?.optString("id").orEmpty()
        if (json != null && id.matches(ID) && event.isNotEmpty()) onMessage(ServerMessage(id, event, json))
        event = ""
        data.clear()
    }

    private companion object {
        val ID = Regex("[A-Za-z0-9_-]{8,32}") // repris dans l'adresse de l'accusé
    }
}

/** Pourquoi le flux s'est terminé. */
enum class StreamEnd { REVOKED, DISABLED, CLOSED }

/** Attente avant de se reconnecter : de 5 s à 5 min, remise à zéro après une connexion réussie. */
class Backoff(private val first: Long = 5_000, private val max: Long = 300_000) {
    private var next = first
    fun next(): Long = next.also { next = (next * 2).coerceAtMost(max) }
    fun reset() { next = first }
}

/** Identifiants déjà traités : un accusé perdu fait renvoyer le message, qui ne doit pas sonner deux fois. */
class SeenIds(initial: String?, private val capacity: Int = 200) {
    private val ids = LinkedHashSet(initial.orEmpty().split(',').filter { it.isNotEmpty() })

    /** Vrai la première fois seulement. */
    @Synchronized
    fun add(id: String): Boolean {
        if (!ids.add(id)) return false
        while (ids.size > capacity) ids.remove(ids.first())
        return true
    }

    @Synchronized
    fun serialize(): String = ids.joinToString(",")
}
