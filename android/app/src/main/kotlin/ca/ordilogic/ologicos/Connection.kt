package ca.ordilogic.ologicos

import android.content.Context
import android.os.PowerManager
import ca.ordilogic.ologicos.core.Api
import ca.ordilogic.ologicos.core.Backoff
import ca.ordilogic.ologicos.core.SeenIds
import ca.ordilogic.ologicos.core.ServerMessage
import ca.ordilogic.ologicos.core.StreamEnd
import ca.ordilogic.ologicos.core.httpClient
import okhttp3.Call

/**
 * Flux des messages du serveur, sur son propre fil : reconnexion avec délai croissant.
 * `onRefused` : le serveur ne reconnaît plus le jeton (le service le confirme par un envoi).
 */
class Connection(private val context: Context, private val onRefused: () -> Unit) {
    private val lock = Object()
    private val backoff = Backoff()
    private var thread: Thread? = null
    private var call: Call? = null
    private var usedToken: String? = null
    private var poked = false
    @Volatile private var running = true

    /** Démarre le fil, ou le réveille ; un nouvel appairage coupe le flux ouvert avec l'ancien jeton. */
    fun ensure() {
        synchronized(lock) {
            if (!running) return
            if (usedToken != null && usedToken != Store(context).token) call?.cancel()
            if (thread?.isAlive != true) thread = Thread(::loop, "ologicos-stream").also { it.start() } else wake()
        }
    }

    /** Changement de réseau : l'ancienne connexion est peut-être morte. */
    fun restart() {
        synchronized(lock) {
            backoff.reset()
            call?.cancel()
            wake()
        }
    }

    fun stop() {
        running = false
        synchronized(lock) {
            call?.cancel()
            wake()
        }
    }

    private fun wake() {
        poked = true
        lock.notifyAll()
    }

    private fun loop() {
        val store = Store(context)
        val seen = SeenIds(store.seenIds)
        while (running) {
            val url = store.url ?: break
            val token = store.token ?: break
            val api = Api(httpClient(store.pin), url)
            val next = api.openStream(token)
            synchronized(lock) {
                call = next
                usedToken = token
                poked = false
            }
            val end = try {
                api.readStream(next, {
                    connected = true
                    synchronized(lock) { backoff.reset() }
                }) { message -> if (store.token == token) receive(api, token, seen, message) }
            } catch (_: Exception) {
                StreamEnd.CLOSED // une réponse inattendue ne doit pas arrêter le fil
            } finally {
                connected = false
            }
            if (!running) break
            if (end == StreamEnd.REVOKED) runCatching { onRefused() } // le service peut être en train de s'arrêter
            synchronized(lock) {
                val delay = if (end == StreamEnd.CLOSED) backoff.next() else REFUSED_DELAY
                if (!poked) lock.wait(delay)
            }
        }
    }

    private fun receive(api: Api, token: String, seen: SeenIds, message: ServerMessage) {
        val wake = context.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ologicos:message")
        wake.acquire(60_000)
        try {
            if (seen.add(message.id)) {
                Store(context).seenIds = seen.serialize()
                Inbox.show(context, message)
            }
            api.ack(token, message.id)
        } finally {
            if (wake.isHeld) wake.release()
        }
    }

    companion object {
        private const val REFUSED_DELAY = 300_000L

        @Volatile var connected = false
            private set
    }
}
