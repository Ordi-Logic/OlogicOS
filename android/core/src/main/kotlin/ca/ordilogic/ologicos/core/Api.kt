package ca.ordilogic.ologicos.core

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/** Protocole : docs/modules/mobile-devices.md. */
private const val BASE = "/api/modules/mobile-devices"
private val JSON = "application/json; charset=utf-8".toMediaType()

data class DeviceInfo(val manufacturer: String, val model: String, val androidVersion: String, val appVersion: String) {
    fun toJson(): JSONObject = JSONObject()
        .put("manufacturer", manufacturer.take(60)).put("model", model.take(80))
        .put("androidVersion", androidVersion.take(20)).put("appVersion", appVersion.take(20))
}

sealed interface PairResult {
    data class Paired(val token: String, val name: String, val telemetryMin: Int) : PairResult
    /** Code expiré ou déjà utilisé. */
    data object InvalidCode : PairResult
    /** Plafond de téléphones de la licence atteint. */
    data object LimitReached : PairResult
    data class Failed(val status: Int) : PairResult
}

sealed interface SendResult {
    data class Accepted(val telemetryMin: Int) : SendResult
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
                PairResult.Paired(json.getString("token"), json.optString("name", name), json.optInt("telemetryMin", 15))
            status == 401 -> PairResult.InvalidCode
            status == 402 -> PairResult.LimitReached
            else -> PairResult.Failed(status)
        }
    }

    fun send(token: String, samples: List<JSONObject>, device: DeviceInfo): SendResult = try {
        val (status, json) = post("/device/telemetry", JSONObject().put("samples", JSONArray(samples)).put("device", device.toJson()), token)
        when (status) {
            202 -> SendResult.Accepted(json.optInt("telemetryMin", 15))
            401 -> SendResult.Revoked
            403 -> SendResult.Disabled
            400, 413 -> SendResult.Rejected
            else -> SendResult.Retry
        }
    } catch (_: java.io.IOException) {
        SendResult.Retry
    }
}
