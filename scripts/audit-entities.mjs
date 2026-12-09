#!/usr/bin/env node
/**
 * Audit Quake II PAKs, BSP maps, or mod directories for unsupported entity classnames
 * and missing trigger_key items against @quake2ts/game + registered mod plugins.
 *
 * Usage:
 *   pnpm run audit:entities                          # scan all games in $Q2_GAMEDIR or ~/.local/share/quake2
 *   pnpm run audit:entities -- --game rogue --game xatrix
 *   pnpm run audit:entities -- --pak /path/to/pak0.pak
 *   pnpm run audit:entities -- --map /path/to/rbase1.bsp
 *   pnpm run audit:entities -- --no-plugins          # audit without mod plugins
 *   pnpm run audit:entities -- --include-editor      # include func_group
 *   pnpm run audit:entities -- --json                # machine-readable JSON output
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseBsp, PakArchive } from '../packages/engine/dist/esm/index.js';
import { auditEntityLump, GamePluginRegistry, mergeEntityAudits } from '../packages/game/dist/esm/index.js';
import { zaeroPlugin } from '../packages/mod-zaero/dist/esm/index.js';
import { smdPlugin } from '../packages/mod-smd/dist/esm/index.js';

const pluginRegistry = new GamePluginRegistry();
pluginRegistry.register(zaeroPlugin);
pluginRegistry.register(smdPlugin);

function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function parseArgs(argv) {
  const opts = {
    dir: process.env.Q2_GAMEDIR || path.join(os.homedir(), '.local/share/quake2'),
    games: [],
    paks: [],
    maps: [],
    usePlugins: true,
    includeEditorEntities: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--no-plugins') {
      opts.usePlugins = false;
    } else if (arg === '--include-editor') {
      opts.includeEditorEntities = true;
    } else if (arg === '--dir' && argv[i + 1]) {
      opts.dir = argv[++i];
    } else if (arg === '--game' && argv[i + 1]) {
      opts.games.push(argv[++i]);
    } else if (arg === '--pak' && argv[i + 1]) {
      opts.paks.push(argv[++i]);
    } else if (arg === '--map' && argv[i + 1]) {
      opts.maps.push(argv[++i]);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return opts;
}

function auditBspBytes(bytes, options) {
  const bsp = parseBsp(toArrayBuffer(bytes));
  return auditEntityLump(bsp.entities.raw, options);
}

function auditPakFile(pakPath, options) {
  const buf = fs.readFileSync(pakPath);
  const pak = PakArchive.fromArrayBuffer(path.basename(pakPath), toArrayBuffer(buf));
  const mapReports = [];
  for (const entry of pak.listEntries()) {
    if (entry.name.startsWith('maps/') && entry.name.endsWith('.bsp')) {
      const mapName = entry.name.slice(5, -4);
      const bytes = pak.readFile(entry.name);
      mapReports.push({ map: mapName, report: auditBspBytes(bytes, options) });
    }
  }
  mapReports.sort((a, b) => a.map.localeCompare(b.map));
  return mergeEntityAudits(mapReports);
}

function auditGameDir(baseDir, gameId, opts) {
  const gamePath = path.join(baseDir, gameId);
  if (!fs.existsSync(gamePath)) {
    throw new Error(`Game directory not found: ${gamePath}`);
  }

  const plugins = opts.usePlugins ? pluginRegistry.resolve(gameId) : [];
  const auditOptions = { plugins, includeEditorEntities: opts.includeEditorEntities };

  // Collect maps from this game's PAKs and loose maps/ directory (later PAKs win, PAKs win over loose)
  const mapBytesByName = new Map();
  const looseMapsDir = path.join(gamePath, 'maps');
  if (fs.existsSync(looseMapsDir)) {
    for (const file of fs.readdirSync(looseMapsDir).filter((f) => f.toLowerCase().endsWith('.bsp')).sort()) {
      const mapName = file.slice(0, -4);
      mapBytesByName.set(mapName.toLowerCase(), { map: mapName, bytes: new Uint8Array(fs.readFileSync(path.join(looseMapsDir, file))) });
    }
  }
  for (const file of fs.readdirSync(gamePath).filter((f) => f.toLowerCase().endsWith('.pak')).sort()) {
    const buf = fs.readFileSync(path.join(gamePath, file));
    const pak = PakArchive.fromArrayBuffer(file, toArrayBuffer(buf));
    for (const entry of pak.listEntries()) {
      if (entry.name.startsWith('maps/') && entry.name.endsWith('.bsp')) {
        const mapName = entry.name.slice(5, -4);
        mapBytesByName.set(mapName.toLowerCase(), { map: mapName, bytes: pak.readFile(entry.name) });
      }
    }
  }

  const mapReports = [];
  const parseErrors = [];
  for (const { map, bytes } of [...mapBytesByName.values()].sort((a, b) => a.map.localeCompare(b.map))) {
    try {
      mapReports.push({ map, report: auditBspBytes(bytes, auditOptions) });
    } catch (err) {
      parseErrors.push({ map, message: err instanceof Error ? err.message : String(err) });
    }
  }

  return {
    target: gameId,
    plugins: plugins.map((p) => p.id),
    audit: mergeEntityAudits(mapReports),
    parseErrors,
  };
}

function formatMapsPreview(maps) {
  if (maps.length <= 4) return maps.join(', ');
  return `${maps.slice(0, 4).join(', ')} (+${maps.length - 4} more)`;
}

function printHumanReport(results) {
  for (const { target, plugins, audit, parseErrors = [] } of results) {
    const pct = audit.totalEntities > 0 ? ((audit.supportedCount / audit.totalEntities) * 100).toFixed(1) : '100.0';
    const pluginTag = plugins.length ? ` [plugins: ${plugins.join(', ')}]` : '';
    console.log(
      `\n=== ${target}${pluginTag} — ${audit.mapCount} map${audit.mapCount === 1 ? '' : 's'}, ` +
        `${audit.supportedCount}/${audit.totalEntities} entities supported (${pct}%) ===`,
    );

    if (parseErrors.length > 0) {
      for (const err of parseErrors) {
        console.log(`  [parse error] ${err.map}: ${err.message}`);
      }
    }

    if (audit.unsupported.length === 0 && audit.missingItems.length === 0) {
      console.log('  All entities supported!');
      continue;
    }

    if (audit.unsupported.length > 0) {
      console.log(`  Unsupported classnames (${audit.unsupported.length} unique, ${audit.unsupportedCount} total):`);
      for (const entry of audit.unsupported) {
        const cat = entry.category.padEnd(7);
        const cls = entry.classname.padEnd(28);
        const cnt = String(entry.count).padStart(4);
        console.log(`    [${cat}] ${cls} ${cnt}x   (${formatMapsPreview(entry.maps)})`);
      }
    }

    if (audit.missingItems.length > 0) {
      console.log(`  Missing trigger_key items (${audit.missingItems.length} unique):`);
      for (const entry of audit.missingItems) {
        const item = entry.item.padEnd(28);
        const cnt = String(entry.count).padStart(4);
        console.log(`    [key    ] ${item} ${cnt}x   (${formatMapsPreview(entry.maps)})`);
      }
    }
  }
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  console.log(
    `Usage: pnpm run audit:entities -- [options]\n\n` +
      `Options:\n` +
      `  --dir <path>        Base Quake II game directory (default: $Q2_GAMEDIR or ~/.local/share/quake2)\n` +
      `  --game <id>         Audit specific game/mod subdirectory (repeatable)\n` +
      `  --pak <path>        Audit a specific .pak file (repeatable)\n` +
      `  --map <path>        Audit a specific .bsp file (repeatable)\n` +
      `  --no-plugins        Disable mod plugins during audit\n` +
      `  --include-editor    Include compiler-only entities (func_group)\n` +
      `  --json              Emit JSON report\n`,
  );
  process.exit(0);
}

const results = [];

for (const mapPath of opts.maps) {
  const bytes = new Uint8Array(fs.readFileSync(mapPath));
  const mapName = path.basename(mapPath, path.extname(mapPath));
  const report = auditBspBytes(bytes, { includeEditorEntities: opts.includeEditorEntities });
  results.push({ target: mapPath, plugins: [], audit: mergeEntityAudits([{ map: mapName, report }]) });
}

for (const pakPath of opts.paks) {
  const gameHint = path.basename(path.dirname(pakPath));
  const plugins = opts.usePlugins ? pluginRegistry.resolve(gameHint) : [];
  const audit = auditPakFile(pakPath, { plugins, includeEditorEntities: opts.includeEditorEntities });
  results.push({ target: pakPath, plugins: plugins.map((p) => p.id), audit });
}

if (opts.maps.length === 0 && opts.paks.length === 0) {
  if (!fs.existsSync(opts.dir)) {
    console.error(`Game directory not found: ${opts.dir}`);
    process.exit(1);
  }
  const games =
    opts.games.length > 0
      ? opts.games
      : fs
          .readdirSync(opts.dir, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort();

  for (const gameId of games) {
    results.push(auditGameDir(opts.dir, gameId, opts));
  }
}

if (opts.json) {
  console.log(JSON.stringify(results, null, 2));
} else {
  printHumanReport(results);
}
