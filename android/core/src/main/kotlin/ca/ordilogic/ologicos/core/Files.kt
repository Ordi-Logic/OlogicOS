package ca.ordilogic.ologicos.core

import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import org.json.JSONObject
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.TimeUnit

/** Échange de fichiers avec les stockages associés à ce téléphone. Protocole : docs/modules/mobile-devices.md. */
data class RemoteShare(val id: String, val name: String, val writable: Boolean)

data class RemoteEntry(val name: String, val directory: Boolean, val size: Long?)

/** Réponse de refus du serveur (401 : téléphone révoqué ; 404 sur les partages : serveur trop ancien ou partage retiré). */
class FileError(val status: Int, val code: String) : IOException("$status $code")

private const val MAX_NAME_BYTES = 255

/** Nom de fichier acceptable par le serveur : un nom venu d'une autre application n'est jamais fiable. */
fun safeName(name: String?): String {
    var clean = (name ?: "").map { if (it == '/' || it == '\\' || it.code < 32 || it.code == 127) '_' else it }.joinToString("").trim()
    if (clean.isEmpty() || clean == "." || clean == "..") return "file"
    val dot = clean.lastIndexOf('.')
    var extension = if (dot > 0) clean.substring(dot).takeIf { it.length <= 16 } ?: "" else ""
    var stem = clean.dropLast(extension.length)
    // Marge pour le suffixe « (100) » ajouté par le serveur en cas de conflit.
    while (stem.isNotEmpty() && (stem + extension).toByteArray().size > MAX_NAME_BYTES - 8) {
        stem = stem.dropLast(if (stem.last().isLowSurrogate()) 2 else 1)
    }
    if (stem.isEmpty()) { stem = "file"; extension = "" }
    clean = stem + extension
    return clean
}

class FilesApi(client: OkHttpClient, private val baseUrl: String, private val token: String) {
    private val short = client
    /** Sans limite de durée totale : la taille d'un fichier n'est pas bornée. */
    private val long = client.newBuilder().callTimeout(0, TimeUnit.SECONDS).readTimeout(150, TimeUnit.SECONDS).writeTimeout(150, TimeUnit.SECONDS).build()

    private fun request(path: String, vararg query: Pair<String, String>): Request.Builder {
        val url = (baseUrl.trimEnd('/') + "/api/modules/mobile-devices/device/files" + path).toHttpUrl().newBuilder()
        query.forEach { (key, value) -> url.addQueryParameter(key, value) }
        return Request.Builder().url(url.build()).header("Authorization", "Bearer $token")
    }

    private fun json(call: Call): JSONObject = call.execute().use { response ->
        val body = try { JSONObject(response.body?.string().orEmpty()) } catch (_: Exception) { JSONObject() }
        if (!response.isSuccessful) throw FileError(response.code, body.optString("error"))
        body
    }

    fun shares(): List<RemoteShare> {
        val rows = json(short.newCall(request("/shares").build())).getJSONArray("shares")
        return (0 until rows.length()).map { rows.getJSONObject(it) }
            .map { RemoteShare(it.getString("id"), it.getString("name"), it.optString("access") == "write") }
    }

    fun list(share: String, path: String): List<RemoteEntry> {
        val rows = json(short.newCall(request("", "share" to share, "path" to path).build())).getJSONArray("entries")
        return (0 until rows.length()).map { rows.getJSONObject(it) }
            .map { RemoteEntry(it.getString("name"), it.optString("type") == "dir", if (it.isNull("size")) null else it.optLong("size")) }
            .sortedWith(compareBy({ !it.directory }, { it.name.lowercase() }))
    }

    fun createFolder(share: String, path: String, name: String) {
        val body = JSONObject().put("share", share).put("path", path).put("name", name)
        json(short.newCall(request("/folder").post(body.toString().toRequestBody("application/json; charset=utf-8".toMediaType())).build()))
    }

    /** `onCall` remet l'appel à l'appelant pour qu'il puisse l'annuler. */
    fun download(share: String, path: String, out: OutputStream, onCall: (Call) -> Unit = {}, onProgress: (Long, Long) -> Unit = { _, _ -> }) {
        val call = long.newCall(request("/content", "share" to share, "path" to path).build())
        onCall(call)
        call.execute().use { response ->
            if (!response.isSuccessful) throw FileError(response.code, "")
            val total = response.body!!.contentLength()
            val input = response.body!!.byteStream()
            val buffer = ByteArray(65_536)
            var done = 0L
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                out.write(buffer, 0, read)
                done += read
                onProgress(done, total)
            }
            if (total >= 0 && done != total) throw IOException("incomplete")
        }
    }

    /** Renvoie le nom retenu par le serveur, qui n'écrase jamais un fichier. `length` : -1 si inconnue. */
    fun upload(
        share: String, path: String, name: String, length: Long, open: () -> InputStream,
        onCall: (Call) -> Unit = {}, onProgress: (Long, Long) -> Unit = { _, _ -> },
    ): String {
        val body = object : RequestBody() {
            override fun contentType() = "application/octet-stream".toMediaType()
            override fun contentLength() = length
            override fun isOneShot() = true
            override fun writeTo(sink: BufferedSink) {
                open().use { input ->
                    val buffer = ByteArray(65_536)
                    var done = 0L
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        sink.write(buffer, 0, read)
                        done += read
                        onProgress(done, length)
                    }
                }
            }
        }
        val call = long.newCall(request("/content", "share" to share, "path" to path, "name" to name).post(body).build())
        onCall(call)
        return json(call).getString("name")
    }
}
