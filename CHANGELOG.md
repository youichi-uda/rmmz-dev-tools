# Changelog

## [1.1.10] - 2026-12-25

### Fixed

- **Note Tag Editor removed text from notes when saving.** Plain text, tags with spaces in the name (`<Passive State: 5>`) and tags in Japanese disappeared, also when nothing was changed. A save now changes only the tags you edited; everything else in the note and in the data file stays as it was
- Note Tag Editor: unchecking a tag now removes it, and typed values are no longer lost when a tag is added or removed
- Note Tag Editor: a note that RPG Maker MZ changed after it was loaded is no longer overwritten
- **Setup Debugger replaced a `launch.json` that has comments** (the file VS Code creates has them). Your own configurations and comments are now kept
- Format Annotation keeps the indentation in `@help`, and no longer doubles a block written on one line
- Deleting a `.ts` plugin now moves its built `.js` to the trash instead of deleting it for good

## [1.1.9] - 2026-12-08

### Added

- TypeScript auto-build can now use esbuild: new setting `rmmz.typescript.builder` (`tsc` default, `esbuild`). esbuild only strips types, so rebuilds are much faster; output follows the same `tsconfig.json` layout as tsc (`rootDir` → `outDir`, `.js.map`, `"use strict"`), and the `/*:` / `/*~struct~` plugin annotation blocks are kept. Uses the project's own `node_modules/esbuild` when installed, otherwise the bundled `esbuild-wasm` (no network access) (#21 — thanks @cursed-steven)
- New command **RMMZ: Type Check TypeScript (tsc)** runs a one-off `tsc --noEmit` and shows type errors in the Problems panel (#21)
- The TypeScript build status bar item now shows the active builder (#21)

## [1.1.8] - 2026-04-04

### Added

- Struct annotation snippets `rmmz-struct` / `rmmz-struct-l10n` (JS and TS) for `/*~struct~TypeName:` blocks

### Fixed

- macOS debugger setup now looks for `nwjs-osx-test/Game.app` (binary `nwjs` or `Game`) inside the RPG Maker MZ folder (#19)

## [1.1.7] - 2026-03-29

### Fixed

- Add `HTMLScriptElement` and `document.currentScript` types to avoid build errors with plugins such as PluginCommonBase (#18)
- Debugger setup supports macOS NW.js (#19)

## [1.1.6] - 2026-03-27

### Fixed

- Revert `RMMZ_Window` → `Window`, `RMMZ_StorageManager` → `StorageManager` to match runtime names and prevent `ReferenceError` (#17)
- Remove `"DOM"` from generated tsconfig `lib` to avoid irreconcilable name conflicts with DOM globals (#17)
- Add `dom-rmmz.d.ts` providing essential DOM type declarations without conflicting `Window`/`StorageManager` globals (#17)
- Add `Game_Message` properties: `_texts`, `_choices`, `_speakerName`, `_faceName`, `_faceIndex`, `_background`, `_positionType`, `_choiceDefaultType`, `_choiceCancelType`, `_choiceBackground`, `_choicePositionType`, `_numInputVariableId`, `_numInputMaxDigits`, `_itemChoiceVariableId`, `_itemChoiceItypeId`, `_scrollMode`, `_scrollSpeed`, `_scrollNoFast`, `_choiceCallback` (#16)
- Add `Game_System` properties: `_saveEnabled`, `_menuEnabled`, `_encounterEnabled`, `_formationEnabled`, `_battleCount`, `_winCount`, `_escapeCount`, `_saveCount`, `_versionId`, `_savefileId`, `_framesOnSave`, `_bgmOnSave`, `_bgsOnSave`, `_windowTone`, `_battleBgm`, `_victoryMe`, `_defeatMe`, `_savedBgm`, `_walkingBgm` (#16)

## [1.1.5] - 2026-03-26

### Fixed

- Comprehensive type fixes, conflict report ordering, auto-build persistence (#11–#15)

## [1.1.4] - 2026-03-25

### Fixed

- Fix `Game_Action.itemTargetCandidates` return type to `(Game_Actor | Game_Enemy)[]` (#10)
- Add `Sprite.dy` and `Sprite.ry` properties used by `Sprite_Damage` (#9)
- Fix `RMMZ_Window.initialize` signature to allow `Window_Base` override (#8)
- Add `id` property to `RPG_MapInfo` type definition (#7)
- Add index signature to `Game_BattlerBase` and `TextManager` for dynamic access (#6)
- Fix annotation tag regex to trim trailing whitespace
- Fix class hierarchy scanner to detect multi-line constructor patterns
- Fix annotation preview to preserve focus when opening beside editor

### Changed

- Remove internal docs from repository

## [1.1.3] - 2026-03-24

### Fixed

- Add missing `@type` values: `icon`, `color`, `map`, `location` (#1)
- Support multi-dimensional array types like `number[][]` (#2)
- Fix `Game_Party.maxItems` type definition — parameter is now optional (#3)
- Fix RMMZ `Window` class conflicting with DOM `Window` interface (#4)
- Trigger auto-build on `*.d.ts` file saves in `ts/typings/` (#5)

## [0.1.0] - 2026-03-17

### Added

- Annotation syntax highlighting for `/*:`, `/*:ja`, and `/*~struct~` blocks
- Context-aware `@tag` completion (scope-sensitive: top-level, @param, @command, @arg, struct)
- `@type` value completion with descriptions (22+ types including database and struct)
- Real-time annotation validation (unknown tags, invalid types, scope violations, type mismatches)
- Hover documentation for all annotation tags and type values
- IntelliSense one-click setup (`jsconfig.json` generation with MZ project detection)
- Debugger one-click setup (`launch.json` for NW.js, auto-repair of `package.json` chromium-args)
- Plugin template generator with interactive prompts
