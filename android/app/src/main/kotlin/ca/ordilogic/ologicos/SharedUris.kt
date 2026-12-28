package ca.ordilogic.ologicos

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import ca.ordilogic.ologicos.core.safeName

private const val MAX_FILES = 100

/** Fichiers désignés par une autre application ou par le sélecteur système. */
object SharedUris {
    /** `content://` seulement, et jamais un fournisseur de notre application : un chemin `file://` viserait nos fichiers privés. */
    fun from(context: Context, intent: Intent): List<Uri> {
        val found = mutableListOf<Uri?>()
        intent.clipData?.let { clip -> for (i in 0 until clip.itemCount) found.add(clip.getItemAt(i).uri) }
        if (found.isEmpty()) {
            found.add(intent.data)
            if (intent.action == Intent.ACTION_SEND_MULTIPLE) found.addAll(extras(intent)) else found.add(extra(intent))
        }
        return found.filterNotNull().distinct()
            .filter { it.scheme == ContentResolver.SCHEME_CONTENT && it.authority?.substringAfterLast('@')?.startsWith(context.packageName) == false }
            .take(MAX_FILES)
    }

    @Suppress("DEPRECATION")
    private fun extra(intent: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableExtra(Intent.EXTRA_STREAM)

    @Suppress("DEPRECATION")
    private fun extras(intent: Intent): List<Uri> = (
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
        ).orEmpty()

    /** Nom nettoyé et taille (-1 si inconnue). */
    fun info(context: Context, uri: Uri): Pair<String, Long> {
        var name: String? = null
        var size = -1L
        runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
                if (it.moveToFirst()) {
                    name = it.getString(0)
                    if (!it.isNull(1)) size = it.getLong(1)
                }
            }
        }
        return safeName(name ?: uri.lastPathSegment) to size
    }
}
