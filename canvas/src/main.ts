import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'

// iOS zooms the page into any small text field that takes focus, and with the canvas taking
// every pinch there'd be no zooming back out. Only there: Android would stop pinch zoom altogether.
if (/iPhone|iPad|Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) {
  document.querySelector('meta[name="viewport"]')?.setAttribute('content', 'width=device-width, initial-scale=1.0, maximum-scale=1.0')
}

const app = mount(App, {
  target: document.getElementById('app')!,
})

// Lets the installed app open without a connection (sw/sw.js). Built only, so dev always serves what's on disk.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('service worker not registered', err))
}

export default app
