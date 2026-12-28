package ca.ordilogic.ologicos

import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.widget.EditText
import ca.ordilogic.ologicos.core.RemoteEntry
import ca.ordilogic.ologicos.core.RemoteShare
import ca.ordilogic.ologicos.core.safeName

private const val PICK_FILES = 21

/** Menu « Fichiers » : parcourir, télécharger, envoyer, créer un dossier. */
class FilesActivity : BrowserActivity() {
    override fun onFolder(share: RemoteShare?) {
        val writable = share?.writable == true
        button(R.id.primary, writable) { pick() }
        button(R.id.secondary, writable) { newFolder() }
    }

    override fun onFile(share: RemoteShare, entry: RemoteEntry) {
        val file = if (path.isEmpty()) entry.name else "$path/${entry.name}"
        AlertDialog.Builder(this)
            .setMessage(getString(R.string.files_confirm_download, entry.name))
            .setPositiveButton(R.string.files_download) { _, _ -> TransferService.download(this, share.id, file, safeName(entry.name)) }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun pick() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        try {
            startActivityForResult(intent, PICK_FILES)
        } catch (_: ActivityNotFoundException) {
            toast(getString(R.string.files_refused))
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != PICK_FILES) return super.onActivityResult(requestCode, resultCode, data)
        val current = share ?: return
        if (resultCode != RESULT_OK || data == null) return
        val uris = SharedUris.from(this, data)
        if (uris.isNotEmpty()) TransferService.upload(this, current.id, path, uris)
    }

    private fun newFolder() {
        val current = share ?: return
        val folder = path
        val input = EditText(this)
        AlertDialog.Builder(this)
            .setTitle(R.string.files_new_folder)
            .setView(input)
            .setPositiveButton(android.R.string.ok) { _, _ ->
                val name = input.text.toString().trim()
                if (name.isNotEmpty()) background { it.createFolder(current.id, folder, safeName(name)) }
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }
}
