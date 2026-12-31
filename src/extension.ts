import * as vscode from 'vscode';
import { Controller } from './controller';

let controller: Controller | undefined;

/**
 * Registers the Learn to Code commands, the status bar button and the Activity Bar view that open Home, and opens Home
 * at startup in the development window (or always, with the learnToCode.openHomeOnStartup setting).
 */
export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Learn to Code!');
  const app = new Controller(context, output);
  controller = app;
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.text = '$(mortar-board) Learn to Code!';
  status.tooltip = 'Open Learn to Code! Build a lesson from a coding tutorial, or continue one';
  status.command = 'learnToCode.newLesson';
  status.show();
  // The Activity Bar icon: opening its view brings back the panel (or Home, if the panel was closed).
  const view = vscode.window.createTreeView('learnToCode.home', { treeDataProvider: { getChildren: () => [], getTreeItem: (item: vscode.TreeItem) => item } });
  context.subscriptions.push(
    output,
    status,
    view,
    view.onDidChangeVisibility((e) => e.visible && void app.revealOrOpenHome()),
    vscode.commands.registerCommand('learnToCode.newLesson', () => app.openHome()),
    vscode.commands.registerCommand('learnToCode.openLessonFile', () => app.openLesson()),
    vscode.commands.registerCommand('learnToCode.openVideoFile', () => app.openVideoFile()),
    vscode.commands.registerCommand('learnToCode.changeTheme', () => app.changeTheme()),
  );
  const onStartup = context.extensionMode === vscode.ExtensionMode.Development || vscode.workspace.getConfiguration('learnToCode').get<boolean>('openHomeOnStartup');
  if (onStartup || view.visible) void openAtStartup(app);
}

/** Opens Home when VS Code starts, except in a window showing a lesson's project folder (opened with Open folder). */
async function openAtStartup(app: Controller): Promise<void> {
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const lesson = vscode.Uri.joinPath(folder.uri, '.learn-to-code', 'lesson.json');
    if (await vscode.workspace.fs.stat(lesson).then(() => true, () => false)) return;
  }
  await app.revealOrOpenHome();
}

/** Stops a lesson that is still being built, and lets VS Code wait for progress that is still being saved. */
export function deactivate(): Promise<void> | undefined {
  return controller?.dispose();
}
