package app.skyreader.readertest

import android.view.ViewGroup
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class, ExperimentalComposeUiApi::class)
@Composable
fun ReaderScreen(reader: ReaderController, back: () -> Unit) {
    DisposableEffect(reader) { onDispose { reader.close() } }
    Scaffold(
        modifier = Modifier.semantics { testTagsAsResourceId = true },
        topBar = {
            TopAppBar(
                title = { Text(reader.text.title) },
                navigationIcon = { TextButton(back) { Text("Back") } },
                actions = { SettingsMenu(reader) },
            )
        },
    ) { inset ->
        Column(Modifier.padding(inset).fillMaxSize()) {
            key(reader.webView) {
                AndroidView(
                    factory = {
                        reader.webView.apply {
                            layoutParams = ViewGroup.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT,
                            )
                        }
                    },
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                )
            }
            HorizontalDivider()
            // One height whatever it shows, so the page above never changes shape.
            Box(Modifier.height(56.dp).fillMaxWidth().padding(horizontal = 12.dp), Alignment.Center) {
                val highlight = reader.tappedHighlight
                when {
                    reader.isSelecting -> SelectionBar(reader)
                    highlight != null -> HighlightBar(reader, highlight)
                    else -> ProgressBar(reader)
                }
            }
        }
    }

    reader.editing?.let { highlight ->
        NoteEditor(highlight, close = { reader.editing = null }) { reader.setNote(it, highlight.id) }
    }
    if (reader.isSelectionTooLong) {
        AlertDialog(
            onDismissRequest = { reader.isSelectionTooLong = false },
            confirmButton = { TextButton({ reader.isSelectionTooLong = false }) { Text("OK") } },
            title = { Text("Selection too long to highlight") },
        )
    }
}

@Composable
private fun SelectionBar(reader: ReaderController) {
    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
        TextButton({ reader.send(ReaderCommand.highlightSelection(false)) }, Modifier.testTag("bar.highlight")) {
            Text("Highlight")
        }
        TextButton({ reader.send(ReaderCommand.highlightSelection(true)) }, Modifier.testTag("bar.note")) {
            Text("Note")
        }
        TextButton({ reader.send(ReaderCommand.growSelection("sentence")) }) { Text("Sentence") }
        TextButton({ reader.send(ReaderCommand.growSelection("paragraph")) }) { Text("Paragraph") }
    }
}

@Composable
private fun HighlightBar(reader: ReaderController, highlight: ReaderHighlight) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        TextButton({ reader.editing = highlight }, Modifier.weight(1f, fill = false).testTag("bar.editNote")) {
            Text(highlight.note ?: "Add a note", maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.weight(0.01f))
        TextButton({ reader.remove(highlight.id) }) { Text("Remove", color = MaterialTheme.colorScheme.error) }
    }
}

/** How far through, and a way to get anywhere else. */
@Composable
private fun ProgressBar(reader: ReaderController) {
    var dragged by remember { mutableStateOf<Float?>(null) }
    val fraction = dragged ?: reader.fraction.toFloat()
    val pages = reader.pages
    val label = if (pages == null) "${(fraction * 100).roundToInt()}%"
    else "Page ${dragged?.let { (it * (pages - 1)).roundToInt() + 1 } ?: reader.page} of $pages"
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Slider(
            value = fraction,
            onValueChange = { dragged = it },
            onValueChangeFinished = {
                dragged?.let { reader.send(ReaderCommand.goTo(it.toDouble())) }
                dragged = null
            },
            modifier = Modifier.weight(1f),
        )
        Text(label, Modifier.testTag("bar.position"), style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun SettingsMenu(reader: ReaderController) {
    var isOpen by remember { mutableStateOf(false) }
    val settings = reader.settings

    @Composable
    fun choice(title: String, next: ReaderSettings, enabled: Boolean = true) = DropdownMenuItem(
        text = { Text(title) },
        onClick = { reader.change(next) },
        trailingIcon = { if (next == settings) Text("✓") },
        enabled = enabled,
    )

    TextButton({ isOpen = true }) { Text("Text") }
    DropdownMenu(isOpen, { isOpen = false }) {
        choice("Pages", settings.copy(layout = ReaderSettings.PAGES))
        choice("Scrolling", settings.copy(layout = ReaderSettings.SCROLL))
        HorizontalDivider()
        choice("Serif", settings.copy(font = ReaderSettings.SERIF))
        choice("Sans", settings.copy(font = ReaderSettings.SANS))
        HorizontalDivider()
        val size = settings.fontSize
        choice("Larger text", settings.copy(fontSize = size + 2), size + 2 in ReaderSettings.SIZES)
        choice("Smaller text", settings.copy(fontSize = size - 2), size - 2 in ReaderSettings.SIZES)
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalComposeUiApi::class)
@Composable
private fun NoteEditor(highlight: ReaderHighlight, close: () -> Unit, save: (String) -> Unit) {
    var note by remember(highlight.id) { mutableStateOf(highlight.note.orEmpty()) }
    val focus = remember { FocusRequester() }
    ModalBottomSheet(close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        // The sheet is a window of its own, so it names its parts for tests itself.
        Column(
            Modifier.semantics { testTagsAsResourceId = true }.padding(horizontal = 16.dp).imePadding(),
            Arrangement.spacedBy(12.dp),
        ) {
            Text(
                highlight.quote.replace(Regex("\\s+"), " "),
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            OutlinedTextField(
                note,
                { note = it },
                Modifier.fillMaxWidth().focusRequester(focus).testTag("note"),
                minLines = 4,
                maxLines = 8,
            )
            Row(Modifier.fillMaxWidth(), Arrangement.End) {
                TextButton(close) { Text("Cancel") }
                TextButton({ save(note.trim()); close() }) { Text("Save") }
            }
        }
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
}
