package ca.ordilogic.ologicos

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator

private const val DURATION = 30_000L

/** Sonnerie de recherche : canal « alarme » au volume maximal (audible en silencieux), arrêtée après 30 s. */
object Ringer {
    private val handler = Handler(Looper.getMainLooper())
    private var release: (() -> Unit)? = null

    fun start(context: Context, onEnd: () -> Unit) {
        val app = context.applicationContext
        handler.post {
            stopNow()
            val audio = app.getSystemService(AudioManager::class.java)
            val before = audio.getStreamVolume(AudioManager.STREAM_ALARM)
            // Refusé si « Ne pas déranger » l'interdit : on sonne alors au volume courant.
            runCatching { audio.setStreamVolume(AudioManager.STREAM_ALARM, audio.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0) }
            val player = runCatching {
                val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                    ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                MediaPlayer().apply {
                    setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
                    setDataSource(app, uri)
                    isLooping = true
                    prepare()
                    start()
                }
            }.getOrNull()
            @Suppress("DEPRECATION")
            val vibrator = app.getSystemService(Vibrator::class.java)
            vibrator?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 800, 400), 0))
            release = {
                runCatching { player?.release() }
                vibrator?.cancel()
                runCatching { audio.setStreamVolume(AudioManager.STREAM_ALARM, before, 0) }
                onEnd()
            }
            handler.postDelayed(::stopNow, DURATION)
        }
    }

    fun stop() {
        handler.post(::stopNow)
    }

    private fun stopNow() {
        handler.removeCallbacksAndMessages(null)
        release?.also { release = null }?.invoke()
    }
}
