import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { t } from '../i18n';
import { addJsoncItems, parseJsonc, setJsonc } from '../util/jsonc';

const CHROMIUM_ARGS = '--remote-debugging-port=9222';

/** Suppress watcher restore after intentional removal (prepareRelease). */
let suppressRestoreUntil = 0;

/**
 * Returns the platform-specific NW.js candidate paths from the RMMZ install folder.
 * Multiple candidates are returned for macOS because the binary name inside
 * Game.app varies across environments.
 * Exported for testing; pass `platform` to override `process.platform`.
 */
export function getNwjsPath(
  platform?: string
): { candidates: string[]; display: string } {
  const p = platform ?? process.platform;
  if (p === 'darwin') {
    return {
      candidates: [
        path.join('nwjs-osx-test', 'Game.app', 'Contents', 'MacOS', 'nwjs'),
        path.join('nwjs-osx-test', 'Game.app', 'Contents', 'MacOS', 'Game'),
      ],
      display: 'nwjs-osx-test/Game.app',
    };
  }
  const winPath = path.join('nwjs-win', 'nw.exe');
  return { candidates: [winPath], display: 'nwjs-win/nw.exe' };
}

/**
 * Resolves the NW.js executable path from the configured RMMZ install path.
 * If not configured, prompts the user to select the folder.
 * Returns the executable path or undefined if cancelled.
 */
async function resolveNwExePath(): Promise<string | undefined> {
  const config = vscode.workspace.getConfiguration('rmmz');
  let installPath: string = config.get('rmmzInstallPath', '');
  const nwjs = getNwjsPath();

  if (installPath) {
    for (const candidate of nwjs.candidates) {
      const nwExe = path.join(installPath, candidate);
      if (fs.existsSync(nwExe)) {
        return nwExe;
      }
    }
    // Configured path is invalid — fall through to prompt
    vscode.window.showWarningMessage(t('debugger.nwExeNotFound', installPath, nwjs.display));
  }

  // Ask user to select the RMMZ install folder
  const selected = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: t('debugger.selectInstallFolder'),
    title: t('debugger.selectInstallFolderTitle', nwjs.display),
  });

  if (!selected || selected.length === 0) {
    return undefined;
  }

  const selectedPath = selected[0].fsPath;
  let foundExe: string | undefined;
  for (const candidate of nwjs.candidates) {
    const nwExe = path.join(selectedPath, candidate);
    if (fs.existsSync(nwExe)) {
      foundExe = nwExe;
      break;
    }
  }

  if (!foundExe) {
    vscode.window.showErrorMessage(t('debugger.nwExeNotFoundSelected', selectedPath, nwjs.display));
    return undefined;
  }

  // Save the path to settings
  await config.update('rmmzInstallPath', selectedPath, vscode.ConfigurationTarget.Global);
  return foundExe;
}

/**
 * Generates launch.json for NW.js debugger attachment.
 */
export async function setupDebugger(workspaceFolder: vscode.WorkspaceFolder): Promise<void> {
  const root = workspaceFolder.uri.fsPath;
  const vscodeDir = path.join(root, '.vscode');
  const launchPath = path.join(vscodeDir, 'launch.json');

  // Ensure .vscode directory exists
  if (!fs.existsSync(vscodeDir)) {
    fs.mkdirSync(vscodeDir, { recursive: true });
  }

  // Resolve the nw.exe path
  const nwExePath = await resolveNwExePath();
  if (!nwExePath) {
    return;
  }

  // Read an existing launch.json. It may have comments; when it cannot be read, leave it alone.
  let launchText = '';
  let existing: { configurations?: { type?: string; request?: string; name?: string }[] } = {};
  if (fs.existsSync(launchPath)) {
    launchText = fs.readFileSync(launchPath, 'utf-8');
    try {
      if (launchText.trim() !== '') existing = parseJsonc(launchText) as typeof existing;
    } catch (e) {
      vscode.window.showErrorMessage(t('debugger.unreadable', e instanceof Error ? e.message : String(e)));
      return;
    }
    const at = (Array.isArray(existing.configurations) ? existing.configurations : []).findIndex(
      c => (c.type === 'chrome' || c.type === 'nwjs') && c.request === 'launch' && c.name?.includes('RMMZ')
    );
    if (at >= 0) {
      fs.writeFileSync(launchPath, setJsonc(launchText, ['configurations', at, 'runtimeExecutable'], nwExePath), 'utf-8');
      vscode.window.showInformationMessage(t('debugger.updated'));
      ensureChromiumArgs(root);
      return;
    }
  }

  const launchConfig = {
    version: '0.2.0',
    configurations: [
      {
        type: 'chrome',
        request: 'launch',
        name: 'RMMZ Testplay (Debug)',
        runtimeExecutable: nwExePath,
        runtimeArgs: [
          '.',
          `--${CHROMIUM_ARGS.replace('--', '')}`,
        ],
        webRoot: '${workspaceFolder}',
        port: 9222,
        sourceMapPathOverrides: {
          'ts/plugins/*': '${workspaceFolder}/ts/plugins/*',
        },
      },
      {
        type: 'chrome',
        request: 'attach',
        name: 'Attach to RMMZ Testplay',
        port: 9222,
        webRoot: '${workspaceFolder}',
        sourceMapPathOverrides: {
          'ts/plugins/*': '${workspaceFolder}/ts/plugins/*',
        },
      },
    ],
  };

  // Add to an existing launch.json, and keep everything that is in it
  if (launchText.trim() !== '') {
    try {
      fs.writeFileSync(launchPath, addJsoncItems(launchText, 'configurations', launchConfig.configurations), 'utf-8');
    } catch (e) {
      vscode.window.showErrorMessage(t('debugger.unreadable', e instanceof Error ? e.message : String(e)));
      return;
    }
    vscode.window.showInformationMessage(t('debugger.addedToExisting'));
    ensureChromiumArgs(root);
    return;
  }

  fs.writeFileSync(launchPath, JSON.stringify(launchConfig, null, 2), 'utf-8');
  vscode.window.showInformationMessage(t('debugger.created'));
  ensureChromiumArgs(root);
}

/**
 * Ensures package.json has the chromium-args for remote debugging.
 */
function ensureChromiumArgs(root: string): void {
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) return;

  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));

    // MZ's package.json has chromium-args at the top level
    const currentArgs: string = pkg['chromium-args'] || '';
    if (!currentArgs.includes('remote-debugging-port')) {
      pkg['chromium-args'] = currentArgs
        ? `${currentArgs} ${CHROMIUM_ARGS}`
        : CHROMIUM_ARGS;
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf-8');
    }
  } catch {
    // Not a JSON file or can't parse
  }
}

/**
 * Removes chromium-args (remote-debugging-port) from package.json
 * to prepare the project for release/distribution.
 */
export async function prepareRelease(workspaceFolder: vscode.WorkspaceFolder): Promise<void> {
  const root = workspaceFolder.uri.fsPath;
  const pkgPath = path.join(root, 'package.json');

  if (!fs.existsSync(pkgPath)) {
    vscode.window.showWarningMessage(t('release.noPackageJson'));
    return;
  }

  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    const currentArgs: string = pkg['chromium-args'] || '';

    if (!currentArgs.includes('remote-debugging-port')) {
      vscode.window.showInformationMessage(t('release.alreadyClean'));
      return;
    }

    // Remove the remote-debugging-port arg
    const cleaned = currentArgs
      .replace(/--remote-debugging-port=\d+/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleaned) {
      pkg['chromium-args'] = cleaned;
    } else {
      delete pkg['chromium-args'];
    }

    suppressRestoreUntil = Date.now() + 3000; // suppress watcher for 3s
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf-8');
    vscode.window.showInformationMessage(t('release.done'));
  } catch {
    vscode.window.showErrorMessage(t('release.error'));
  }
}

/**
 * Watches the project's package.json and re-injects chromium-args
 * when RPG Maker MZ editor overwrites it.
 */
export function watchPackageJson(
  context: vscode.ExtensionContext,
  workspaceFolder: vscode.WorkspaceFolder
): void {
  const root = workspaceFolder.uri.fsPath;
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) return;

  // Only watch if we've previously set up debugging
  const launchPath = path.join(root, '.vscode', 'launch.json');
  if (!fs.existsSync(launchPath)) return;

  try {
    const launch = parseJsonc(fs.readFileSync(launchPath, 'utf-8')) as { configurations?: { type?: string; name?: string }[] };
    const hasNwjs = launch.configurations?.some(
      (c: { type?: string; name?: string }) =>
        (c.type === 'chrome' || c.type === 'nwjs') && c.name?.includes('RMMZ')
    );
    if (!hasNwjs) return;
  } catch {
    return;
  }

  const watcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(workspaceFolder, 'package.json')
  );

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  const onPackageJsonChange = () => {
    // Debounce — MZ may write multiple times
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      if (Date.now() < suppressRestoreUntil) return;
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
        const currentArgs: string = pkg['chromium-args'] || '';
        if (!currentArgs.includes('remote-debugging-port')) {
          pkg['chromium-args'] = currentArgs
            ? `${currentArgs} ${CHROMIUM_ARGS}`
            : CHROMIUM_ARGS;
          fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf-8');
          vscode.window.showInformationMessage(
            t('debugger.restoredPort')
          );
        }
      } catch {
        // Ignore parse errors during write
      }
    }, 500);
  };

  watcher.onDidChange(onPackageJsonChange);
  watcher.onDidCreate(onPackageJsonChange);
  context.subscriptions.push(watcher);
}
