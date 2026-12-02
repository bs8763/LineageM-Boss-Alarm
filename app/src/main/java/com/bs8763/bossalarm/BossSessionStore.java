package com.bs8763.bossalarm;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class BossSessionStore {
    private static final String STORE = "AndroidKeyStore";
    private static final String ALIAS = "boss_board_session_v1";

    private BossSessionStore() {}

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("boss_board_session", Context.MODE_PRIVATE);
    }

    private static SecretKey key(boolean create) throws Exception {
        KeyStore keys = KeyStore.getInstance(STORE);
        keys.load(null);
        if (keys.getKey(ALIAS, null) instanceof SecretKey existing) return existing;
        if (!create) throw new GeneralSecurityException("Missing session key");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build());
        return generator.generateKey();
    }

    static synchronized boolean save(Context context, String session) {
        if (session == null || session.trim().isEmpty() || session.length() > 4096) return false;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            cipher.updateAAD(BuildConfig.APP_URL.getBytes(StandardCharsets.UTF_8));
            byte[] encrypted = cipher.doFinal(session.getBytes(StandardCharsets.UTF_8));
            return preferences(context).edit()
                .putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                .putString("session", Base64.encodeToString(encrypted, Base64.NO_WRAP))
                .commit();
        } catch (Exception failure) {
            android.util.Log.w("BossAlarm", "Unable to save encrypted session");
            return false;
        }
    }

    static synchronized String read(Context context) {
        try {
            SharedPreferences prefs = preferences(context);
            String encrypted = prefs.getString("session", null);
            if (encrypted == null) return null;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            byte[] iv = Base64.decode(prefs.getString("iv", ""), Base64.NO_WRAP);
            cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, iv));
            cipher.updateAAD(BuildConfig.APP_URL.getBytes(StandardCharsets.UTF_8));
            return new String(cipher.doFinal(Base64.decode(encrypted, Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (Exception failure) {
            // Keystore may temporarily be unavailable during startup. Keep the saved session for a retry.
            android.util.Log.w("BossAlarm", "Unable to read encrypted session");
            return null;
        }
    }

    static synchronized void clear(Context context) {
        preferences(context).edit().clear().commit();
    }
}
