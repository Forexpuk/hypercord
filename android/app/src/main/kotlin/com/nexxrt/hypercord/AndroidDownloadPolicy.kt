package com.nexxrt.hypercord

import java.security.MessageDigest
import java.security.SecureRandom

internal object AndroidDownloadPolicy {
    const val MAX_BYTES = 16 * 1024 * 1024
    private const val MAX_BASE64_CHARS = ((MAX_BYTES + 2) / 3) * 4
    private val capabilityRandom = SecureRandom()
    private const val CAPABILITY_TOKEN_BYTES = 32
    private const val CAPABILITY_TOKEN_LENGTH = CAPABILITY_TOKEN_BYTES * 2
    private const val HEX = "0123456789abcdef"
    private val unsafeFilename = Regex("[^a-zA-Z0-9._\\-а-яА-ЯёЁ ]")
    private val safeMimeType = Regex("^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}$")

    fun newCapabilityToken(): String {
        val bytes = ByteArray(CAPABILITY_TOKEN_BYTES)
        synchronized(capabilityRandom) {
            capabilityRandom.nextBytes(bytes)
        }
        val token = buildString(CAPABILITY_TOKEN_LENGTH) {
            for (byte in bytes) {
                val value = byte.toInt() and 0xff
                append(HEX[value ushr 4])
                append(HEX[value and 0x0f])
            }
        }
        bytes.fill(0)
        return token
    }

    fun matchesCapabilityToken(expected: String?, candidate: String?): Boolean {
        if (expected == null || candidate == null ||
            expected.length != CAPABILITY_TOKEN_LENGTH ||
            candidate.length != CAPABILITY_TOKEN_LENGTH
        ) {
            return false
        }
        if (expected.any { it !in HEX } || candidate.any { it !in HEX }) return false
        return MessageDigest.isEqual(
            expected.toByteArray(Charsets.US_ASCII),
            candidate.toByteArray(Charsets.US_ASCII),
        )
    }

    fun sanitizeFilename(value: String?): String {
        val safe = value.orEmpty().replace(unsafeFilename, "_").take(120)
        return if (safe.isBlank() || safe == "." || safe == "..") "file.bin" else safe
    }

    fun sanitizeMimeType(value: String?): String =
        value?.takeIf { it.length <= 127 && safeMimeType.matches(it) }
            ?: "application/octet-stream"

    fun decodedBase64Size(value: String?): Int? {
        val encoded = value ?: return null
        if (encoded.isEmpty() || encoded.length > MAX_BASE64_CHARS || encoded.length % 4 != 0) {
            return null
        }

        val paddingStart = encoded.indexOf('=')
        val padding = if (paddingStart < 0) 0 else encoded.length - paddingStart
        if (padding > 2 || (padding > 0 && paddingStart < encoded.length - 2)) return null

        for (index in encoded.indices) {
            val char = encoded[index]
            val validData = char in 'A'..'Z' || char in 'a'..'z' || char in '0'..'9' || char == '+' || char == '/'
            if (index < encoded.length - padding) {
                if (!validData) return null
            } else if (char != '=') {
                return null
            }
        }

        if (padding == 2 && (base64Value(encoded[encoded.length - 3]) and 0x0f) != 0) return null
        if (padding == 1 && (base64Value(encoded[encoded.length - 2]) and 0x03) != 0) return null

        val decodedSize = (encoded.length / 4) * 3 - padding
        if (decodedSize <= 0 || decodedSize > MAX_BYTES) return null
        return decodedSize
    }

    private fun base64Value(char: Char): Int = when (char) {
        in 'A'..'Z' -> char - 'A'
        in 'a'..'z' -> char - 'a' + 26
        in '0'..'9' -> char - '0' + 52
        '+' -> 62
        '/' -> 63
        else -> -1
    }
}
