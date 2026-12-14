package com.workbench.mobile

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Encrypts/decrypts short strings. decrypt returns null when the value cannot be read. */
interface SecretCodec {
    fun encrypt(plain: String): String
    fun decrypt(encoded: String): String?
}

/** Minimal key/value surface so the migration logic is testable without Android. */
interface KeyValueStore {
    fun getString(key: String): String?
    fun putString(key: String, value: String)
    fun remove(key: String)
}

/**
 * One-time move of plaintext profile JSON (which holds auth tokens) into encrypted storage.
 * Never loses data: if encryption fails the plaintext copy is left in place and used.
 */
object ProfileSecretMigration {
    /** Returns the profile JSON (decrypted), or null if none is stored / it is unreadable. */
    fun readProfilesJson(kv: KeyValueStore, codec: SecretCodec, plainKey: String, encKey: String): String? {
        val enc = kv.getString(encKey)
        if (enc != null) {
            val dec = codec.decrypt(enc)
            if (dec != null) {
                // Encrypted copy is authoritative; make sure no stale plaintext lingers.
                if (kv.getString(plainKey) != null) kv.remove(plainKey)
                return dec
            }
            // Key lost (e.g. keystore reset). Fall through to any plaintext copy.
        }
        val plain = kv.getString(plainKey) ?: return null
        val sealed = runCatching { codec.encrypt(plain) }.getOrNull() ?: return plain
        // Verify round trip before deleting the only plaintext copy.
        if (codec.decrypt(sealed) != plain) return plain
        kv.putString(encKey, sealed)
        kv.remove(plainKey)
        return plain
    }

    /** Returns true if written encrypted; false means caller should not fall back to plaintext silently. */
    fun writeProfilesJson(kv: KeyValueStore, codec: SecretCodec, plainKey: String, encKey: String, json: String): Boolean {
        val sealed = runCatching { codec.encrypt(json) }.getOrNull() ?: return false
        kv.putString(encKey, sealed)
        kv.remove(plainKey)
        return true
    }
}

/** AES-256-GCM with a non-exportable Android Keystore key. Output: base64(iv || ciphertext). */
class AndroidKeystoreCodec(private val alias: String = "workbench_profile_key") : SecretCodec {
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(alias, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    override fun encrypt(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        val ct = c.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.getEncoder().encodeToString(c.iv + ct)
    }

    override fun decrypt(encoded: String): String? = runCatching {
        val raw = Base64.getDecoder().decode(encoded)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, 12))
        String(c.doFinal(raw, 12, raw.size - 12), Charsets.UTF_8)
    }.getOrNull()
}
