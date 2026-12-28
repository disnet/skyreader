package app.skyreader.readertest

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONObject

/** One text open in the reader page: sends it commands, and keeps what it reports. */
class ReaderController(private val context: Context, private val library: Library, val text: ReaderText) {
    private var reading = library.reading(text.id)

    var settings by mutableStateOf(library.settings)
        private set
    var openedInMs by mutableStateOf<Int?>(null)
        private set
    var fraction by mutableStateOf(0.0)
        private set
    var page by mutableStateOf<Int?>(null)
        private set
    var pages by mutableStateOf<Int?>(null)
        private set
    var tappedHighlight by mutableStateOf<ReaderHighlight?>(null)
        private set

    /** What a highlight just made can become: its sentence, its paragraph, or as it was. */
    var nextSize by mutableStateOf<String?>(null)
        private set

    /** The highlight whose note is being written. */
    var editing by mutableStateOf<ReaderHighlight?>(null)
    var isSelectionTooLong by mutableStateOf(false)

    var webView by mutableStateOf(makeWebView())
        private set

    // The page is ours, from the app's assets; its content policy keeps an article's own
    // scripts from running, so nothing else reaches the interface below.
    @SuppressLint("SetJavaScriptEnabled", "AddJavascriptInterface")
    private fun makeWebView(): WebView = WebView(context).apply {
        settings.javaScriptEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setSupportZoom(false)
        // The reader picks the size here; the system's font scale would multiply it.
        settings.textZoom = 100
        overScrollMode = View.OVER_SCROLL_NEVER
        setBackgroundColor(Color.TRANSPARENT)
        webViewClient = Client()
        addJavascriptInterface(Bridge(this), "readerApp")
        loadDataWithBaseURL(null, library.bundled("reader"), "text/html", "utf-8", null)
    }

    private inner class Client : WebViewClient() {
        // The page is loaded once and never goes anywhere.
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

        // Android ends a web view's process when memory runs short, and the app with it
        // unless it's handled. A new page says it's ready, and the text opens where it was.
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            tappedHighlight = null
            webView = makeWebView()
            view.post { view.destroy() }
            return true
        }
    }

    private inner class Bridge(private val from: WebView) {
        // Called on a thread of the web view's own.
        @JavascriptInterface
        fun post(json: String) {
            from.post { if (from === webView) receive(JSONObject(json)) }
        }
    }

    fun send(command: JSONObject) {
        webView.evaluateJavascript("skyreaderReceive($command)", null)
    }

    fun change(settings: ReaderSettings) {
        this.settings = settings
        library.settings = settings
        send(ReaderCommand.settings(settings))
    }

    fun setNote(note: String, id: String) {
        update(reading.copy(highlights = reading.highlights.map { if (it.id == id) it.withNote(note) else it }))
        if (tappedHighlight?.id == id) tappedHighlight = reading.highlights.find { it.id == id }
        send(ReaderCommand.setNote(id, note))
    }

    fun remove(id: String) {
        forget(id)
        send(ReaderCommand.removeHighlight(id))
    }

    fun close() = webView.destroy()

    private fun show(url: String) {
        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
    }

    private fun forget(id: String) {
        update(reading.copy(highlights = reading.highlights.filter { it.id != id }))
        if (tappedHighlight?.id == id) tappedHighlight = null
    }

    private fun update(reading: Reading) {
        this.reading = reading
        library.save(reading, text.id)
    }

    private fun receive(event: JSONObject) {
        when (event.getString("type")) {
            "ready" -> send(ReaderCommand.open(library.bundled(text.id), "en", reading, settings))
            "opened" -> openedInMs = event.getInt("ms")
            "place" -> {
                fraction = event.getDouble("fraction")
                page = if (event.has("page")) event.getInt("page") else null
                pages = if (event.has("pages")) event.getInt("pages") else null
                update(reading.copy(place = event.getJSONObject("place")))
            }
            "highlightSaved" -> {
                val highlight = ReaderHighlight(event.getJSONObject("highlight"))
                val known = reading.highlights.any { it.id == highlight.id }
                update(
                    reading.copy(
                        highlights = if (known) reading.highlights.map { if (it.id == highlight.id) highlight else it }
                        else reading.highlights + highlight
                    )
                )
                if (known) tappedHighlight = highlight
            }
            "highlightRemoved" -> forget(event.getString("id"))
            "highlightTapped" -> {
                val id = if (event.isNull("id")) null else event.getString("id")
                tappedHighlight = reading.highlights.find { it.id == id }
                nextSize = null
            }
            // The bar stays at the bottom here, so where the highlight is doesn't matter.
            "highlightAt" -> nextSize = if (event.isNull("grow")) null else event.getString("grow")
            "selectionTooLong" -> isSelectionTooLong = true
            "linkTapped" -> show(event.getString("url"))
            // Only the iPhone app plays it over the text, and shows a picture larger.
            "videoTapped" -> show("https://youtu.be/${event.getString("id")}?t=${event.getInt("start")}")
        }
    }
}
