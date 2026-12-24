import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { spawn } from 'child_process';
import { requirePro, isProLicensed } from '../license/gumroad';
import { t } from '../i18n';
import {
  TsBuilder,
  normalizeBuilder,
  loadEsbuild,
  buildWithEsbuild,
  BuildProblem,
} from './esbuildBuilder';

const BUILD_DEBOUNCE_MS = 500;
const STATE_KEY = 'rmmz.tsBuildEnabled';
const CONFIG_SECTION = 'rmmz.typescript';

let enabled = false;
let extensionContext: vscode.ExtensionContext | null = null;
let fileWatcher: vscode.FileSystemWatcher | null = null;
let fileWatchers: vscode.FileSystemWatcher[] = [];
let statusBarItem: vscode.StatusBarItem | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let diagnosticCollection: vscode.DiagnosticCollection | null = null;
let typeCheckCollection: vscode.DiagnosticCollection | null = null;
let lastState: BuildState = 'off';
let buildRunning = false;
let buildQueued = false;

type BuildState = 'off' | 'watching' | 'building' | 'ok' | 'error';

/** Builder selected in settings (`rmmz.typescript.builder`). */
export function getBuilder(): TsBuilder {
  return normalizeBuilder(vscode.workspace.getConfiguration(CONFIG_SECTION).get('builder'));
}

function updateStatusBar(state: BuildState): void {
  if (!statusBarItem) return;
  lastState = state;
  const builder = getBuilder();
  switch (state) {
    case 'off':
      statusBarItem.text = t('typescript.buildOff', builder);
      statusBarItem.tooltip = t('typescript.buildOffTooltip');
      statusBarItem.backgroundColor = undefined;
      break;
    case 'watching':
      statusBarItem.text = t('typescript.buildWatching', builder);
      statusBarItem.tooltip = t('typescript.buildWatchingTooltip');
      statusBarItem.backgroundColor = undefined;
      break;
    case 'building':
      statusBarItem.text = t('typescript.buildBuilding', builder);
      statusBarItem.tooltip = t('typescript.buildBuildingTooltip');
      statusBarItem.backgroundColor = undefined;
      break;
    case 'ok':
      statusBarItem.text = t('typescript.buildOk', builder);
      statusBarItem.tooltip = t('typescript.buildOkTooltip');
      statusBarItem.backgroundColor = undefined;
      break;
    case 'error':
      statusBarItem.text = t('typescript.buildError', builder);
      statusBarItem.tooltip = t('typescript.buildErrorTooltip');
      statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
      break;
  }
  if (builder === 'esbuild') {
    statusBarItem.tooltip = `${statusBarItem.tooltip}\n${t('typescript.esbuildNoTypeCheckTooltip')}`;
  }
  statusBarItem.show();
}

/**
 * Finds the tsc executable: project node_modules first, then npx fallback.
 */
function findTsc(root: string): { cmd: string; args: string[] } | null {
  // Check project-local tsc
  const localTsc = path.join(root, 'node_modules', '.bin', 'tsc');
  const localTscCmd = process.platform === 'win32' ? localTsc + '.cmd' : localTsc;
  if (fs.existsSync(localTscCmd)) {
    return { cmd: localTscCmd, args: [] };
  }
  if (fs.existsSync(localTsc)) {
    return { cmd: localTsc, args: [] };
  }

  // Fallback to npx
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return { cmd: npxCmd, args: ['tsc'] };
}

/**
 * Parses tsc output into VS Code diagnostics.
 */
function parseTscOutput(output: string, root: string): Map<string, vscode.Diagnostic[]> {
  const diagnostics = new Map<string, vscode.Diagnostic[]>();
  // tsc output format: path(line,col): error TSxxxx: message
  const regex = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/gm;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(output)) !== null) {
    const [, filePath, lineStr, colStr, severity, code, message] = match;
    const absPath = path.isAbsolute(filePath) ? filePath : path.join(root, filePath);
    const line = parseInt(lineStr, 10) - 1;
    const col = parseInt(colStr, 10) - 1;

    const diag = new vscode.Diagnostic(
      new vscode.Range(line, col, line, col + 1),
      `${code}: ${message}`,
      severity === 'error'
        ? vscode.DiagnosticSeverity.Error
        : vscode.DiagnosticSeverity.Warning
    );
    diag.source = 'tsc';

    const uri = vscode.Uri.file(absPath).toString();
    if (!diagnostics.has(uri)) {
      diagnostics.set(uri, []);
    }
    diagnostics.get(uri)!.push(diag);
  }

  return diagnostics;
}

interface TscRunResult {
  code: number | null;
  output: string;
  spawnError?: Error;
}

/** Runs tsc against the project's tsconfig.json with optional extra args. */
function runTsc(root: string, tsconfigPath: string, extraArgs: string[]): Promise<TscRunResult> {
  return new Promise((resolve) => {
    const tsc = findTsc(root);
    if (!tsc) {
      resolve({ code: null, output: '', spawnError: new Error('ENOENT') });
      return;
    }
    const allArgs = [...tsc.args, '--project', tsconfigPath, ...extraArgs];
    const proc = spawn(tsc.cmd, allArgs, {
      cwd: root,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (data: Buffer) => { stdout += data.toString(); });
    proc.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });
    proc.on('close', (code) => resolve({ code, output: stdout + stderr }));
    proc.on('error', (err) => resolve({ code: null, output: stdout + stderr, spawnError: err }));
  });
}

function applyTscDiagnostics(collection: vscode.DiagnosticCollection, output: string, root: string): number {
  let count = 0;
  const parsed = parseTscOutput(output, root);
  for (const [uriStr, diags] of parsed) {
    collection.set(vscode.Uri.parse(uriStr), diags);
    count += diags.filter((d) => d.severity === vscode.DiagnosticSeverity.Error).length;
  }
  return count;
}

async function runTscBuild(root: string, tsconfigPath: string): Promise<void> {
  const r = await runTsc(root, tsconfigPath, []);
  if (!diagnosticCollection) return;
  diagnosticCollection.clear();
  if (r.spawnError) {
    updateStatusBar('error');
    if (r.spawnError.message.includes('ENOENT')) {
      vscode.window.showErrorMessage(t('typescript.tscNotFound'));
    }
    return;
  }
  if (r.code === 0) {
    updateStatusBar('ok');
  } else {
    updateStatusBar('error');
    applyTscDiagnostics(diagnosticCollection, r.output, root);
  }
}

function problemsToDiagnostics(problems: BuildProblem[]): Map<string, vscode.Diagnostic[]> {
  const map = new Map<string, vscode.Diagnostic[]>();
  for (const p of problems) {
    const line = Math.max(0, p.line - 1);
    const diag = new vscode.Diagnostic(
      new vscode.Range(line, p.column, line, p.column + p.length),
      p.text,
      p.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning
    );
    diag.source = 'esbuild';
    const key = vscode.Uri.file(p.file).toString();
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(diag);
  }
  return map;
}

async function runEsbuildBuild(root: string, tsconfigPath: string): Promise<void> {
  let result;
  try {
    const { api } = loadEsbuild(root);
    result = await buildWithEsbuild(root, tsconfigPath, api);
  } catch (e) {
    if (diagnosticCollection) diagnosticCollection.clear();
    updateStatusBar('error');
    vscode.window.showErrorMessage(t('typescript.esbuildFailed', (e as Error).message ?? String(e)));
    return;
  }
  if (!diagnosticCollection) return;
  diagnosticCollection.clear();
  for (const [uriStr, diags] of problemsToDiagnostics(result.problems)) {
    diagnosticCollection.set(vscode.Uri.parse(uriStr), diags);
  }
  updateStatusBar(result.problems.some((p) => p.severity === 'error') ? 'error' : 'ok');
}

function getProject(): { root: string; tsconfigPath: string } | null {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders) return null;
  const root = folders[0].uri.fsPath;
  const tsconfigPath = path.join(root, 'tsconfig.json');
  if (!fs.existsSync(tsconfigPath)) return null;
  return { root, tsconfigPath };
}

function runBuild(): void {
  if (buildRunning) {
    // Coalesce saves that arrive while a build is running into one rebuild.
    buildQueued = true;
    return;
  }
  const project = getProject();
  if (!project) return;

  updateStatusBar('building');
  buildRunning = true;
  const builder = getBuilder();
  const p = builder === 'esbuild'
    ? runEsbuildBuild(project.root, project.tsconfigPath)
    : runTscBuild(project.root, project.tsconfigPath);
  p.finally(() => {
    buildRunning = false;
    if (buildQueued && enabled) {
      buildQueued = false;
      runBuild();
    }
  });
}

/** One-off type check with `tsc --noEmit` (useful while esbuild is the builder). */
async function runTypeCheck(): Promise<void> {
  const project = getProject();
  if (!project) {
    vscode.window.showWarningMessage(t('typescript.noTsconfig'));
    return;
  }
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: t('typescript.typeCheckRunning') },
    async () => {
      const r = await runTsc(project.root, project.tsconfigPath, ['--noEmit']);
      if (!typeCheckCollection) return;
      typeCheckCollection.clear();
      if (r.spawnError) {
        vscode.window.showErrorMessage(t('typescript.tscNotFound'));
        return;
      }
      if (r.code === 0) {
        vscode.window.showInformationMessage(t('typescript.typeCheckOk'));
      } else {
        const errors = applyTscDiagnostics(typeCheckCollection, r.output, project.root);
        vscode.window.showWarningMessage(t('typescript.typeCheckFailed', errors));
      }
    }
  );
}

function startWatching(): void {
  if (fileWatcher) return;

  const folders = vscode.workspace.workspaceFolders;
  if (!folders) return;

  const pluginWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(folders[0], 'ts/plugins/**/*.ts')
  );
  const typingsWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(folders[0], 'ts/typings/**/*.d.ts')
  );

  const onFileSaved = () => {
    if (!enabled) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => runBuild(), BUILD_DEBOUNCE_MS);
  };

  const onFileDeleted = (uri: vscode.Uri) => {
    if (!enabled) return;
    // Clean up corresponding .js and .js.map when a .ts file is deleted.
    // tsconfig maps ts/plugins/X.ts → js/plugins/X.js (rootDir: ts, outDir: js).
    const root = folders[0].uri.fsPath;
    const rel = path.relative(path.join(root, 'ts'), uri.fsPath);
    if (rel.startsWith('..')) return; // safety: file is outside ts/
    const jsPath = path.join(root, 'js', rel.replace(/\.ts$/, '.js'));
    const mapPath = jsPath + '.map';
    // To the trash: the .js can be a plugin the user wrote, with the same name.
    for (const file of [jsPath, mapPath]) {
      if (fs.existsSync(file)) {
        vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true })
          .then(undefined, () => { /* no trash here: leave the file */ });
      }
    }
    onFileSaved();
  };

  pluginWatcher.onDidChange(onFileSaved);
  pluginWatcher.onDidCreate(onFileSaved);
  pluginWatcher.onDidDelete(onFileDeleted);
  typingsWatcher.onDidChange(onFileSaved);
  typingsWatcher.onDidCreate(onFileSaved);
  typingsWatcher.onDidDelete(onFileSaved);

  fileWatcher = pluginWatcher;
  fileWatchers = [pluginWatcher, typingsWatcher];
}

function stopWatching(): void {
  for (const w of fileWatchers) {
    w.dispose();
  }
  fileWatcher = null;
  fileWatchers = [];
  if (diagnosticCollection) {
    diagnosticCollection.clear();
  }
}

export function activate(context: vscode.ExtensionContext): void {
  extensionContext = context;
  diagnosticCollection = vscode.languages.createDiagnosticCollection('rmmz-tsc');
  context.subscriptions.push(diagnosticCollection);
  typeCheckCollection = vscode.languages.createDiagnosticCollection('rmmz-typecheck');
  context.subscriptions.push(typeCheckCollection);

  // Status bar item
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 49);
  statusBarItem.command = 'rmmz.toggleTypeScriptBuild';
  context.subscriptions.push(statusBarItem);

  updateStatusBar('off');

  // Toggle command
  context.subscriptions.push(
    vscode.commands.registerCommand('rmmz.toggleTypeScriptBuild', () => {
      if (!requirePro('TypeScript Auto-Build')) return;
      enabled = !enabled;
      context.globalState.update(STATE_KEY, enabled);
      if (enabled) {
        startWatching();
        updateStatusBar('watching');
        // Run an initial build
        runBuild();
        vscode.window.showInformationMessage(t('typescript.buildEnabled'));
      } else {
        stopWatching();
        updateStatusBar('off');
        vscode.window.showInformationMessage(t('typescript.buildDisabled'));
      }
    })
  );

  // One-off type check (tsc --noEmit)
  context.subscriptions.push(
    vscode.commands.registerCommand('rmmz.typeCheckTypeScript', async () => {
      if (!requirePro('TypeScript Type Check')) return;
      await runTypeCheck();
    })
  );

  // Builder setting changes: refresh status bar and rebuild with the new builder
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration(`${CONFIG_SECTION}.builder`)) return;
      updateStatusBar(lastState);
      if (enabled) runBuild();
    })
  );

  // Cleanup
  context.subscriptions.push({
    dispose() {
      stopWatching();
      if (debounceTimer) clearTimeout(debounceTimer);
    },
  });
}

/**
 * Restores the persisted auto-build state.
 * Must be called AFTER license initialization so isProLicensed() works.
 */
export function restoreState(): void {
  if (!extensionContext) return;
  const wasEnabled = extensionContext.globalState.get<boolean>(STATE_KEY, false);
  if (wasEnabled && isProLicensed()) {
    enabled = true;
    startWatching();
    updateStatusBar('watching');
    runBuild();
  }
}
