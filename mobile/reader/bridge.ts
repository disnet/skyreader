import type { ReaderCommand, ReaderEvent } from './messages';

declare global {
  interface Window {
    /** Called by the app with each command. */
    skyreaderReceive?: (command: ReaderCommand) => void;
    /** iOS: WKScriptMessageHandler. */
    webkit?: { messageHandlers?: { reader?: { postMessage(event: ReaderEvent): void } } };
    /** Android: a JavascriptInterface, which only takes strings. */
    readerApp?: { post(json: string): void };
  }
}

export function send(event: ReaderEvent): void {
  const ios = window.webkit?.messageHandlers?.reader;
  if (ios) ios.postMessage(event);
  else window.readerApp?.post(JSON.stringify(event));
}
