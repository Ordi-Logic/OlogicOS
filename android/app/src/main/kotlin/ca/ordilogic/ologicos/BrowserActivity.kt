package ca.ordilogic.ologicos

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.text.format.Formatter
import android.view.View
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.ListView
import android.widget.TextView
import ca.ordilogic.ologicos.core.FileError
import ca.ordilogic.ologicos.core.FilesApi
import ca.ordilogic.ologicos.core.RemoteEntry
import ca.ordilogic.ologicos.core.RemoteShare
import ca.ordilogic.ologicos.core.httpClient
import java.util.concurrent.Executors

/** Parcours des stockages associés : d'abord les partages, puis leurs dossiers. */
abstract class BrowserActivity : Activity() {
    private val executor = Executors.newSingleThreadExecutor()
    private var rows: List<Pair<String, String>> = emptyList()
    private var shares: List<RemoteShare> = emptyList()
    private var entries: List<RemoteEntry> = emptyList()
    private var loading = 0
    private var loaded = false
    private lateinit var adapter: ArrayAdapter<Pair<String, String>>

    protected var share: RemoteShare? = null
        private set
    protected var path = ""
        private set

    /** Destination d'envoi : seuls les partages en écriture sont proposés. */
    protected open val writableOnly = false
    protected open fun onFile(share: RemoteShare, entry: RemoteEntry) {}
    /** Ajuste les boutons selon le dossier affiché. */
    protected abstract fun onFolder(share: RemoteShare?)

    protected fun api(): FilesApi? {
        val store = Store(this)
        val url = store.url ?: return null
        val token = store.token ?: return null
        return FilesApi(httpClient(store.pin), url, token)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_files)
        adapter = object : ArrayAdapter<Pair<String, String>>(this, android.R.layout.simple_list_item_2, android.R.id.text1, mutableListOf()) {
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View =
                super.getView(position, convertView, parent).also {
                    it.findViewById<TextView>(android.R.id.text1).text = rows[position].first
                    it.findViewById<TextView>(android.R.id.text2).text = rows[position].second
                }
        }
        val list = findViewById<ListView>(R.id.list)
        list.adapter = adapter
        list.setOnItemClickListener { _, _, position, _ -> open(position) }
        onFolder(null)
    }

    override fun onResume() {
        super.onResume()
        if (isFinishing) return
        if (api() == null) {
            toast(getString(R.string.files_not_paired))
            finish()
        } else if (DeviceLock.locked(this)) {
            show(emptyList(), "")
            loaded = false
            DeviceLock.ask(this)
        } else if (!loaded) {
            load()
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != UNLOCK_REQUEST) return
        if (resultCode == RESULT_OK) DeviceLock.unlocked() else finish()
    }

    private fun open(position: Int) {
        val current = share
        if (current == null) {
            share = shares.getOrNull(position) ?: return
            path = ""
            load()
            return
        }
        val entry = entries.getOrNull(position) ?: return
        if (entry.directory) {
            path = if (path.isEmpty()) entry.name else "$path/${entry.name}"
            load()
        } else {
            onFile(current, entry)
        }
    }

    protected fun load() {
        val api = api() ?: return
        val current = share
        val folder = path
        val ticket = ++loading
        loaded = true
        show(emptyList(), getString(R.string.files_loading))
        onFolder(null)
        executor.execute {
            val outcome = runCatching {
                if (current == null) api.shares().filter { !writableOnly || it.writable } to emptyList<RemoteEntry>()
                else emptyList<RemoteShare>() to api.list(current.id, folder)
            }
            runOnUiThread {
                if (isDestroyed || ticket != loading) return@runOnUiThread
                val result = outcome.getOrNull()
                if (result == null) {
                    show(emptyList(), errorText(outcome.exceptionOrNull()))
                    return@runOnUiThread
                }
                if (current == null) {
                    shares = result.first
                    val lines = shares.map { it.name to getString(if (it.writable) R.string.files_read_write else R.string.files_read_only) }
                    show(lines, if (lines.isEmpty()) getString(R.string.files_no_share) else "")
                } else {
                    entries = result.second
                    val lines = entries.map {
                        if (it.directory) "${it.name}/" to getString(R.string.files_folder)
                        else it.name to (it.size?.let { size -> Formatter.formatShortFileSize(this, size) } ?: "")
                    }
                    show(lines, if (lines.isEmpty()) getString(R.string.files_empty) else "")
                }
                onFolder(current)
            }
        }
    }

    protected fun background(work: (FilesApi) -> Unit) {
        val api = api() ?: return
        executor.execute {
            val outcome = runCatching { work(api) }
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                outcome.exceptionOrNull()?.let { toast(errorText(it)) }
                load()
            }
        }
    }

    private fun errorText(error: Throwable?): String = getString(
        when {
            error !is FileError -> R.string.unreachable
            error.status == 401 -> R.string.revoked_title
            error.code == "EXISTS" -> R.string.files_exists
            error.status == 404 -> R.string.files_gone
            else -> R.string.files_refused
        },
    )

    private fun show(lines: List<Pair<String, String>>, message: String) {
        rows = lines
        adapter.clear()
        adapter.addAll(lines)
        findViewById<TextView>(R.id.message).apply {
            text = message
            visibility = if (message.isEmpty()) View.GONE else View.VISIBLE
        }
        findViewById<TextView>(R.id.location).text = share?.let { if (path.isEmpty()) it.name else "${it.name} / $path" } ?: getString(R.string.files_title)
    }

    protected fun button(id: Int, visible: Boolean, action: () -> Unit) {
        findViewById<Button>(id).apply {
            visibility = if (visible) View.VISIBLE else View.GONE
            setOnClickListener { action() }
        }
    }

    protected fun toast(text: String) = android.widget.Toast.makeText(this, text, android.widget.Toast.LENGTH_LONG).show()

    @Deprecated("API Activity sans AndroidX")
    override fun onBackPressed() {
        if (share == null) {
            @Suppress("DEPRECATION")
            super.onBackPressed()
            return
        }
        if (path.isEmpty()) share = null
        path = path.substringBeforeLast('/', "")
        load()
    }

    override fun onDestroy() {
        executor.shutdown()
        super.onDestroy()
    }
}
