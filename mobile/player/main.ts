import { ENDED, PLAYING, PlayerBridge, type PlayerInfo } from '../../shared/reader/transcript';

/**
 * A YouTube video for the app to show above a text. A page of its own, so that the article's
 * loads nothing but pictures. Its address says what to play (`?v=`, `&start=`), and the app
 * hears where it is.
 */
declare global {
  interface Window {
    /** Called by the app. */
    skyreaderSeek?: (seconds: number) => void;
    skyreaderPause?: () => void;
    playerApp?: { post(at: PlayerAt): void };
  }
}

/** Null once the video is over. */
type PlayerAt = { seconds: number | null };

const UNREACHABLE_MS = 10_000;
/** It goes on reporting where it was for a moment after it's sent elsewhere. */
const SEEK_MS = 1500;
const NEAR_S = 3;

const iframe = document.querySelector('iframe')!;
const words = document.querySelector('p')!;
const asked = new URLSearchParams(location.search);

let isPlaying = false;
let sent: number | null = null;
let sought: { to: number; at: number } | null = null;

const bridge = new PlayerBridge(iframe, onInfo);

function load(start: number) {
  const address = new URL('https://www.youtube-nocookie.com/embed/');
  address.pathname += asked.get('v') ?? '';
  address.search = new URLSearchParams({
    autoplay: '1',
    playsinline: '1',
    enablejsapi: '1',
    rel: '0',
    origin: location.origin,
    start: String(start),
  }).toString();
  iframe.src = address.href;
  words.hidden = true;
  setTimeout(() => (words.hidden = bridge.ready), UNREACHABLE_MS);
}

function post(seconds: number | null) {
  if (seconds === sent) return;
  sent = seconds;
  const app = (window as any).webkit?.messageHandlers?.player;
  if (app) app.postMessage({ seconds });
  else window.playerApp?.post({ seconds });
}

function onInfo({ playerState, currentTime }: PlayerInfo) {
  if (playerState !== undefined) isPlaying = playerState === PLAYING;
  if (playerState === ENDED) post(null);
  if (!isPlaying || currentTime === undefined) return;
  if (sought && performance.now() - sought.at < SEEK_MS) {
    if (Math.abs(currentTime - sought.to) > NEAR_S) return;
  }
  sought = null;
  // By the second is often enough: a transcript's lines go by it.
  post(Math.round(currentTime));
}

window.skyreaderSeek = (seconds) => {
  sent = null;
  // It may have had no connection.
  if (!bridge.ready) return load(seconds);
  sought = { to: seconds, at: performance.now() };
  bridge.command('seekTo', [seconds, true]);
  bridge.command('playVideo');
};

window.skyreaderPause = () => bridge.command('pauseVideo');

load(Number(asked.get('start')) || 0);
