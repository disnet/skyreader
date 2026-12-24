package app.skyreader.readertest

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext

// DESIGN.md's colors.
private val light = lightColorScheme(
    primary = Color(0xFF0066CC),
    background = Color.White,
    surface = Color.White,
    surfaceContainer = Color(0xFFF5F5F5),
)
private val dark = darkColorScheme(
    primary = Color(0xFF4DA6FF),
    background = Color(0xFF1A1A1A),
    surface = Color(0xFF1A1A1A),
    surfaceContainer = Color(0xFF2A2A2A),
)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        val library = Library(this)
        setContent {
            MaterialTheme(if (isSystemInDarkTheme()) dark else light) {
                var openId by rememberSaveable { mutableStateOf<String?>(null) }
                val text = ReaderText.all.find { it.id == openId }
                if (text == null) LibraryScreen(library) { openId = it.id }
                else {
                    BackHandler { openId = null }
                    val context = LocalContext.current
                    val reader = remember(text) { ReaderController(context, library, text) }
                    ReaderScreen(reader) { openId = null }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LibraryScreen(library: Library, open: (ReaderText) -> Unit) {
    Scaffold(topBar = { TopAppBar(title = { Text("Reader Test") }) }) { inset ->
        Column(Modifier.padding(inset)) {
            for (text in ReaderText.all) {
                val count = library.reading(text.id).highlights.size
                ListItem(
                    headlineContent = { Text(text.title) },
                    supportingContent = {
                        Text("${text.kind} · ${if (count == 1) "1 highlight" else "$count highlights"}")
                    },
                    modifier = Modifier.clickable { open(text) },
                )
            }
        }
    }
}
