package ca.ordilogic.ologicos.core

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** Mesures en attente d'envoi, conservées sur disque pendant les coupures. Les plus anciennes sont écartées au-delà de `capacity`. */
class SampleQueue(private val file: File, private val capacity: Int = 500) {
    private var items: List<JSONObject> = load()

    private fun load(): List<JSONObject> = try {
        val array = JSONArray(file.readText())
        (0 until array.length()).map { array.getJSONObject(it) }
    } catch (_: Exception) {
        emptyList() // absent ou abîmé
    }

    private fun save() {
        val temp = File(file.path + ".tmp")
        temp.writeText(JSONArray(items).toString())
        if (!temp.renameTo(file)) { file.writeText(temp.readText()); temp.delete() }
    }

    @Synchronized fun size(): Int = items.size
    @Synchronized fun add(sample: JSONObject) { items = (items + sample).takeLast(capacity); save() }
    @Synchronized fun peek(max: Int): List<JSONObject> = items.take(max)
    @Synchronized fun remove(sent: List<JSONObject>) { items = items.filterNot { item -> sent.any { it === item } }; save() }
    /** Partage retiré : ces champs ne partent pas, même déjà en file. */
    @Synchronized fun strip(vararg keys: String) {
        items.forEach { item -> keys.forEach { item.remove(it) } }
        if (items.isNotEmpty()) save()
    }
    @Synchronized fun clear() { items = emptyList(); file.delete() }
}

/** Vide la file par lots de 100 ; s'arrête au premier envoi non abouti. Retourne le dernier résultat (`null` = rien à envoyer). */
fun flush(queue: SampleQueue, api: Api, token: String, device: DeviceInfo): SendResult? {
    var last: SendResult? = null
    while (true) {
        val batch = queue.peek(100)
        if (batch.isEmpty()) return last
        val result = api.send(token, batch, device)
        last = result
        if (result !is SendResult.Accepted && result != SendResult.Rejected) return result
        queue.remove(batch)
    }
}
