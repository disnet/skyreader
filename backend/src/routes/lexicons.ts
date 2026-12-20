// Lexicon schemas - imported statically for Cloudflare Workers
import feedSubscription from '../../../lexicons/app/skyreader/feed/subscription.json';
import readingReadAlong from '../../../lexicons/app/skyreader/reading/readAlong.json';
import socialFollow from '../../../lexicons/app/skyreader/social/follow.json';
import socialRecommend from '../../../lexicons/app/skyreader/social/recommend.json';
import feedSaved from '../../../lexicons/app/skyreader/feed/saved.json';
import spaceSavedAccess from '../../../lexicons/app/skyreader/space/savedAccess.json';
import spaceSaved from '../../../lexicons/app/skyreader/space/saved.json';
import spaceSubscriptions from '../../../lexicons/app/skyreader/space/subscriptions.json';
import spaceHighlights from '../../../lexicons/app/skyreader/space/highlights.json';
import highlightMeta from '../../../lexicons/app/skyreader/highlight/meta.json';
import archiveFile from '../../../lexicons/app/skyreader/archive/file.json';
import archiveSnapshot from '../../../lexicons/app/skyreader/archive/snapshot.json';
import canvasBoard from '../../../lexicons/app/skyreader/canvas/board.json';
import spaceCanvases from '../../../lexicons/app/skyreader/space/canvases.json';
import spaceSharedCanvas from '../../../lexicons/app/skyreader/space/sharedCanvas.json';
import authFull from '../../../lexicons/app/skyreader/authFull.json';

const lexicons: Record<string, object> = {
  'app/skyreader/feed/subscription.json': feedSubscription,
  'app/skyreader/reading/readAlong.json': readingReadAlong,
  'app/skyreader/social/follow.json': socialFollow,
  'app/skyreader/social/recommend.json': socialRecommend,
  'app/skyreader/authFull.json': authFull,
  // Saves spike (atproto Spaces): the record written into a user's personal
  // saved-space, the space type's declaration (which an auth server needs before
  // a `space:` scope may name the type), and the permission set an OAuth client
  // would `include:` to get access to it. Published because a second client can
  // only validate records it can resolve the schema for. Sign-in's `space:` scope
  // names the type (SAVED_SPACE_SCOPE); the set isn't requested. See
  // docs/plans/SPACES_SAVES_SPIKE.md.
  'app/skyreader/feed/saved.json': feedSaved,
  'app/skyreader/space/saved.json': spaceSaved,
  'app/skyreader/space/savedAccess.json': spaceSavedAccess,
  // A capture of a save's text, kept beside it in the saved-space with the body
  // as a blob (SNAPSHOTS_SPACE_SCOPE, services/spaces/snapshots-sync.ts).
  'app/skyreader/archive/snapshot.json': archiveSnapshot,
  // A save's PDF or EPUB in that space, for a reader who turned it on.
  'app/skyreader/archive/file.json': archiveFile,
  // The subscriptions space's declaration: the feed list kept privately for a
  // reader with Atmospheric sync off (SUBSCRIPTIONS_SPACE_SCOPE).
  'app/skyreader/space/subscriptions.json': spaceSubscriptions,
  // The highlights space's declaration (HIGHLIGHTS_SPACE_SCOPE), and the sidecar
  // record Skyreader keeps beside each highlight's Margin note there. See
  // docs/plans/SPACES_HIGHLIGHTS.md.
  'app/skyreader/space/highlights.json': spaceHighlights,
  'app/skyreader/highlight/meta.json': highlightMeta,
  // Skyreader Canvas (canvas/): the canvas record and its two spaces, private
  // (one per reader) and shared (one per canvas).
  'app/skyreader/canvas/board.json': canvasBoard,
  'app/skyreader/space/canvases.json': spaceCanvases,
  'app/skyreader/space/sharedCanvas.json': spaceSharedCanvas,
};

export function handleLexicon(request: Request): Response {
  const url = new URL(request.url);
  // Extract path after /.well-known/lexicons/
  const lexiconPath = url.pathname.replace('/.well-known/lexicons/', '');

  const lexicon = lexicons[lexiconPath];
  if (!lexicon) {
    return new Response(JSON.stringify({ error: 'Lexicon not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify(lexicon, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=86400', // Cache for 24 hours
    },
  });
}

export function handleLexiconIndex(): Response {
  const available = Object.keys(lexicons).map((path) => `/.well-known/lexicons/${path}`);
  return new Response(JSON.stringify({ lexicons: available }, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=86400',
    },
  });
}
