package ca.ordilogic.ologicos

import android.app.AlertDialog
import android.net.Uri
import android.os.Bundle
import ca.ordilogic.ologicos.core.RemoteShare

/**
 * « Partager → OlogicOS » depuis une autre application. Activité exportée : tout ce qui arrive est non fiable,
 * et rien ne part sans que l'utilisateur ait choisi le dossier puis confirmé.
 */
class ShareActivity : BrowserActivity() {
    private var uris: List<Uri> = emptyList()
    override val writableOnly = true

    override fun onCreate(savedInstanceState: Bundle?) {
        uris = SharedUris.from(this, intent)
        super.onCreate(savedInstanceState)
        if (uris.isEmpty()) {
            toast(getString(R.string.files_nothing_shared))
            finish()
        }
    }

    override fun onFolder(share: RemoteShare?) {
        button(R.id.primary, share != null) { share?.let { confirm(it) } }
        button(R.id.secondary, true) { finish() }
        findViewById<android.widget.Button>(R.id.primary).setText(R.string.files_send_here)
        findViewById<android.widget.Button>(R.id.secondary).setText(android.R.string.cancel)
    }

    private fun confirm(share: RemoteShare) {
        val target = if (path.isEmpty()) share.name else "${share.name} / $path"
        val names = uris.take(5).joinToString("\n") { SharedUris.info(this, it).first }
        AlertDialog.Builder(this)
            .setMessage(getString(R.string.files_confirm_send, uris.size, target, names))
            .setPositiveButton(R.string.commands_send) { _, _ ->
                TransferService.upload(this, share.id, path, uris)
                finish()
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }
}
