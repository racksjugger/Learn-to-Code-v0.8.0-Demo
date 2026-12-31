// YouTube link parsing, shared so the webview can check links as they're typed.

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
// A link to a video, wherever it is in a text, and whatever comes before or after the ID. As part of another link, "?v=" is
// written "%3Fv%3D". An embedded playlist or channel has a word of 11 letters where a video's ID would be.
const VIDEO_LINK = /(?<![\w-])(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:(?:embed|shorts|live|v|e)\/|\S*(?:[?&]|%3F|%26)v(?:=|%3D)))(?!videoseries|live_stream)([\w-]{11})(?![\w-])/i;

/** Returns true for a well-formed 11-character YouTube video ID. */
export function isVideoId(id: string): boolean {
  return VIDEO_ID.test(id);
}

/** Extracts the 11-character video ID from a YouTube link (watch, youtu.be, shorts, embed, live), also in a longer text, or a bare ID. */
export function parseVideoId(input: string): string | null {
  const s = input.trim();
  return VIDEO_ID.test(s) ? s : (VIDEO_LINK.exec(s.slice(0, 5000))?.[1] ?? null); // cut, because looking through a huge text takes minutes
}

/** Builds the watch link for a video, optionally starting at a number of seconds. */
export function watchUrl(videoId: string, seconds?: number): string {
  const t = seconds === undefined ? '' : `&t=${Math.max(0, Math.floor(seconds))}s`;
  return `https://www.youtube.com/watch?v=${videoId}${t}`;
}
