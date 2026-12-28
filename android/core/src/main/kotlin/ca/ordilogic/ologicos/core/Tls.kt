package ca.ordilogic.ologicos.core

import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import java.net.InetSocketAddress
import java.net.Socket
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/** Empreinte SHA-256 d'un certificat, au format `AB:CD:…` (celui qu'affichent les navigateurs). */
fun fingerprint(cert: X509Certificate): String =
    MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString(":") { "%02X".format(it) }

private fun systemTrust(): X509TrustManager {
    val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
    factory.init(null as KeyStore?)
    return factory.trustManagers.filterIsInstance<X509TrustManager>().first()
}

/** Accepte le certificat épinglé (auto-signé confirmé par l'utilisateur), sinon applique la validation du système. */
private class PinnedTrust(private val pin: String, private val system: X509TrustManager) : X509TrustManager {
    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = system.checkClientTrusted(chain, authType)
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        if (chain.isNotEmpty() && fingerprint(chain[0]) == pin) return
        system.checkServerTrusted(chain, authType)
    }
    override fun getAcceptedIssuers(): Array<X509Certificate> = system.acceptedIssuers
}

/** Des proxys et pare-feu applicatifs refusent (403) l'identité par défaut « okhttp/x » : l'application se nomme. */
private const val USER_AGENT = "OlogicOSAndroid"

fun httpClient(pin: String? = null): OkHttpClient {
    val base = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).callTimeout(45, TimeUnit.SECONDS)
        .followRedirects(false).followSslRedirects(false) // le jeton ne part jamais vers une autre adresse
        .addInterceptor { it.proceed(it.request().newBuilder().header("User-Agent", USER_AGENT).build()) }
    if (pin == null) return base.build()
    val trust = PinnedTrust(pin, systemTrust())
    val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
    val defaultVerifier = OkHttpClient().hostnameVerifier
    return base.sslSocketFactory(context.socketFactory, trust)
        .hostnameVerifier { host, session ->
            defaultVerifier.verify(host, session) || (session.peerCertificates.firstOrNull() as? X509Certificate)?.let { fingerprint(it) == pin } == true
        }
        .build()
}

/** Lit l'empreinte présentée par le serveur, pour la faire confirmer. Aucune donnée n'est envoyée. */
fun probeFingerprint(address: String): String {
    val url = address.toHttpUrl()
    var seen: X509Certificate? = null
    val capture = object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw java.security.cert.CertificateException()
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) { seen = chain.firstOrNull() }
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }
    val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(capture), null) }
    Socket().use { raw ->
        raw.connect(InetSocketAddress(url.host, url.port), 15_000)
        raw.soTimeout = 15_000
        (context.socketFactory.createSocket(raw, url.host, url.port, true) as SSLSocket).use { it.startHandshake() }
    }
    return fingerprint(seen ?: throw java.io.IOException("no certificate"))
}
