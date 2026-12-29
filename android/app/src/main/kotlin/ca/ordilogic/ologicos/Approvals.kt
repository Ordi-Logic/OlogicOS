package ca.ordilogic.ologicos

import android.app.Activity
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import ca.ordilogic.ologicos.core.ActionTarget
import ca.ordilogic.ologicos.core.Api
import ca.ordilogic.ologicos.core.ApprovalRequest
import ca.ordilogic.ologicos.core.DecisionResult
import ca.ordilogic.ologicos.core.httpClient
import java.time.Duration
import java.time.Instant
import java.util.Locale
import kotlin.concurrent.thread

const val APPROVALS_CHANNEL = "approvals"
const val EXTRA_MODULE = "moduleId"
const val EXTRA_REF = "ref"
private const val EXTRA_TOKEN = "token"
private const val EXTRA_TITLE = "title"
private const val EXTRA_APPROVE = "approve"
private const val APPROVAL_NOTIFICATION = 5

/** Demandes d'approbation du Co-Pilote : notification avec boutons, décision envoyée au serveur appairé. */
object Approvals {
    fun show(context: Context, request: ApprovalRequest) {
        val left = Duration.between(Instant.now(), request.expiresAt).toMillis()
        if (left <= 0) return
        fun builder(text: String?) = Notification.Builder(context, APPROVALS_CHANNEL)
            .setSmallIcon(R.drawable.ic_status)
            .setContentTitle(request.title)
            .setContentText(text)
        val notice = builder(request.body)
            .setStyle(Notification.BigTextStyle().bigText(request.body))
            // Écran verrouillé : le titre seul, ni action ni cible.
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(builder(null).build())
            .setContentIntent(open(context, request.target))
            .setTimeoutAfter(left)
        if (request.canApprove) notice.addAction(approveAction(context, request))
        notice.addAction(Notification.Action.Builder(null, context.getString(R.string.approval_reject), decision(context, request, false)).build())
        manager(context).notify(request.target.ref, APPROVAL_NOTIFICATION, notice.build())
    }

    /** « Approuver » passe par le déverrouillage : exigé par Android 12 et plus, sinon par une activité qui le demande. */
    private fun approveAction(context: Context, request: ApprovalRequest): Notification.Action {
        val label = context.getString(R.string.approval_approve)
        if (Build.VERSION.SDK_INT >= 31) {
            return Notification.Action.Builder(null, label, decision(context, request, true)).setAuthenticationRequired(true).build()
        }
        val intent = fill(Intent(context, ApprovalActivity::class.java), request.target, request.token, request.title, true)
        return Notification.Action.Builder(null, label, PendingIntent.getActivity(context, 0, intent, FLAGS)).build()
    }

    private fun decision(context: Context, request: ApprovalRequest, approve: Boolean): PendingIntent = PendingIntent.getBroadcast(
        context, 0, fill(Intent(context, ApprovalReceiver::class.java), request.target, request.token, request.title, approve), FLAGS,
    )

    private fun fill(intent: Intent, target: ActionTarget, token: String, title: String, approve: Boolean): Intent = intent
        // `data` distingue les PendingIntent d'une demande à l'autre.
        .setData(Uri.parse("ologicos-approval://${target.ref}/$approve"))
        .putExtra(EXTRA_MODULE, target.moduleId).putExtra(EXTRA_REF, target.ref)
        .putExtra(EXTRA_TOKEN, token).putExtra(EXTRA_TITLE, title).putExtra(EXTRA_APPROVE, approve)

    private fun open(context: Context, target: ActionTarget): PendingIntent {
        val intent = Intent(context, MainActivity::class.java)
            .setData(Uri.parse("ologicos-approval://${target.ref}/open"))
            .putExtra(EXTRA_MODULE, target.moduleId).putExtra(EXTRA_REF, target.ref)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return PendingIntent.getActivity(context, 0, intent, FLAGS)
    }

    /** Envoie la décision portée par [intent] et remplace la notification par le résultat. Bloquant. */
    fun send(context: Context, intent: Intent) {
        val target = ActionTarget.of(intent.getStringExtra(EXTRA_MODULE), intent.getStringExtra(EXTRA_REF)) ?: return
        val token = intent.getStringExtra(EXTRA_TOKEN) ?: return
        val approve = intent.getBooleanExtra(EXTRA_APPROVE, false)
        val store = Store(context)
        val url = store.url ?: return
        val result = runCatching { Api(httpClient(store.pin), url).decide(target, token, approve) }.getOrDefault(DecisionResult.FAILED)
        val text = when (result) {
            DecisionResult.DONE -> if (approve) R.string.approval_approved else R.string.approval_rejected
            DecisionResult.GONE -> R.string.approval_gone
            DecisionResult.FAILED -> R.string.approval_failed
        }
        // Échec : toucher le compte rendu ouvre toujours la demande.
        val notice = Notification.Builder(context, APPROVALS_CHANNEL)
            .setSmallIcon(R.drawable.ic_status)
            .setContentTitle(intent.getStringExtra(EXTRA_TITLE))
            .setContentText(context.getString(text))
            .setContentIntent(open(context, target))
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .build()
        manager(context).notify(target.ref, APPROVAL_NOTIFICATION, notice)
    }

    fun language(): String = Locale.getDefault().language

    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

    private const val FLAGS = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
}

/** Boutons de la notification. Non exporté. */
class ApprovalReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        thread {
            try {
                Approvals.send(context.applicationContext, intent)
            } finally {
                pending.finish()
            }
        }
    }
}

/** « Approuver » avant Android 12 : déverrouillage demandé à chaque fois, puis envoi. Non exportée. */
class ApprovalActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return // le résultat du déverrouillage suit
        // Téléphone sans verrouillage : rien à demander.
        if (getSystemService(android.app.KeyguardManager::class.java).isDeviceSecure) {
            DeviceLock.ask(this, R.string.approval_title, R.string.approval_unlock)
        } else {
            approve()
        }
    }

    @Deprecated("API Activity sans AndroidX")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == UNLOCK_REQUEST && resultCode == RESULT_OK) approve() else finish()
    }

    private fun approve() {
        val context = applicationContext
        val request = intent
        thread { Approvals.send(context, request) }
        finish()
    }
}
