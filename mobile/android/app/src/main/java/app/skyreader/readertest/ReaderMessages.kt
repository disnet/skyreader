package app.skyreader.readertest

import org.json.JSONArray
import org.json.JSONObject

// What the reader page and the app say to each other: mobile/reader/messages.ts, which
// explains each message. Highlights and places are only passed along and kept, so they
// stay JSON; the app reads the few fields it shows.

class ReaderHighlight(val json: JSONObject) {
    val id: String get() = json.getString("id")
    val quote: String get() = json.getJSONObject("selector").getString("exact")
    val note: String? get() = if (json.has("note")) json.getString("note") else null

    fun withNote(note: String) = ReaderHighlight(
        JSONObject(json.toString()).apply { if (note.isEmpty()) remove("note") else put("note", note) }
    )
}

/** What the reader has done with a text. */
data class Reading(val highlights: List<ReaderHighlight> = emptyList(), val place: JSONObject? = null) {
    fun toJson() = JSONObject()
        .put("highlights", JSONArray(highlights.map { it.json }))
        .put("place", place)

    companion object {
        fun from(json: JSONObject): Reading {
            val highlights = json.getJSONArray("highlights")
            return Reading(
                List(highlights.length()) { ReaderHighlight(highlights.getJSONObject(it)) },
                json.optJSONObject("place"),
            )
        }
    }
}

data class ReaderSettings(
    val layout: String = PAGES,
    val font: String = SERIF,
    val fontSize: Int = 18,
) {
    fun toJson(): JSONObject =
        JSONObject().put("layout", layout).put("font", font).put("fontSize", fontSize)

    companion object {
        const val PAGES = "pages"
        const val SCROLL = "scroll"
        const val SERIF = "serif"
        const val SANS = "sans-serif"
        val SIZES = 14..40

        fun from(json: JSONObject) =
            ReaderSettings(json.getString("layout"), json.getString("font"), json.getInt("fontSize"))
    }
}

object ReaderCommand {
    private fun of(type: String) = JSONObject().put("type", type)

    fun open(html: String, lang: String, reading: Reading, settings: ReaderSettings): JSONObject =
        reading.toJson().put("type", "open").put("html", html).put("lang", lang)
            .put("settings", settings.toJson())

    fun settings(settings: ReaderSettings): JSONObject = of("settings").put("settings", settings.toJson())
    fun highlightSelection(note: Boolean): JSONObject = of("highlightSelection").put("note", note)
    fun growSelection(unit: String): JSONObject = of("growSelection").put("unit", unit)
    fun setNote(id: String, note: String): JSONObject = of("setNote").put("id", id).put("note", note)
    fun removeHighlight(id: String): JSONObject = of("removeHighlight").put("id", id)
    fun goTo(fraction: Double): JSONObject = of("goTo").put("fraction", fraction)
}
