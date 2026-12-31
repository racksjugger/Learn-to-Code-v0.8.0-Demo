import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { FromWebview, Theme, ToWebview } from '../shared/messages';

type Handlers = { onMessage: (m: FromWebview) => void; onDispose: () => void };

/** The single webview panel that holds every screen: home, building, intro, lesson and complete. */
export class LessonPanel {
  private static current: LessonPanel | undefined;
  private ready = false;
  private queue: ToWebview[] = [];

  /** Shows the panel, creating it (in `theme`) if needed, and routes its messages to `handlers`. */
  static show(extensionUri: vscode.Uri, theme: Theme, handlers: Handlers): LessonPanel {
    if (LessonPanel.current) {
      LessonPanel.current.handlers = handlers;
      LessonPanel.current.panel.reveal();
      return LessonPanel.current;
    }
    const panel = vscode.window.createWebviewPanel('learnToCode.lesson', 'Learn to Code!', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true, // keeps the learner's typing when they switch tabs
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
    });
    panel.iconPath = vscode.Uri.joinPath(extensionUri, 'resources', 'icon.png');
    LessonPanel.current = new LessonPanel(panel, extensionUri, theme, handlers);
    return LessonPanel.current;
  }

  /** Returns the open panel, if there is one. */
  static get open(): LessonPanel | undefined {
    return LessonPanel.current;
  }

  /** Loads the webview HTML and wires up messages and disposal. */
  private constructor(
    private readonly panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    theme: Theme,
    private handlers: Handlers,
  ) {
    panel.webview.html = webviewHtml(panel.webview, extensionUri, theme);
    // "ready" comes again when the webview is loaded again (Reload Webviews, or the tab moved to another window).
    panel.webview.onDidReceiveMessage((m: FromWebview) => {
      if (m?.type === 'ready') {
        this.ready = true;
        for (const queued of this.queue.splice(0)) void panel.webview.postMessage(queued);
      }
      this.handlers.onMessage(m);
    });
    panel.onDidDispose(() => {
      LessonPanel.current = undefined;
      this.handlers.onDispose();
    });
  }

  /** Sends a message to the webview, queuing it until the webview has loaded. */
  post(message: ToWebview): void {
    if (this.ready) void this.panel.webview.postMessage(message);
    else this.queue.push(message);
  }

  /** Sets the panel's tab title. */
  setTitle(title: string): void {
    this.panel.title = title;
  }
}

/** Builds the webview page with a strict Content Security Policy and a fresh nonce. */
function webviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri, theme: Theme): string {
  const nonce = randomBytes(16).toString('hex');
  const media = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', file));
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `font-src ${webview.cspSource}`,
    `style-src ${webview.cspSource} 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${media('webview.css')}">
  <title>Learn to Code!</title>
</head>
<body>
  <div id="root" data-nonce="${nonce}"></div>
  <script nonce="${nonce}" src="${media('webview.js')}"></script>
</body>
</html>`;
}
