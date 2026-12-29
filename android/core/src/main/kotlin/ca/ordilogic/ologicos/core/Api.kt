package ca.ordilogic.ologicos.core

import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/** Protocole : docs/modules/mobile-devices.md. */
private const val BASE = "/api/modules/mobile-devices"
private val JSON = "application/json; charset=utf-8".toMediaType()
private const val MAX_LINE = 16_384L

data class DeviceInfo(
    val manufacturer: String, val model: String, val androidVersion: String, val appVersion: String,
    /** Annoncé seulement à un serveur qui envoie une politique. */
    val collect: Sharing? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("manufacturer", manufacturer.take(60)).put("model", model.take(80))
        .put("androidVersion", androidVersion.take(20)).put("appVersion", appVersion.take(20))
        .apply { collect?.let { put("collect", it.toJson()) } }
}

sealed interface PairResult {
    data class Paired(val token: String, val name: String, val telemetryMin: Int, val policy: Policy? = null) : PairResult
    /** Code expiré ou déjà utilisé. */
    data object InvalidCode : PairResult
    /** Plafond de téléphones de la licence atteint. */
    data object LimitReached : PairResult
    data class Failed(val status: Int) : PairResult
}

sealed interface SendResult {
    data class Accepted(val telemetryMin: Int, val policy: Policy? = null) : SendResult
    /** Jeton révoqué ou propriétaire désactivé : appairer de nouveau. */
    data object Revoked : SendResult
    /** Instance désactivée dans la console : réessayer plus tard. */
    data object Disabled : SendResult
    /** Lot refusé par la validation : le renvoyer ne servirait à rien. */
    data object Rejected : SendResult
    /** Coupure, serveur en erreur ou débit dépassé. */
    data object Retry : SendResult
}

class Api(private val client: OkHttpClient, private val baseUrl: String) {
    /** Sans limite de durée ; deux battements (50 s) manqués de suite coupent la connexion. */
    private val streaming by lazy { client.newBuilder().callTimeout(0, TimeUnit.SECONDS).readTimeout(150, TimeUnit.SECONDS).build() }

    fun openStream(token: String): Call = streaming.newCall(
        Request.Builder().url(baseUrl.trimEnd('/') + BASE + "/device/stream")
            .header("Authorization", "Bearer $token").header("Accept", "text/event-stream").build(),
    )

    /** Bloque tant que le flux reste ouvert ; `Call.cancel()` l'interrompt. */
    fun readStream(call: Call, onOpen: () -> Unit, onMessage: (ServerMessage) -> Unit): StreamEnd = try {
        call.execute().use { response ->
            when (response.code) {
                200 -> {
                    onOpen()
                    val parser = SseParser(onMessage)
                    val source = response.body!!.source()
                    while (true) parser.line(source.readUtf8LineStrict(MAX_LINE))
                    @Suppress("UNREACHABLE_CODE") StreamEnd.CLOSED
                }
                401 -> StreamEnd.REVOKED
                403 -> StreamEnd.DISABLED
                else -> StreamEnd.CLOSED
            }
        }
    } catch (_: java.io.IOException) {
        StreamEnd.CLOSED
    }

    /**
     * Télécharge la mise à jour dans [target]. Faux, sans fichier laissé, si le serveur refuse ou si la taille ou
     * l'empreinte ne sont pas celles annoncées.
     */
    fun download(token: String, offer: UpdateOffer, target: File): Boolean {
        val request = Request.Builder().url(baseUrl.trimEnd('/') + BASE + "/device/apk").header("Authorization", "Bearer $token").build()
        // Long : le serveur va parfois chercher l'APK avant de répondre.
        val slow = client.newBuilder().callTimeout(10, TimeUnit.MINUTES).readTimeout(150, TimeUnit.SECONDS).build()
        val digest = MessageDigest.getInstance("SHA-256")
        var size = 0L
        val complete = try {
            slow.newCall(request).execute().use { response ->
                if (response.code != 200) return@use false
                val input = response.body!!.byteStream()
                target.outputStream().use { out ->
                    val buffer = ByteArray(65_536)
                    while (size <= offer.size) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        size += read
                        digest.update(buffer, 0, read)
                        out.write(buffer, 0, read)
                    }
                }
                size == offer.size && digest.digest().joinToString("") { "%02x".format(it) } == offer.sha256
            }
        } catch (_: java.io.IOException) {
            false
        }
        if (!complete) target.delete()
        return complete
    }

    /** Décision prise depuis la notification : le jeton à usage unique tient lieu d'identification (jamais celui de l'appareil). */
    fun decide(target: ActionTarget, token: String, approve: Boolean): DecisionResult = try {
        val body = JSONObject().put("token", token).put("action", if (approve) "approve" else "reject")
        val url = "${baseUrl.trimEnd('/')}/api/modules/${target.moduleId}/actions/${target.ref}"
        client.newBuilder().callTimeout(8, TimeUnit.SECONDS).build()
            .newCall(Request.Builder().url(url).post(body.toString().toRequestBody(JSON)).build()).execute().use { response ->
                when (response.code) {
                    200 -> DecisionResult.DONE
                    404 -> DecisionResult.GONE
                    else -> DecisionResult.FAILED
                }
            }
    } catch (_: java.io.IOException) {
        DecisionResult.FAILED
    }

    fun ack(token: String, id: String): Boolean = try {
        post("/device/messages/$id/ack", JSONObject(), token).first == 200
    } catch (_: java.io.IOException) {
        false
    }

    private fun post(path: String, body: JSONObject, token: String? = null): Pair<Int, JSONObject> {
        val request = Request.Builder().url(baseUrl.trimEnd('/') + BASE + path).post(body.toString().toRequestBody(JSON))
        if (token != null) request.header("Authorization", "Bearer $token")
        client.newCall(request.build()).execute().use { response ->
            val json = try { JSONObject(response.body?.string().orEmpty()) } catch (_: Exception) { JSONObject() }
            return response.code to json
        }
    }

    /** Lève `IOException` si le serveur est injoignable ou son certificat refusé. */
    fun pair(code: String, name: String, device: DeviceInfo): PairResult {
        val (status, json) = post("/pair", JSONObject().put("code", code).put("name", name.take(80)).put("device", device.toJson()))
        return when {
            status == 201 && json.optString("token").isNotEmpty() ->
                PairResult.Paired(json.getString("token"), json.optString("name", name), json.optInt("telemetryMin", 15), Policy.parse(json.optJSONObject("policy")))
            status == 401 -> PairResult.InvalidCode
            status == 402 -> PairResult.LimitReached
            else -> PairResult.Failed(status)
        }
    }

    fun send(token: String, samples: List<JSONObject>, device: DeviceInfo): SendResult = try {
        val (status, json) = post("/device/telemetry", JSONObject().put("samples", JSONArray(samples)).put("device", device.toJson()), token)
        when (status) {
            202 -> SendResult.Accepted(json.optInt("telemetryMin", 15), Policy.parse(json.optJSONObject("policy")))
            401 -> SendResult.Revoked
            403 -> SendResult.Disabled
            400, 413 -> SendResult.Rejected
            else -> SendResult.Retry
        }
    } catch (_: java.io.IOException) {
        SendResult.Retry
    }
}
