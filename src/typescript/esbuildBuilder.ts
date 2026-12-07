/**
 * esbuild-based TypeScript builder (no type check).
 *
 * This module has no `vscode` dependency so it can be unit-tested directly.
 * It mirrors the layout tsc produces from the project's tsconfig.json
 * (rootDir → outDir, .ts → .js, optional .js.map), transforming each file
 * independently so that one broken file does not block the others.
 *
 * esbuild drops ordinary comments, but RPG Maker reads plugin parameters from
 * the `/*:` / `/*:ja` / `/*~struct~Name:` comment blocks, so those blocks are
 * extracted from the source and re-emitted at the top of the output.
 */
import * as path from 'path';
import * as fs from 'fs';

export type TsBuilder = 'tsc' | 'esbuild';

export const DEFAULT_BUILDER: TsBuilder = 'tsc';

/** Normalizes a raw setting value to a supported builder (falls back to tsc). */
export function normalizeBuilder(value: unknown): TsBuilder {
  return value === 'esbuild' ? 'esbuild' : DEFAULT_BUILDER;
}

// ── tsconfig reading ──

export interface TsconfigSubset {
  compilerOptions: {
    target?: string;
    outDir?: string;
    rootDir?: string;
    sourceMap?: boolean;
    inlineSourceMap?: boolean;
    inlineSources?: boolean;
    strict?: boolean;
    alwaysStrict?: boolean;
    noEmit?: boolean;
    useDefineForClassFields?: boolean;
    experimentalDecorators?: boolean;
  };
  include?: string[];
  exclude?: string[];
}

/** Parses JSON with comments and trailing commas (tsconfig style). */
export function parseJsonc(text: string): unknown {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') {
        if (text[j] === '\\') j++;
        j++;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
    } else {
      out += ch;
      i++;
    }
  }
  // Remove trailing commas before } or ]
  out = out.replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(out.replace(/^﻿/, ''));
}

/**
 * Reads tsconfig.json (following relative `extends` chains) and returns the
 * options relevant to emitting JavaScript.
 */
export function readTsconfig(tsconfigPath: string, depth = 0): TsconfigSubset {
  const raw = parseJsonc(fs.readFileSync(tsconfigPath, 'utf-8')) as {
    extends?: string;
    compilerOptions?: Record<string, unknown>;
    include?: string[];
    exclude?: string[];
  };
  const dir = path.dirname(tsconfigPath);
  let base: TsconfigSubset = { compilerOptions: {} };
  if (typeof raw.extends === 'string' && raw.extends.startsWith('.') && depth < 5) {
    let parentPath = path.resolve(dir, raw.extends);
    if (!parentPath.endsWith('.json')) parentPath += '.json';
    if (fs.existsSync(parentPath)) {
      base = readTsconfig(parentPath, depth + 1);
      // Paths in the parent are relative to the parent; rebase to this dir.
      const pdir = path.dirname(parentPath);
      for (const key of ['outDir', 'rootDir'] as const) {
        const v = base.compilerOptions[key];
        if (v) base.compilerOptions[key] = path.relative(dir, path.resolve(pdir, v)) || '.';
      }
    }
  }
  const co = (raw.compilerOptions ?? {}) as TsconfigSubset['compilerOptions'];
  return {
    compilerOptions: { ...base.compilerOptions, ...co },
    include: raw.include ?? base.include,
    exclude: raw.exclude ?? base.exclude,
  };
}

/** Maps a tsconfig `target` to an esbuild target. */
export function mapTarget(target: string | undefined): string {
  const t = (target ?? 'ES5').toLowerCase();
  if (t === 'es3') return 'es5';
  if (t === 'esnext' || t === 'latest') return 'esnext';
  if (/^es(5|20\d\d)$/.test(t)) return t;
  if (t === 'es6') return 'es2015';
  return 'es2020';
}

// ── entry point collection ──

/** Converts a tsconfig include/exclude glob into a RegExp over '/'-separated relative paths. */
export function globToRegExp(glob: string): RegExp {
  let g = glob.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      // "**/" matches zero or more directories
      if (g[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') {
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  // A pattern without wildcards in its last segment also matches everything below it (directory).
  const lastSeg = g.split('/').pop() ?? '';
  if (!/[*?]/.test(lastSeg) && !/\.[a-z]+$/i.test(lastSeg)) re += '(?:/.*)?';
  return new RegExp('^' + re + '$', 'i');
}

function isEmittableTs(file: string): boolean {
  return /\.(ts|tsx|mts|cts)$/.test(file) && !/\.d\.(ts|mts|cts)$/.test(file);
}

/** Lists the .ts files tsc would emit, honoring tsconfig include/exclude. */
export function collectEntryPoints(root: string, cfg: TsconfigSubset): string[] {
  const include = (cfg.include ?? ['**/*']).map(globToRegExp);
  const excludeGlobs = cfg.exclude ?? ['node_modules', 'bower_components', 'jspm_packages'];
  const outDir = cfg.compilerOptions.outDir;
  const exclude = excludeGlobs.map(globToRegExp);
  if (outDir) exclude.push(globToRegExp(path.relative(root, path.resolve(root, outDir)).replace(/\\/g, '/')));

  const result: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      const rel = path.relative(root, abs).replace(/\\/g, '/');
      if (exclude.some((r) => r.test(rel))) continue;
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        walk(abs);
      } else if (e.isFile() && isEmittableTs(e.name) && include.some((r) => r.test(rel))) {
        result.push(abs);
      }
    }
  };
  walk(root);
  return result.sort();
}

/** Output .js path tsc would write for a source file (rootDir → outDir). */
export function outputPathFor(root: string, cfg: TsconfigSubset, srcFile: string): string {
  const rootDir = path.resolve(root, cfg.compilerOptions.rootDir ?? '.');
  const outDir = path.resolve(root, cfg.compilerOptions.outDir ?? '.');
  const rel = path.relative(rootDir, srcFile);
  return path.join(outDir, rel.replace(/\.(ts|tsx|mts|cts)$/, (m) => ({ '.ts': '.js', '.tsx': '.js', '.mts': '.mjs', '.cts': '.cjs' } as Record<string, string>)[m]));
}

// ── plugin annotation preservation ──

/**
 * Extracts RPG Maker annotation blocks (`/*:`, `/*:ja`, `/*~struct~Name:`)
 * from source text, skipping strings, template literals and line comments.
 */
export function extractPluginAnnotations(src: string): string[] {
  const blocks: string[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < n && src[j] !== ch) {
        if (src[j] === '\\') j++;
        j++;
      }
      i = j + 1;
    } else if (ch === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
    } else if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      const body = src.slice(i, stop);
      if (/^\/\*(:|~struct~)/.test(body)) blocks.push(body);
      i = stop;
    } else {
      i++;
    }
  }
  return blocks;
}

// ── esbuild loading and building ──

/** Minimal subset of the esbuild JS API used here (shared by esbuild and esbuild-wasm). */
export interface EsbuildApi {
  version: string;
  transform(input: string, options: Record<string, unknown>): Promise<{
    code: string;
    map: string;
    warnings: EsbuildMessage[];
  }>;
}

export interface EsbuildMessage {
  text: string;
  location: { file: string; line: number; column: number; length: number } | null;
}

export interface LoadedEsbuild {
  api: EsbuildApi;
  /** 'project' = the project's own node_modules/esbuild (native), 'bundled' = esbuild-wasm shipped with the extension. */
  source: 'project' | 'bundled';
}

/**
 * Loads esbuild without touching the network: the project's own
 * node_modules/esbuild if installed (native, fastest), otherwise the
 * esbuild-wasm bundled with the extension.
 */
export function loadEsbuild(root: string, requireFn: (id: string) => unknown = require): LoadedEsbuild {
  const local = path.join(root, 'node_modules', 'esbuild');
  if (fs.existsSync(path.join(local, 'package.json'))) {
    try {
      return { api: requireFn(local) as EsbuildApi, source: 'project' };
    } catch {
      // fall through to bundled wasm
    }
  }
  return { api: requireFn('esbuild-wasm') as EsbuildApi, source: 'bundled' };
}

export interface BuildProblem {
  file: string;
  /** 1-based line */
  line: number;
  /** 0-based column */
  column: number;
  length: number;
  text: string;
  severity: 'error' | 'warning';
}

export interface EsbuildResult {
  files: number;
  written: string[];
  problems: BuildProblem[];
}

function toProblems(file: string, msgs: EsbuildMessage[] | undefined, severity: 'error' | 'warning'): BuildProblem[] {
  return (msgs ?? []).map((m) => ({
    file,
    line: m.location?.line ?? 1,
    column: m.location?.column ?? 0,
    length: Math.max(1, m.location?.length ?? 1),
    text: m.text,
    severity,
  }));
}

/** Builds every emittable .ts file in the project with esbuild (transform only, no type check). */
export async function buildWithEsbuild(root: string, tsconfigPath: string, api: EsbuildApi): Promise<EsbuildResult> {
  const cfg = readTsconfig(tsconfigPath);
  const co = cfg.compilerOptions;
  const files = collectEntryPoints(root, cfg);
  const strict = co.alwaysStrict ?? co.strict ?? false;
  const wantMap = co.sourceMap === true || co.inlineSourceMap === true;
  const result: EsbuildResult = { files: files.length, written: [], problems: [] };

  const tsconfigRaw: Record<string, unknown> = { compilerOptions: {} };
  const rawCo = tsconfigRaw.compilerOptions as Record<string, unknown>;
  if (co.useDefineForClassFields !== undefined) rawCo.useDefineForClassFields = co.useDefineForClassFields;
  if (co.experimentalDecorators !== undefined) rawCo.experimentalDecorators = co.experimentalDecorators;
  if (co.target) rawCo.target = co.target;

  await Promise.all(files.map(async (src) => {
    const outJs = outputPathFor(root, cfg, src);
    const outDir = path.dirname(outJs);
    let text: string;
    try {
      text = fs.readFileSync(src, 'utf-8');
    } catch (e) {
      result.problems.push({ file: src, line: 1, column: 0, length: 1, text: String(e), severity: 'error' });
      return;
    }
    const annotations = extractPluginAnnotations(text);
    const bannerParts: string[] = [];
    if (strict) bannerParts.push('"use strict";');
    bannerParts.push(...annotations);
    try {
      const r = await api.transform(text, {
        loader: src.endsWith('.tsx') ? 'tsx' : 'ts',
        target: mapTarget(co.target),
        sourcefile: path.relative(outDir, src).replace(/\\/g, '/'),
        sourcemap: wantMap ? (co.inlineSourceMap ? 'inline' : 'external') : false,
        sourcesContent: co.inlineSources === true,
        banner: bannerParts.join('\n'),
        tsconfigRaw,
        charset: 'utf8',
      });
      result.problems.push(...toProblems(src, r.warnings, 'warning'));
      if (co.noEmit) return; // same as tsc: check syntax only, write nothing
      fs.mkdirSync(outDir, { recursive: true });
      let code = r.code;
      if (wantMap && !co.inlineSourceMap) {
        const mapPath = outJs + '.map';
        const map = JSON.parse(r.map);
        map.file = path.basename(outJs);
        fs.writeFileSync(mapPath, JSON.stringify(map), 'utf-8');
        code += `//# sourceMappingURL=${path.basename(mapPath)}\n`;
        result.written.push(mapPath);
      }
      fs.writeFileSync(outJs, code, 'utf-8');
      result.written.push(outJs);
    } catch (e) {
      const err = e as { errors?: EsbuildMessage[]; warnings?: EsbuildMessage[]; message?: string };
      if (err.errors && err.errors.length > 0) {
        result.problems.push(...toProblems(src, err.errors, 'error'));
        result.problems.push(...toProblems(src, err.warnings, 'warning'));
      } else {
        result.problems.push({ file: src, line: 1, column: 0, length: 1, text: err.message ?? String(e), severity: 'error' });
      }
    }
  }));

  return result;
}
