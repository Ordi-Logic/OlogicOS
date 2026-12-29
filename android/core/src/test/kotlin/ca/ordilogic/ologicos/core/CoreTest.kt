package ca.ordilogic.ologicos.core

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.json.JSONObject
import java.io.File
import javax.net.ssl.SSLException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

private val DEVICE = DeviceInfo("Google", "Pixel", "15", "0.1.0")
private fun queue(capacity: Int = 500) = SampleQueue(File.createTempFile("queue", ".json").apply { delete(); deleteOnExit() }, capacity)
private fun sample(n: Int) = JSONObject().put("at", "2026-12-28T12:00:00Z").put("n", n)
private fun reply(code: Int, body: String = "{}") = MockResponse().setResponseCode(code).setBody(body)

class CoreTest {
    @Test fun pairingPayloadRequiresHttps() {
        assertEquals(PairingPayload("https://os.example.com:8443", "abc"), PairingPayload.parse("""{"v":1,"url":"https://os.example.com:8443/x","code":"abc"}"""))
        assertNull(PairingPayload.parse("""{"v":1,"url":"http://os.example.com","code":"abc"}"""))
        assertNull(PairingPayload.parse("""{"v":1,"url":"https://a:b@os.example.com","code":"abc"}"""))
        assertNull(PairingPayload.parse("""{"v":2,"url":"https://os.example.com","code":"abc"}"""))
        assertNull(PairingPayload.parse("https://example.com"))
    }

    @Test fun queueSurvivesRestartAndDropsOldest() {
        val file = File.createTempFile("queue", ".json").apply { delete(); deleteOnExit() }
        SampleQueue(file, 3).apply { repeat(5) { add(sample(it)) } }
        assertEquals(listOf(2, 3, 4), SampleQueue(file, 3).peek(10).map { it.getInt("n") })
        file.writeText("abîmé")
        assertEquals(0, SampleQueue(file).size())
    }

    @Test fun flushSendsBatchesAndKeepsUnsent() {
        val server = MockWebServer()
        server.enqueue(reply(202, """{"telemetryMin":30}"""))
        server.enqueue(reply(500))
        server.start()
        val q = queue().apply { repeat(150) { add(sample(it)) } }
        assertEquals(SendResult.Retry, flush(q, Api(httpClient(), server.url("/").toString()), "tok", DEVICE))
        assertEquals(50, q.size())
        val first = server.takeRequest()
        assertEquals("/api/modules/mobile-devices/device/telemetry", first.path)
        assertEquals("Bearer tok", first.getHeader("Authorization"))
        assertEquals(100, JSONObject(first.body.readUtf8()).getJSONArray("samples").length())
        server.shutdown()
    }

    @Test fun updateOfferMustBeValidAndNewer() {
        val sha = "a".repeat(64)
        fun parse(version: String, size: Long = 10, hash: String = sha) = UpdateOffer.parse(JSONObject().put("version", version).put("size", size).put("sha256", hash))
        assertEquals(true, parse("0.10.0")?.newerThan("0.9.9"))
        assertEquals(false, parse("0.4.0")?.newerThan("0.4.0"))
        assertEquals(false, parse("0.3.9")?.newerThan("0.4.0"))
        assertNull(parse("1.0"))
        assertNull(parse("1.0.0", size = 0))
        assertNull(parse("1.0.0", size = 100_000_000))
        assertNull(parse("1.0.0", hash = "abc"))
    }

    @Test fun downloadKeepsOnlyTheAnnouncedContent() {
        val server = MockWebServer()
        repeat(3) { server.enqueue(reply(200, "apk")) }
        server.enqueue(reply(401))
        server.start()
        val api = Api(httpClient(), server.url("/").toString())
        val sha = java.security.MessageDigest.getInstance("SHA-256").digest("apk".toByteArray()).joinToString("") { "%02x".format(it) }
        val file = File.createTempFile("apk", ".bin").apply { deleteOnExit() }
        assertEquals(true, api.download("tok", UpdateOffer("1.0.0", 3, sha), file))
        assertEquals("apk", file.readText())
        assertEquals(false, api.download("tok", UpdateOffer("1.0.0", 2, sha), file))
        assertEquals(false, api.download("tok", UpdateOffer("1.0.0", 3, "b".repeat(64)), file))
        assertEquals(false, file.exists())
        assertEquals(false, api.download("tok", UpdateOffer("1.0.0", 3, sha), file))
        assertEquals("/api/modules/mobile-devices/device/apk", server.takeRequest().path)
        server.shutdown()
    }

    @Test fun statusCodesMapToOutcomes() {
        val server = MockWebServer()
        listOf(401, 403, 400, 429, 302).forEach { server.enqueue(reply(it)) }
        server.start()
        val api = Api(httpClient(), server.url("/").toString())
        val seen = List(5) { api.send("tok", listOf(sample(it)), DEVICE) }
        assertEquals(listOf(SendResult.Revoked, SendResult.Disabled, SendResult.Rejected, SendResult.Retry, SendResult.Retry), seen)
        server.shutdown()
    }

    @Test fun selfSignedNeedsTheConfirmedPin() {
        val certificate = HeldCertificate.Builder().commonName("maison").build() // aucun SAN pour l'adresse utilisée
        val server = MockWebServer()
        server.useHttps(HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory(), false)
        repeat(2) { server.enqueue(reply(201, """{"token":"t","name":"Pixel","telemetryMin":15}""")) }
        server.start()
        val url = server.url("/").toString()
        assertFailsWith<SSLException> { Api(httpClient(), url).pair("c", "Pixel", DEVICE) }
        val pin = probeFingerprint(url)
        assertEquals(fingerprint(certificate.certificate), pin)
        assertEquals(PairResult.Paired("t", "Pixel", 15), Api(httpClient(pin), url).pair("c", "Pixel", DEVICE))
        assertFailsWith<SSLException> { Api(httpClient("00:11"), url).pair("c", "Pixel", DEVICE) }
        server.shutdown()
    }

    @Test fun streamDeliversMessagesAndReportsRefusal() {
        val server = MockWebServer()
        server.enqueue(reply(200, "retry: 5000\n\n: ping\n\nevent: ring\ndata: {\"id\":\"abcdefgh\"}\n\n" +
            "event: message\ndata: {\"id\":\"../../x\",\"text\":\"non\"}\n\nevent: message\ndata: {\"id\":\"ijklmnop\",\"text\":\"Salut\"}\n\n"))
        server.enqueue(reply(401))
        server.enqueue(reply(403))
        server.enqueue(reply(200))
        server.start()
        val api = Api(httpClient(), server.url("/").toString())
        val got = mutableListOf<ServerMessage>()
        var opened = 0
        fun read() = api.readStream(api.openStream("tok"), { opened++ }) { got += it }
        assertEquals(StreamEnd.CLOSED, read())
        assertEquals(listOf("ring" to "abcdefgh", "message" to "ijklmnop"), got.map { it.kind to it.id })
        assertEquals("Salut", got[1].data.getString("text"))
        server.takeRequest().let {
            assertEquals("Bearer tok", it.getHeader("Authorization"))
            assertEquals("OlogicOSAndroid", it.getHeader("User-Agent"))
        }
        assertEquals(StreamEnd.REVOKED, read())
        assertEquals(StreamEnd.DISABLED, read())
        assertEquals(1, opened)
        assertEquals(true, api.ack("tok", "abcdefgh"))
        repeat(2) { server.takeRequest() }
        assertEquals("/api/modules/mobile-devices/device/messages/abcdefgh/ack", server.takeRequest().path)
        server.shutdown()
    }

    @Test fun backoffGrowsAndSeenIdsStayBounded() {
        val backoff = Backoff(1, 4)
        assertEquals(listOf(1L, 2L, 4L, 4L), List(4) { backoff.next() })
        backoff.reset()
        assertEquals(1L, backoff.next())
        val seen = SeenIds("a,b", 3)
        assertEquals(listOf(false, true, true), listOf("a", "c", "d").map { seen.add(it) })
        assertEquals("b,c,d", seen.serialize())
    }

    @Test fun policyComesFromTheServerAndLimitsHours() {
        val server = MockWebServer()
        server.enqueue(reply(202, """{"telemetryMin":15,"policy":{"location":true,"network":false,"usage":true,"from":"22:00","to":"06:00"}}"""))
        server.enqueue(reply(202, """{"telemetryMin":15}"""))
        server.start()
        val api = Api(httpClient(), server.url("/").toString())
        val device = DEVICE.copy(collect = Sharing(location = true, network = false, usage = false))
        val policy = (api.send("tok", listOf(sample(1)), device) as SendResult.Accepted).policy!!
        assertEquals(true, JSONObject(server.takeRequest().body.readUtf8()).getJSONObject("device").getJSONObject("collect").getBoolean("location"))
        assertEquals(listOf(true, true, false, false), listOf(23 * 60, 0, 6 * 60, 12 * 60).map { policy.tracksAt(it) })
        assertEquals(true, Policy(true, true, true).tracksAt(720))
        assertEquals(policy, Policy.parse(policy.toJson()))
        assertNull((api.send("tok", listOf(sample(2)), DEVICE) as SendResult.Accepted).policy)
        server.takeRequest().let { assertEquals(false, JSONObject(it.body.readUtf8()).getJSONObject("device").has("collect")) }
        server.shutdown()
    }

    @Test fun withdrawnDataLeavesTheQueue() {
        val file = File.createTempFile("queue", ".json").apply { delete(); deleteOnExit() }
        SampleQueue(file).apply { add(sample(1).put("location", JSONObject().put("lat", 1))); strip("location") }
        assertEquals(false, SampleQueue(file).peek(1)[0].has("location"))
    }

    @Test fun approvalRequestAcceptsOnlyValidIdentifiers() {
        fun data(module: String = "ologicos-copilot", ref: String = "a-1", actions: String = """["approve","reject"]""") = JSONObject(
            """{"moduleId":"$module","ref":"$ref","token":"${"t".repeat(43)}","expiresAt":"2026-12-28T12:00:00.000Z",
               "title":{"fr":"Titre","en":"Title"},"body":{"fr":"Corps","en":"Body"},"actions":$actions}""",
        )
        val request = ApprovalRequest.parse(data(), "fr")!!
        assertEquals("Corps", request.body)
        assertEquals(true, request.canApprove)
        assertEquals("https://os.example.com/?open=ologicos-copilot&ref=a-1", request.target.page("https://os.example.com/"))
        assertEquals(false, ApprovalRequest.parse(data(actions = """["reject"]"""), "en")!!.canApprove)
        assertNull(ApprovalRequest.parse(data(module = "../x"), "fr"))
        assertNull(ApprovalRequest.parse(data(ref = "a/../b"), "fr"))
    }

    @Test fun decisionSendsTheOneTimeTokenOnly() {
        MockWebServer().use { server ->
            server.enqueue(reply(200))
            server.enqueue(reply(404))
            server.start()
            val api = Api(httpClient(), server.url("/").toString())
            val target = ActionTarget.of("ologicos-copilot", "a-1")!!
            assertEquals(DecisionResult.DONE, api.decide(target, "secret", true))
            assertEquals(DecisionResult.GONE, api.decide(target, "secret", false))
            val sent = server.takeRequest()
            assertEquals("/api/modules/ologicos-copilot/actions/a-1", sent.path)
            assertNull(sent.getHeader("Authorization"))
            assertEquals("approve", JSONObject(sent.body.readUtf8()).getString("action"))
        }
    }
}
