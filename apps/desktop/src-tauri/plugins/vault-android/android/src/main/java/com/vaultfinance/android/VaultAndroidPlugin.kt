package com.vaultfinance.android

import android.app.Activity
import android.content.SharedPreferences
import android.os.Build
import android.view.View
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class SecretKeyArgs {
    lateinit var key: String
}

@InvokeArg
class SecretSetArgs {
    lateinit var key: String
    lateinit var value: String
}

/**
 * Android host for Vault Finance:
 * - edge-to-edge WebView with a real device-width viewport
 * - WindowInsets (status bar, cutout, gesture nav, IME) pushed into --safe-*
 * - EncryptedSharedPreferences for the server-issued device sign-in key
 */
@TauriPlugin
class VaultAndroidPlugin(private val activity: Activity) : Plugin(activity) {
    private var webView: WebView? = null
    private var lastInsets: InsetsCss = InsetsCss()

    override fun load(webView: WebView) {
        super.load(webView)
        this.webView = webView
        activity.runOnUiThread {
            enableEdgeToEdge(webView)
            listenForInsets(webView)
        }
    }

    @Command
    fun getInsets(invoke: Invoke) {
        invoke.resolve(lastInsets.toJs())
    }

    @Command
    fun secretGet(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SecretKeyArgs::class.java)
            rejectEmpty(args.key)
            val value = prefs().getString(args.key, null)
            val ret = JSObject()
            if (value != null) {
                ret.put("value", value)
            }
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject(e.message ?: "couldn't read encrypted Android storage")
        }
    }

    @Command
    fun secretSet(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SecretSetArgs::class.java)
            rejectEmpty(args.key)
            prefs().edit().putString(args.key, args.value).apply()
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "couldn't write encrypted Android storage")
        }
    }

    @Command
    fun secretDelete(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SecretKeyArgs::class.java)
            rejectEmpty(args.key)
            prefs().edit().remove(args.key).apply()
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "couldn't delete from encrypted Android storage")
        }
    }

    private fun enableEdgeToEdge(webView: WebView) {
        val window = activity.window
        WindowCompat.setDecorFitsSystemWindows(window, false)
        webView.settings.apply {
            // Honour <meta name="viewport" content="width=device-width"> so a
            // Pixel 9 Pro XL reports ~412 CSS px, not 1344 physical pixels.
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }
        webView.isVerticalScrollBarEnabled = false
        webView.isHorizontalScrollBarEnabled = false
        webView.overScrollMode = View.OVER_SCROLL_NEVER
    }

    private fun listenForInsets(webView: WebView) {
        val root = activity.findViewById<View>(android.R.id.content) ?: webView
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            publishInsets(insets)
            insets
        }
        ViewCompat.requestApplyInsets(root)
        root.rootWindowInsets?.let { raw ->
            publishInsets(WindowInsetsCompat.toWindowInsetsCompat(raw, root))
        }
    }

    private fun publishInsets(insets: WindowInsetsCompat) {
        val density = activity.resources.displayMetrics.density.coerceAtLeast(0.1f)
        val bars = insets.getInsets(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
        )
        val imeBottom = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        } else {
            0
        }
        lastInsets = InsetsCss(
            top = bars.top / density,
            right = bars.right / density,
            bottom = bars.bottom / density,
            left = bars.left / density,
            ime = imeBottom / density,
        )
        val view = webView ?: return
        val js = lastInsets.toJavascript()
        view.post { view.evaluateJavascript(js, null) }
        trigger("insets", lastInsets.toJs())
    }

    private fun prefs(): SharedPreferences {
        val masterKey = MasterKey.Builder(activity)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        return EncryptedSharedPreferences.create(
            activity,
            PREFS_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    private fun rejectEmpty(key: String) {
        if (key.isEmpty()) {
            throw IllegalArgumentException("secret key must not be empty")
        }
    }

    companion object {
        private const val PREFS_NAME = "vault_finance_encrypted_secrets"
    }
}

private data class InsetsCss(
    val top: Float = 0f,
    val right: Float = 0f,
    val bottom: Float = 0f,
    val left: Float = 0f,
    val ime: Float = 0f,
) {
    fun toJs(): JSObject {
        val ret = JSObject()
        ret.put("top", top.toDouble())
        ret.put("right", right.toDouble())
        ret.put("bottom", bottom.toDouble())
        ret.put("left", left.toDouble())
        ret.put("ime", ime.toDouble())
        return ret
    }

    fun toJavascript(): String {
        // CSS pixels. --safe-bottom grows with the keyboard so sheets and
        // dialogs stay above the IME, matching the iOS safe-area padding.
        val safeBottom = maxOf(bottom, ime)
        return """
            (function(){
              var r = document.documentElement;
              if (!r) return;
              r.style.setProperty('--safe-top', '${css(top)}');
              r.style.setProperty('--safe-right', '${css(right)}');
              r.style.setProperty('--safe-bottom', '${css(safeBottom)}');
              r.style.setProperty('--safe-left', '${css(left)}');
              r.style.setProperty('--android-ime', '${css(ime)}');
              if (${ime} > 120) { r.dataset.keyboard = 'open'; }
              else if (r.dataset.keyboard === 'open' && ${ime} <= 120) { delete r.dataset.keyboard; }
            })();
        """.trimIndent()
    }

    private fun css(value: Float): String = String.format(java.util.Locale.US, "%.2fpx", value)
}
