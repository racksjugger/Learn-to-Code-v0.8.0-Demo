// YouTube link parsing, shared so the webview can check links as they're typed.

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Returns true for a well-formed 11-character YouTube video ID. */
export function isVideoId(id: string): boolean {
  return VIDEO_ID.test(id);
}

/** Extracts the 11-character video ID from a YouTube link (watch, youtu.be, shorts, embed, live) or a bare ID. */
export function parseVideoId(input: string): string | null {
  const s = input.trim();
  if (VIDEO_ID.test(s)) return s;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = url.pathname.split('/')[1] ?? null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.pathname === '/watch' ? url.searchParams.get('v') : (url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/]+)/)?.[1] ?? null);
  }
  return id && VIDEO_ID.test(id) ? id : null;
}

/** Builds the watch link for a video, optionally starting at a number of seconds. */
export function watchUrl(videoId: string, seconds?: number): string {
  const t = seconds === undefined ? '' : `&t=${Math.max(0, Math.floor(seconds))}s`;
  return `https://www.youtube.com/watch?v=${videoId}${t}`;
}
