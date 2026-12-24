import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { requirePro } from '../license/gumroad';
import { parseJsonc, setJsonc } from '../util/jsonc';
import { addTag, changeTags, findTags, NoteTag, TagChange, TagKind } from './note';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Supported data file types and their filenames. */
const DATA_TYPES: Record<string, string> = {
  Actors: 'Actors.json',
  Classes: 'Classes.json',
  Skills: 'Skills.json',
  Items: 'Items.json',
  Weapons: 'Weapons.json',
  Armors: 'Armors.json',
  Enemies: 'Enemies.json',
  States: 'States.json',
  Tilesets: 'Tilesets.json',
};

// ---------------------------------------------------------------------------
// Data file I/O
// ---------------------------------------------------------------------------

function resolveDataDir(): string | undefined {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders) return undefined;

  for (const folder of folders) {
    const candidate = path.join(folder.uri.fsPath, 'data');
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

function loadDataFile(dataDir: string, dataType: string): unknown[] | undefined {
  const filename = DATA_TYPES[dataType];
  if (!filename) return undefined;
  const filePath = path.join(dataDir, filename);
  if (!fs.existsSync(filePath)) return undefined;

  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/** The note of an entry in the file as it is now, and where it stands in the list. */
function readNote(dataDir: string, dataType: string, id: number): { file: string; text: string; index: number; note: string } | undefined {
  const file = path.join(dataDir, DATA_TYPES[dataType]);
  const text = fs.readFileSync(file, 'utf-8');
  const data = JSON.parse(text.replace(/^\ufeff/, '')) as ({ id?: number; note?: unknown } | null)[];
  const index = data.findIndex(e => e && typeof e === 'object' && e.id === id);
  if (index < 0) return undefined;
  const note = data[index]!.note;
  return { file, text, index, note: typeof note === 'string' ? note : '' };
}

// ---------------------------------------------------------------------------
// HTML rendering
// ---------------------------------------------------------------------------

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderWebviewHtml(
  dataTypes: string[],
  entries: { id: number; name: string }[],
  selectedType: string,
  selectedId: number,
  tags: NoteTag[],
  nonce: string
): string {
  const typeOptions = dataTypes.map(t =>
    `<option value="${escapeHtml(t)}"${t === selectedType ? ' selected' : ''}>${escapeHtml(t)}</option>`
  ).join('');

  const entryOptions = entries.map(e =>
    `<option value="${e.id}"${e.id === selectedId ? ' selected' : ''}>${escapeHtml(e.name)} (#${e.id})</option>`
  ).join('');

  const tagsHtml = tags.map((tag, idx) => {
    switch (tag.kind) {
      case 'simple':
        return `<div class="tag-row">
          <label class="tag-label">
            <input type="checkbox" checked data-idx="${idx}" data-kind="simple" />
            &lt;${escapeHtml(tag.name)}&gt;
          </label>
          <button class="remove-btn" data-idx="${idx}" title="Remove">&times;</button>
        </div>`;
      case 'keyvalue':
        return `<div class="tag-row">
          <span class="tag-name">&lt;${escapeHtml(tag.name)}:</span>
          <input type="text" class="tag-input" value="${escapeHtml(tag.value)}" data-idx="${idx}" data-kind="keyvalue" />
          <span class="tag-name">&gt;</span>
          <button class="remove-btn" data-idx="${idx}" title="Remove">&times;</button>
        </div>`;
      case 'block':
        return `<div class="tag-row tag-block">
          <span class="tag-name">&lt;${escapeHtml(tag.name)}&gt;</span>
          <button class="remove-btn" data-idx="${idx}" title="Remove">&times;</button>
          <textarea class="tag-textarea" data-idx="${idx}" data-kind="block" rows="4">\n${escapeHtml(tag.value)}</textarea>
          <span class="tag-name">&lt;/${escapeHtml(tag.name)}&gt;</span>
        </div>`;
      default:
        return '';
    }
  }).join('');

  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    background: #1e1e2e;
    color: #cdd6f4;
    padding: 20px;
    line-height: 1.5;
  }
  .header {
    border-bottom: 2px solid #89b4fa;
    padding-bottom: 12px;
    margin-bottom: 20px;
  }
  .header h1 {
    font-size: 20px;
    color: #89b4fa;
    font-weight: 600;
  }
  .selector-row {
    display: flex;
    gap: 12px;
    margin-bottom: 16px;
    align-items: center;
  }
  select, input[type="text"] {
    background: #313244;
    color: #cdd6f4;
    border: 1px solid #45475a;
    border-radius: 4px;
    padding: 6px 10px;
    font-size: 13px;
    font-family: inherit;
  }
  select:focus, input:focus, textarea:focus {
    outline: none;
    border-color: #89b4fa;
  }
  .section-title {
    font-size: 14px;
    font-weight: 600;
    color: #89b4fa;
    margin: 16px 0 8px 0;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }
  .tag-row {
    background: #313244;
    border: 1px solid #45475a;
    border-radius: 4px;
    padding: 8px 12px;
    margin-bottom: 6px;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .tag-block {
    flex-direction: column;
    align-items: flex-start;
  }
  .tag-block .tag-name { margin-bottom: 4px; }
  .tag-label {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    color: #f5c2e7;
    cursor: pointer;
  }
  .tag-name {
    color: #f5c2e7;
    font-weight: 500;
  }
  .tag-input {
    flex: 1;
    min-width: 120px;
  }
  .tag-textarea {
    width: 100%;
    background: #1e1e2e;
    color: #cdd6f4;
    border: 1px solid #45475a;
    border-radius: 4px;
    padding: 8px;
    font-family: 'Consolas', 'Courier New', monospace;
    font-size: 12px;
    resize: vertical;
  }
  .remove-btn {
    background: none;
    border: none;
    color: #f38ba8;
    cursor: pointer;
    font-size: 18px;
    padding: 0 4px;
    line-height: 1;
  }
  .remove-btn:hover { color: #eba0ac; }
  .button-row {
    display: flex;
    gap: 10px;
    margin-top: 16px;
  }
  button.primary {
    background: #89b4fa;
    color: #1e1e2e;
    border: none;
    border-radius: 4px;
    padding: 8px 20px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  button.primary:hover { background: #74c7ec; }
  button.secondary {
    background: #45475a;
    color: #cdd6f4;
    border: none;
    border-radius: 4px;
    padding: 8px 20px;
    font-size: 13px;
    cursor: pointer;
  }
  button.secondary:hover { background: #585b70; }
  .empty {
    color: #6c7086;
    font-style: italic;
    padding: 20px;
    text-align: center;
  }
  .add-row {
    display: flex;
    gap: 8px;
    margin-top: 12px;
    align-items: center;
  }
  .add-row select {
    width: 100px;
  }
</style>
</head>
<body>
  <div class="header">
    <h1>Note Tag Editor</h1>
  </div>

  <div class="selector-row">
    <label>Data Type:</label>
    <select id="dataType">${typeOptions}</select>
    <label>Entry:</label>
    <select id="entry">${entryOptions}</select>
    <button class="secondary" id="loadBtn">Load</button>
  </div>

  <div class="section-title">Note Tags</div>
  <div id="tagsContainer">
    ${tags.length > 0 ? tagsHtml : '<div class="empty">No note tags on this entry</div>'}
  </div>

  <div class="add-row">
    <select id="newTagKind">
      <option value="simple">Simple</option>
      <option value="keyvalue">Key:Value</option>
      <option value="block">Block</option>
    </select>
    <input type="text" id="newTagName" placeholder="Tag name" />
    <button class="secondary" id="addBtn">Add Tag</button>
  </div>

  <div class="button-row">
    <button class="primary" id="saveBtn">Save</button>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();

    document.getElementById('loadBtn').addEventListener('click', () => {
      vscode.postMessage({
        type: 'load',
        dataType: document.getElementById('dataType').value,
        entryId: parseInt(document.getElementById('entry').value, 10)
      });
    });

    document.getElementById('dataType').addEventListener('change', () => {
      vscode.postMessage({
        type: 'changeType',
        dataType: document.getElementById('dataType').value
      });
    });

    document.getElementById('addBtn').addEventListener('click', () => {
      const name = document.getElementById('newTagName').value.trim();
      if (!name) return;
      const kind = document.getElementById('newTagKind').value;
      vscode.postMessage({ type: 'addTag', kind, name, tags: collectTags() });
      document.getElementById('newTagName').value = '';
    });

    document.getElementById('saveBtn').addEventListener('click', () => {
      const tags = collectTags();
      vscode.postMessage({ type: 'save', tags });
    });

    // Delegate remove button clicks
    document.getElementById('tagsContainer').addEventListener('click', (e) => {
      if (e.target.classList.contains('remove-btn')) {
        const idx = parseInt(e.target.dataset.idx, 10);
        vscode.postMessage({ type: 'removeTag', idx, tags: collectTags() });
      }
    });

    function collectTags() {
      const tags = [];
      const container = document.getElementById('tagsContainer');

      container.querySelectorAll('input[type="checkbox"]').forEach(cb => {
        tags.push({ idx: parseInt(cb.dataset.idx, 10), removed: !cb.checked });
      });
      container.querySelectorAll('.tag-input, .tag-textarea').forEach(input => {
        tags.push({ idx: parseInt(input.dataset.idx, 10), value: input.value });
      });

      return tags;
    }
  </script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Webview management
// ---------------------------------------------------------------------------

let currentPanel: vscode.WebviewPanel | undefined;
let currentDataType = 'Actors';
let currentEntryId = 1;
/** The note as it was read from the file, and as it is in the editor. */
let loadedNote = '';
let currentNote = '';
let currentDataDir: string | undefined;

function getNonce(): string {
  let text = '';
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

function getEntries(dataDir: string, dataType: string): { id: number; name: string }[] {
  const data = loadDataFile(dataDir, dataType);
  if (!data) return [];

  const entries: { id: number; name: string }[] = [];
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const id = typeof e.id === 'number' ? e.id : 0;
    const name = typeof e.name === 'string' ? e.name : `#${id}`;
    if (id > 0) entries.push({ id, name });
  }
  return entries;
}

function updatePanel(): void {
  if (!currentPanel || !currentDataDir) return;

  const dataTypes = Object.keys(DATA_TYPES);
  const entries = getEntries(currentDataDir, currentDataType);
  const nonce = getNonce();

  currentPanel.webview.html = renderWebviewHtml(
    dataTypes, entries, currentDataType, currentEntryId, findTags(currentNote), nonce
  );
}

function loadEntry(): void {
  if (!currentDataDir) return;
  try {
    loadedNote = readNote(currentDataDir, currentDataType, currentEntryId)?.note ?? '';
  } catch {
    loadedNote = '';
  }
  currentNote = loadedNote;
  updatePanel();
}

function saveEntry(): void {
  if (!currentDataDir) return;
  const name = `${currentDataType} #${currentEntryId}`;

  try {
    const now = readNote(currentDataDir, currentDataType, currentEntryId);
    if (!now) {
      vscode.window.showErrorMessage(`${name} is not in the data file any more. Nothing was saved.`);
      return;
    }
    if (now.note !== loadedNote) {
      vscode.window.showErrorMessage(`The note of ${name} was changed in another program. Nothing was saved. Press Load to read it again.`);
      return;
    }
    if (vscode.workspace.textDocuments?.some(d => d.isDirty && path.relative(d.uri.fsPath, now.file) === '')) {
      vscode.window.showErrorMessage(`${path.basename(now.file)} is open with unsaved changes. Save or close it first.`);
      return;
    }
    if (currentNote === loadedNote) {
      vscode.window.showInformationMessage(`No changes in the note of ${name}.`);
      return;
    }

    // Replace only this note: the file keeps the layout RPG Maker gave it.
    const text = setJsonc(now.text, [now.index, 'note'], currentNote);
    if ((parseJsonc(text) as { note?: string }[])[now.index].note !== currentNote) throw new Error('unexpected result');
    fs.writeFileSync(now.file, text, 'utf-8');
    loadedNote = currentNote;
    updatePanel();
    vscode.window.showInformationMessage(`Saved note tags for ${name}.`);
  } catch (e) {
    vscode.window.showErrorMessage(`Failed to save ${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Take over what was typed in the editor. */
function applyChanges(tags: unknown, removed?: number): void {
  const changes = (Array.isArray(tags) ? tags : []) as TagChange[];
  currentNote = changeTags(currentNote, removed === undefined
    ? changes
    : [...changes.filter(c => c.idx !== removed), { idx: removed, removed: true }]);
}

function showNoteTagEditor(): void {
  if (!requirePro('Note Tag Editor')) return;
  currentDataDir = resolveDataDir();
  if (!currentDataDir) {
    vscode.window.showErrorMessage('No data/ directory found in workspace.');
    return;
  }

  if (currentPanel) {
    currentPanel.reveal(vscode.ViewColumn.Active);
    return;
  }

  currentPanel = vscode.window.createWebviewPanel(
    'rmmzNoteTagEditor',
    'RMMZ Note Tag Editor',
    vscode.ViewColumn.Active,
    { enableScripts: true }
  );

  currentPanel.onDidDispose(() => {
    currentPanel = undefined;
  });

  currentPanel.webview.onDidReceiveMessage((msg: Record<string, unknown>) => {
    switch (msg.type) {
      case 'load':
        currentDataType = String(msg.dataType);
        currentEntryId = typeof msg.entryId === 'number' ? msg.entryId : 1;
        loadEntry();
        break;
      case 'changeType':
        currentDataType = String(msg.dataType);
        currentEntryId = 1;
        loadEntry();
        break;
      case 'addTag':
        applyChanges(msg.tags);
        currentNote = addTag(currentNote, String(msg.kind) as TagKind, String(msg.name).replace(/[<>:/\r\n]/g, ''));
        updatePanel();
        break;
      case 'removeTag':
        if (typeof msg.idx === 'number') {
          applyChanges(msg.tags, msg.idx);
          updatePanel();
        }
        break;
      case 'save':
        applyChanges(msg.tags);
        saveEntry();
        break;
    }
  });

  loadEntry();
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------

/**
 * Registers the `rmmz.editNoteTags` command.
 * Call from the main `activate` function.
 */
export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('rmmz.editNoteTags', showNoteTagEditor)
  );
}
