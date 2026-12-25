package app.skyreader.readertest

import android.content.Context
import android.content.Intent
import android.graphics.Point
import android.os.SystemClock
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import java.io.File
import org.junit.After
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestName
import org.junit.runner.RunWith

/**
 * The parts only the app can get wrong: real touches, the system's selection menu, and
 * the swipe that goes back. The page itself is tested in mobile/tests.
 */
@RunWith(AndroidJUnit4::class)
class ReaderTest {
    @get:Rule val name = TestName()

    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @Before
    fun launch() {
        context.getSharedPreferences("library", Context.MODE_PRIVATE).edit().clear().commit()
        context.startActivity(
            Intent(context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        )
        find("Reader Test")
    }

    @After fun end() = snapshot("end")

    private fun snapshot(label: String) {
        val folder = File(context.getExternalFilesDir(null), "screenshots").apply { mkdirs() }
        device.takeScreenshot(File(folder, "${name.methodName}-$label.png"))
    }

    private fun find(text: String): UiObject2 =
        device.wait(Until.findObject(By.text(text)), 10_000).also { assertNotNull("\"$text\"", it) }

    private fun part(tag: String): UiObject2 =
        device.wait(Until.findObject(By.res(tag)), 10_000).also { assertNotNull("#$tag", it) }

    private fun open(title: String) {
        find(title).click()
        waitForPage(1)
        // Touches on a page that hasn't been painted yet are dropped.
        waitForText()
    }

    private fun waitForPage(number: Int) = assertTrue(
        "page $number",
        device.wait(Until.hasObject(By.textStartsWith("Page $number of ")), 15_000),
    )

    private fun at(x: Double, y: Double): Point {
        val page = device.wait(Until.findObject(By.clazz("android.webkit.WebView")), 5_000).visibleBounds
        return Point(page.left + (page.width() * x).toInt(), page.top + (page.height() * y).toInt())
    }

    /** The label can say which page before the page is painted, so look at the pixels. */
    private fun waitForText() {
        val page = device.wait(Until.findObject(By.clazz("android.webkit.WebView")), 5_000).visibleBounds
        val until = SystemClock.uptimeMillis() + 10_000
        do {
            val screen = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            val x = page.left + page.width() / 4
            val shades = (page.top + 20 until page.bottom - 20).map { screen.getPixel(x, it) }.toSet()
            if (shades.size > 3) return
            SystemClock.sleep(200)
        } while (SystemClock.uptimeMillis() < until)
        fail("the page is blank")
    }

    /** The sheet rides up on the keyboard: wait until it's still before tapping it. */
    private fun findAtRest(text: String): UiObject2 {
        var last = find(text).visibleBounds
        repeat(20) {
            SystemClock.sleep(500)
            val now = find(text).visibleBounds
            if (now == last) return find(text)
            last = now
        }
        return find(text)
    }

    private fun drag(from: Point, to: Point) = device.swipe(from.x, from.y, to.x, to.y, 15)

    private fun longPress(point: Point) = device.swipe(point.x, point.y, point.x, point.y, 200)

    @Test
    fun highlightFromTheMenuAndWriteANote() {
        open("Walking")
        longPress(at(0.4, 0.45))
        part("bar.highlight")
        // Two say "Note": the bar's, and the one in the selection menu above it. The web view
        // asks the system what kind of text it is before showing the menu. It's usually up in
        // under a second, but on a busy runner it has taken more than ten.
        val bar = part("bar.note").visibleBounds
        val asked = SystemClock.uptimeMillis()
        val until = asked + 60_000
        var inMenu: UiObject2? = null
        while (inMenu == null && SystemClock.uptimeMillis() < until) {
            inMenu = device.findObjects(By.text("Note"))
                .find { !bar.contains(it.visibleCenter.x, it.visibleCenter.y) }
            if (inMenu == null) SystemClock.sleep(200)
        }
        Log.i("ReaderTest", "The selection menu took ${SystemClock.uptimeMillis() - asked} ms")
        assertNotNull("Note is in the selection menu", inMenu)
        snapshot("selecting")
        inMenu!!.click()

        part("note").text = "A thought"
        // It can be a while coming, and the sheet is still until it does.
        assertTrue("the keyboard", device.wait(Until.hasObject(By.pkg(KEYBOARD)), 30_000))
        val save = findAtRest("Save")
        snapshot("note")
        save.click()
        waitForPage(1)
        find("Back").click()
        find("A long article · 1 highlight")
    }

    @Test
    fun highlightFromTheBar() {
        open("Walking")
        longPress(at(0.4, 0.45))
        part("bar.highlight")
        find("Sentence").click()
        device.waitForIdle()
        snapshot("sentence")
        part("bar.highlight").click()
        waitForPage(1)
        // The passage under the finger is a highlight now.
        at(0.4, 0.45).let { device.click(it.x, it.y) }
        part("bar.editNote")
    }

    @Test
    fun swipesTurnPagesAndTheEdgeGoesBack() {
        open("Walden")
        drag(at(0.8, 0.5), at(0.2, 0.5))
        waitForPage(2)
        waitForText()
        snapshot("turned")
        drag(at(0.8, 0.5), at(0.2, 0.5))
        waitForPage(3)
        drag(at(0.2, 0.5), at(0.8, 0.5))
        waitForPage(2)
        drag(Point(0, at(0.5, 0.5).y), at(0.7, 0.5))
        find("Reader Test")
        // And it kept the place.
        find("Walden").click()
        waitForPage(2)
        waitForText()
    }

    private companion object {
        const val KEYBOARD = "com.google.android.inputmethod.latin"
    }
}
