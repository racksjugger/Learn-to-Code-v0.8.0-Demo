// Live preview panel: shows the lesson's page as it is at the learner's step beside the lesson,
// refreshed after every step. The page runs in a sandboxed frame (previewHtml.ts): the panel can't read files, and the
// extension doesn't listen to it.
import * as vscode from 'vscode';
import type { Project } from '../shared/lesson';
import type { Theme } from '../shared/messages';
import { replay } from '../shared/replay';
import { mainHtmlFile } from '../shared/visible';
import type { Look } from './previewConsole';
import { previewHtml, readMedia } from './previewHtml';
import { projectFolder } from './projects';

/** The single preview panel, showing one project folder at a time. */
export class PreviewPanel {
  private static current: PreviewPanel | undefined;
  /** Called when the preview opens or closes, so the lesson's Show/Close preview button can follow it. */
  static onOpenChange: ((open: boolean) => void) | undefined;
  /** The picture on the preview's tab. */
  static icon: vscode.Uri | undefined;
  private static theme: Theme = 'dark';
  private version = 0;

  /** Opens (or reuses) the preview beside the lesson and shows the project at `upto` steps. */
  static async show(folder: string, project: Project, title: string, upto: number): Promise<void> {
    if (!mainHtmlFile(project.files)) return;
    const base = projectFolder(folder, project);
    if (!PreviewPanel.current || PreviewPanel.current.base !== base) {
      PreviewPanel.current?.panel.dispose();
      const panel = vscode.window.createWebviewPanel('learnToCode.preview', `Preview: ${title}`, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, {
        enableScripts: true,
        localResourceRoots: [],
      });
      panel.iconPath = PreviewPanel.icon;
      PreviewPanel.current = new PreviewPanel(panel, base);
      PreviewPanel.onOpenChange?.(true);
    }
    PreviewPanel.current.panel.title = `Preview: ${title}`;
    await PreviewPanel.current.render(project, upto);
  }

  /** Refreshes the preview if it's showing this folder. */
  static async refresh(folder: string, project: Project, upto: number): Promise<void> {
    const current = PreviewPanel.current;
    if (current && current.base === projectFolder(folder, project)) await current.render(project, upto);
  }

  /** True if the preview is open (for any project). */
  static get isOpen(): boolean {
    return !!PreviewPanel.current;
  }

  /** Closes the preview. */
  static close(): void {
    PreviewPanel.current?.panel.dispose();
  }

  /** Gives the Console strip the program's theme, without reloading the page. */
  static setTheme(theme: Theme): void {
    PreviewPanel.theme = theme;
    PreviewPanel.current?.sendLook();
  }

  /** The Console strip's colors: the theme's, or those of VS Code's own theme. */
  private static get look(): Look {
    if (PreviewPanel.theme !== 'vscode') return PreviewPanel.theme;
    const { Light, HighContrast, HighContrastLight } = vscode.ColorThemeKind;
    const { kind } = vscode.window.activeColorTheme;
    return kind === HighContrastLight ? 'contrastLight' : kind === HighContrast ? 'contrast' : kind === Light ? 'light' : 'dark';
  }

  /** Wraps a webview panel. */
  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly base: string,
  ) {
    const themes = vscode.window.onDidChangeActiveColorTheme(() => this.sendLook());
    panel.onDidChangeViewState(() => this.sendLook()); // shown again or moved, it starts with the look it was made with
    panel.onDidDispose(() => {
      themes.dispose();
      if (PreviewPanel.current !== this) return;
      PreviewPanel.current = undefined;
      PreviewPanel.onOpenChange?.(false);
    });
  }

  /** Sends the Console strip's colors to the page. */
  private sendLook(): void {
    void this.panel.webview.postMessage({ look: PreviewPanel.look });
  }

  /** Shows the project's page as it is after `upto` steps, with the pictures and sounds in its folder. */
  private async render(project: Project, upto: number): Promise<void> {
    const version = ++this.version;
    const code = Object.fromEntries([...replay(project.steps, upto)].map(([file, lines]) => [file, lines.join('\n')]));
    const media = await readMedia(this.base, code);
    if (version !== this.version || PreviewPanel.current !== this) return; // refreshed again, or closed, meanwhile
    this.panel.webview.html = previewHtml({ folder: this.base, file: mainHtmlFile(project.files)!, code, media, look: PreviewPanel.look, version });
  }
}
