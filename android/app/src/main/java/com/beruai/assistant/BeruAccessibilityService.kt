package com.beruai.assistant

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.lang.ref.WeakReference

/**
 * Native Android AccessibilityService for Beru AI.
 * Captures live UI node hierarchies (AccessibilityNodeInfo) and executes
 * simulated touch gestures, swipes, scrolls, text input, and global actions.
 */
class BeruAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        private var instanceRef: WeakReference<BeruAccessibilityService>? = null

        @Volatile
        var eventListener: ((JSONObject) -> Unit)? = null

        fun getInstance(): BeruAccessibilityService? = instanceRef?.get()

        fun isRunning(): Boolean = instanceRef?.get() != null
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instanceRef = WeakReference(this)
        captureCurrentHierarchy("service_connected")?.let { snapshot ->
            eventListener?.invoke(snapshot)
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val type = event.eventType
        if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
            type == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED ||
            type == AccessibilityEvent.TYPE_VIEW_FOCUSED
        ) {
            captureCurrentHierarchy("event_${type}")?.let { snapshot ->
                eventListener?.invoke(snapshot)
            }
        }
    }

    override fun onInterrupt() {
        // Service interrupted by system; retain instance until unbound.
    }

    override fun onUnbind(intent: Intent?): Boolean {
        instanceRef = null
        return super.onUnbind(intent)
    }

    fun captureCurrentHierarchy(source: String = "manual"): JSONObject? {
        val root = rootInActiveWindow ?: return null
        val nodesArray = JSONArray()
        val counter = intArrayOf(0)
        traverseNode(root, depth = 0, counter = counter, out = nodesArray)

        val metrics = resources.displayMetrics
        val snapshot = JSONObject().apply {
            put("packageName", root.packageName?.toString() ?: "")
            put("source", source)
            put("capturedAt", System.currentTimeMillis())
            put("screenWidth", metrics.widthPixels)
            put("screenHeight", metrics.heightPixels)
            put("nodes", nodesArray)
        }
        return snapshot
    }

    private fun traverseNode(
        node: AccessibilityNodeInfo,
        depth: Int,
        counter: IntArray,
        out: JSONArray
    ) {
        if (depth > 20 || counter[0] >= 180) return

        val rect = Rect()
        node.getBoundsInScreen(rect)

        val text = node.text?.toString()?.trim().orEmpty()
        val contentDesc = node.contentDescription?.toString()?.trim().orEmpty()
        val viewId = node.viewIdResourceName.orEmpty()
        val isInteractive = node.isClickable || node.isEditable || node.isScrollable || node.isFocused

        if (isInteractive || text.isNotEmpty() || contentDesc.isNotEmpty()) {
            val idx = counter[0]++
            val boundsJson = JSONObject().apply {
                put("left", rect.left)
                put("top", rect.top)
                put("right", rect.right)
                put("bottom", rect.bottom)
                put("centerX", rect.centerX())
                put("centerY", rect.centerY())
            }
            val nodeJson = JSONObject().apply {
                put("nodeId", "n_$idx")
                put("className", node.className?.toString() ?: "")
                put("text", text.take(240))
                put("contentDesc", contentDesc.take(240))
                put("resourceId", viewId)
                put("bounds", boundsJson)
                put("clickable", node.isClickable)
                put("editable", node.isEditable)
                put("scrollable", node.isScrollable)
                put("focused", node.isFocused)
                put("enabled", node.isEnabled)
                put("depth", depth)
            }
            out.put(nodeJson)
        }

        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            traverseNode(child, depth + 1, counter, out)
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                @Suppress("DEPRECATION")
                child.recycle()
            }
        }
    }

    fun performTapGesture(x: Float, y: Float, durationMs: Long = 80L, callback: (Boolean) -> Unit) {
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs.coerceIn(40L, 1200L))
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        val dispatched = dispatchGesture(gesture, object : GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) {
                callback(true)
            }

            override fun onCancelled(gestureDescription: GestureDescription?) {
                callback(false)
            }
        }, null)
        if (!dispatched) callback(false)
    }

    fun performSwipeGesture(
        startX: Float,
        startY: Float,
        endX: Float,
        endY: Float,
        durationMs: Long = 320L,
        callback: (Boolean) -> Unit
    ) {
        val path = Path().apply {
            moveTo(startX, startY)
            lineTo(endX, endY)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs.coerceIn(120L, 1500L))
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        val dispatched = dispatchGesture(gesture, object : GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) {
                callback(true)
            }

            override fun onCancelled(gestureDescription: GestureDescription?) {
                callback(false)
            }
        }, null)
        if (!dispatched) callback(false)
    }

    fun performSetText(text: String, resourceId: String? = null): Boolean {
        val root = rootInActiveWindow ?: return false
        val target = findEditableNode(root, resourceId) ?: return false
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        return target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    private fun findEditableNode(root: AccessibilityNodeInfo, resourceId: String?): AccessibilityNodeInfo? {
        if (!resourceId.isNullOrBlank() && root.viewIdResourceName == resourceId && root.isEditable) {
            return root
        }
        if (resourceId.isNullOrBlank() && root.isEditable && (root.isFocused || root.isFocusable)) {
            return root
        }
        for (i in 0 until root.childCount) {
            val child = root.getChild(i) ?: continue
            val match = findEditableNode(child, resourceId)
            if (match != null) return match
        }
        return null
    }
}
