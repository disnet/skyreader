package app.skyreader.readertest

import android.content.Context
import android.graphics.Rect
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.webkit.WebView

/** A web view whose menu on selected text leads with Highlight and Note. */
class ArticleWebView(context: Context, private val onHighlight: (note: Boolean) -> Unit) : WebView(context) {
    override fun startActionMode(callback: ActionMode.Callback, type: Int): ActionMode? =
        super.startActionMode(if (type == ActionMode.TYPE_FLOATING) SelectionMenu(callback) else callback, type)

    /** The system's own menu, with ours put in front each time it's laid out. */
    private inner class SelectionMenu(private val system: ActionMode.Callback) : ActionMode.Callback2() {
        private fun addOurs(menu: Menu) {
            if (menu.findItem(HIGHLIGHT) != null) return
            menu.add(Menu.NONE, HIGHLIGHT, 0, "Highlight").setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
            menu.add(Menu.NONE, NOTE, 0, "Note").setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
        }

        // Ours go in first: items with the same order show in the order they were added.
        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
            addOurs(menu)
            return system.onCreateActionMode(mode, menu)
        }

        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
            val changed = system.onPrepareActionMode(mode, menu)
            val missing = menu.findItem(HIGHLIGHT) == null
            addOurs(menu)
            return changed || missing
        }

        // The menu goes when the page lets go of the selection. Closing it here would
        // clear the selection before the page had read it.
        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean =
            when (item.itemId) {
                HIGHLIGHT -> true.also { onHighlight(false) }
                NOTE -> true.also { onHighlight(true) }
                else -> system.onActionItemClicked(mode, item)
            }

        override fun onDestroyActionMode(mode: ActionMode) = system.onDestroyActionMode(mode)

        override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) =
            if (system is ActionMode.Callback2) system.onGetContentRect(mode, view, outRect)
            else super.onGetContentRect(mode, view, outRect)
    }

    private companion object {
        const val HIGHLIGHT = 0x5b1
        const val NOTE = 0x5b2
    }
}
