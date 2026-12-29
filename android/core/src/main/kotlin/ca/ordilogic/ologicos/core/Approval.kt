package ca.ordilogic.ologicos.core

import org.json.JSONObject
import java.time.Instant

private val MODULE = Regex("[a-z0-9-]{1,64}")
private val REF = Regex("[A-Za-z0-9_-]{1,64}")
private val TOKEN = Regex("[A-Za-z0-9_-]{32,128}")

/** Élément d'un module à ouvrir ou à décider : seuls ces deux identifiants, validés, forment les adresses. */
data class ActionTarget(val moduleId: String, val ref: String) {
    /** Page de la console qui montre la demande, sur le serveur appairé. */
    fun page(origin: String): String = "${origin.trimEnd('/')}/?open=$moduleId&ref=$ref"

    companion object {
        fun of(moduleId: String?, ref: String?): ActionTarget? =
            if (moduleId != null && ref != null && MODULE.matches(moduleId) && REF.matches(ref)) ActionTarget(moduleId, ref) else null
    }
}

/** Message `approval` du serveur. [token] ne vaut que pour cette demande et une seule décision. */
data class ApprovalRequest(
    val target: ActionTarget,
    val token: String,
    val expiresAt: Instant,
    val title: String,
    val body: String,
    val canApprove: Boolean,
) {
    companion object {
        fun parse(data: JSONObject, language: String): ApprovalRequest? {
            val target = ActionTarget.of(data.optString("moduleId"), data.optString("ref")) ?: return null
            val token = data.optString("token").takeIf { TOKEN.matches(it) } ?: return null
            val expiresAt = runCatching { Instant.parse(data.optString("expiresAt")) }.getOrNull() ?: return null
            fun text(key: String) = data.optJSONObject(key)?.optString(if (language == "fr") "fr" else "en").orEmpty().take(200)
            val actions = data.optJSONArray("actions")
            val canApprove = actions != null && (0 until actions.length()).any { actions.optString(it) == "approve" }
            return ApprovalRequest(target, token, expiresAt, text("title"), text("body"), canApprove)
        }
    }
}

enum class DecisionResult { DONE, GONE, FAILED }
