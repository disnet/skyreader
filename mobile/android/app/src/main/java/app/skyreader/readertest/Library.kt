package app.skyreader.readertest

import android.content.Context
import androidx.core.content.edit
import org.json.JSONObject

/** One of the texts bundled for the test. */
data class ReaderText(val id: String, val title: String, val kind: String) {
    companion object {
        val all = listOf(
            ReaderText("walking", "Walking", "A long article"),
            ReaderText("walden", "Walden", "A whole book"),
        )
    }
}

/** Kept in the app's preferences: enough for a test. */
class Library(private val context: Context) {
    private val preferences = context.getSharedPreferences("library", Context.MODE_PRIVATE)

    fun reading(id: String): Reading = load("reading.$id")?.let(Reading::from) ?: Reading()
    fun save(reading: Reading, id: String) = store("reading.$id", reading.toJson())

    var settings: ReaderSettings
        get() = load("settings")?.let(ReaderSettings::from) ?: ReaderSettings()
        set(value) = store("settings", value.toJson())

    /** A file of the built reader page (mobile/scripts/build.mjs). */
    fun bundled(name: String): String =
        context.assets.open("reader/$name.html").bufferedReader().use { it.readText() }

    private fun load(key: String) = preferences.getString(key, null)?.let(::JSONObject)
    private fun store(key: String, value: JSONObject) = preferences.edit { putString(key, value.toString()) }
}
