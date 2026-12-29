package ca.ordilogic.ologicos

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.net.http.SslError
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import ca.ordilogic.ologicos.core.ActionTarget
import ca.ordilogic.ologicos.core.fingerprint
import ca.ordilogic.ologicos.core.originOf

const val FILE_CHOOSER = 10

/**
 * Interface web du serveur (vue Pocket). Elle reste sur l'origine appairée : tout autre lien part dans le navigateur.
 * La session de l'utilisateur (cookies) est indépendante du jeton d'appareil.
 */
class Portal(private val activity: Activity, val view: WebView, private val origin: String, private val pin: String?) {
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    init {
        configure()
        view.loadUrl(origin)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configure() {
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            userAgentString = "$userAgentString OlogicOSAndroid/${BuildConfig.VERSION_NAME}"
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val target = request.url
                if (originOf(target.toString()) == origin) return false
                if (target.scheme in listOf("http", "https", "mailto")) {
                    try {
                        activity.startActivity(Intent(Intent.ACTION_VIEW, target))
                    } catch (_: ActivityNotFoundException) {
                        // aucune application pour ce lien
                    }
                }
                return true
            }

            // Seul le certificat confirmé à l'appairage passe, et seulement pour le serveur.
            @SuppressLint("WebViewClientOnReceivedSslError")
            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                val certificate = error.certificate.x509Certificate
                if (pin != null && certificate != null && originOf(error.url) == origin && fingerprint(certificate) == pin) handler.proceed()
                else handler.cancel()
            }
        }
        view.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    activity.startActivityForResult(params.createIntent(), FILE_CHOOSER)
                    true
                } catch (_: ActivityNotFoundException) {
                    fileCallback = null
                    false
                }
            }
        }
    }

    /** Adresse construite ici à partir d'identifiants validés : le serveur ne fournit jamais d'URL. */
    fun open(target: ActionTarget) = view.loadUrl(target.page(origin))

    fun onFileChosen(resultCode: Int, data: Intent?) {
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
        fileCallback = null
    }

    fun back(): Boolean = view.canGoBack().also { if (it) view.goBack() }
}
