package ca.ordilogic.ologicos.core

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import java.io.ByteArrayOutputStream
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class FilesTest {
    private val server = MockWebServer()
    private fun api() = FilesApi(OkHttpClient(), server.url("/").toString(), "jeton")

    @AfterTest fun stop() = server.shutdown()

    @Test fun `liste triee, envoi et telechargement avec le jeton`() {
        server.enqueue(MockResponse().setBody("""{"entries":[{"name":"b.txt","type":"file","size":2},{"name":"z","type":"dir","size":null}]}"""))
        server.enqueue(MockResponse().setResponseCode(201).setBody("""{"name":"a (2).txt"}"""))
        server.enqueue(MockResponse().setBody("salut"))
        assertEquals(listOf("z", "b.txt"), api().list("s1", "d é").map { it.name })
        assertEquals("a (2).txt", api().upload("s1", "d", "a.txt", 2, { "ok".byteInputStream() }))
        val out = ByteArrayOutputStream()
        api().download("s1", "d/a.txt", out)
        assertEquals("salut", out.toString())
        val list = server.takeRequest()
        assertEquals("Bearer jeton", list.getHeader("Authorization"))
        assertEquals("d é", list.requestUrl!!.queryParameter("path"))
        val upload = server.takeRequest()
        assertEquals("ok", upload.body.readUtf8())
        assertEquals("a.txt", upload.requestUrl!!.queryParameter("name"))
    }

    @Test fun `un refus porte le code du serveur`() {
        server.enqueue(MockResponse().setResponseCode(403).setBody("""{"error":"READ_ONLY"}"""))
        assertEquals("READ_ONLY", assertFailsWith<FileError> { api().createFolder("s1", "", "x") }.code)
    }

    @Test fun `nom venu d'une autre application nettoye`() {
        assertEquals("file", safeName(".."))
        assertEquals("file", safeName(null))
        assertEquals(".._.._etc_passwd", safeName("../../etc/passwd"))
        val long = safeName("é".repeat(300) + ".jpg")
        assertTrue(long.toByteArray().size <= 247 && long.endsWith(".jpg"))
    }
}
