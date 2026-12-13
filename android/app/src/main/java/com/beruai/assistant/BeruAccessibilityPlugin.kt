package com.beruai.assistant

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Capacitor plugin exposing BeruAccessibilityService hierarchy inspection and gesture actions
 * directly to the Beru AI TypeScript frontend bridge.
 */
@CapacitorPlugin(name = "BeruAccessibility")
class BeruAccessibilityPlugin : Plugin() {

    override fun load() {
        super.load()
        BeruAccessibilityService.eventListener = { snapshotJson ->
            val payload = JSObject.fromJSONObject(snapshotJson)
            notifyListeners("screenStateChanged", payload)
        }
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        val ret = JSObject().apply {
            put("enabled", BeruAccessibilityService.isRunning())
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun openAccessibilitySettings(call: PluginCall) {
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        call.resolve(JSObject().put("opened", true))
    }

    @PluginMethod
    fun captureScreenHierarchy(call: PluginCall) {
        val service = BeruAccessibilityService.getInstance()
        if (service == null) {
            call.reject("Beru Accessibility Service is not enabled on this device.")
            return
        }
        val snapshot = service.captureCurrentHierarchy("bridge_capture")
        if (snapshot == null) {
            call.reject("No active window hierarchy available.")
            return
        }
        call.resolve(JSObject.fromJSONObject(snapshot))
    }

    @PluginMethod
    fun dispatchAction(call: PluginCall) {
        val service = BeruAccessibilityService.getInstance()
        if (service == null) {
            call.reject("Beru Accessibility Service is not enabled on this device.")
            return
        }

        val action = call.getString("action") ?: ""
        when (action) {
            "tap", "long_press" -> {
                val x = call.getFloat("x") ?: 0f
                val y = call.getFloat("y") ?: 0f
                val duration = if (action == "long_press") 650L else 80L
                service.performTapGesture(x, y, duration) { ok ->
                    if (ok) call.resolve(JSObject().put("ok", true).put("action", action))
                    else call.reject("Tap gesture cancelled or failed.")
                }
            }
            "swipe", "scroll" -> {
                val metrics = context.resources.displayMetrics
                val startX = call.getFloat("x") ?: (metrics.widthPixels * 0.5f)
                val startY = call.getFloat("y") ?: (metrics.heightPixels * 0.72f)
                val endX = call.getFloat("endX") ?: startX
                val endY = call.getFloat("endY") ?: (metrics.heightPixels * 0.28f)
                service.performSwipeGesture(startX, startY, endX, endY, 320L) { ok ->
                    if (ok) call.resolve(JSObject().put("ok", true).put("action", action))
                    else call.reject("Swipe gesture cancelled or failed.")
                }
            }
            "type_text" -> {
                val text = call.getString("text") ?: ""
                val resourceId = call.getString("resourceId")
                val ok = service.performSetText(text, resourceId)
                if (ok) call.resolve(JSObject().put("ok", true).put("action", action))
                else call.reject("No editable node found to receive text.")
            }
            "back" -> {
                val ok = service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
                call.resolve(JSObject().put("ok", ok).put("action", action))
            }
            "home" -> {
                val ok = service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME)
                call.resolve(JSObject().put("ok", ok).put("action", action))
            }
            else -> call.reject("Unsupported accessibility action: $action")
        }
    }
}
