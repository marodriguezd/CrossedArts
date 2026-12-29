#!/usr/bin/env node
// Generates every CrossedArts icon asset from the hand-drawn SVG sources
// in scripts/icon-source/ (design B: open book in cream, iris X, indigo
// #4338CA). Requires rsvg-convert and ImageMagick's convert on PATH.
// Usage: npm run generate:icons
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = join(dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = join(frontend, 'scripts', 'icon-source');
const masterSvg = join(sourceDir, 'icon-master.svg');
const foregroundSvg = join(sourceDir, 'icon-foreground.svg');
const monochromeSvg = join(sourceDir, 'icon-monochrome.svg');
const tmp = mkdtempSync(join(tmpdir(), 'crossedarts-icons-'));
const INDIGO = '#4338CA';

let written = 0;
const emit = (path) => {
  written += 1;
  console.log(`  ${path.replace(frontend, '.')}`);
};

let rawSeq = 0;
function renderPng(svg, size, out, forceRgba = false) {
  if (!forceRgba) {
    execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), svg, '-o', out]);
    return;
  }
  // Tauri's codegen (CachedIcon::new_png) panics on non-RGBA icons
  // ("icon … is not RGBA", cargo exit 101), and rsvg-convert flattens
  // fully opaque renders to RGB: force an alpha channel (PNG32) so the
  // whole src-tauri set stays RGBA, like the set it replaces.
  const raw = join(tmp, `raw-${rawSeq++}.png`);
  execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), svg, '-o', raw]);
  execFileSync('convert', [raw, `PNG32:${out}`]);
}

function render(svg, size, out, forceRgba = false) {
  renderPng(svg, size, out, forceRgba);
  emit(out);
}

// The round variant is the master seen through a circular clip.
function roundSvg() {
  const svg = readFileSync(masterSvg, 'utf8');
  const clipped = svg
    .replace(
      /(<svg[^>]*>)/,
      '$1<defs><clipPath id="round"><circle cx="512" cy="512" r="512"/></clipPath></defs><g clip-path="url(#round)">'
    )
    .replace('</svg>', '</g></svg>');
  const out = join(tmp, 'icon-round.svg');
  writeFileSync(out, clipped);
  return out;
}

// The maskable variant keeps the whole art inside the maskable safe zone
// (central 80%) over the flat indigo background.
function maskableSvg() {
  const inner = readFileSync(masterSvg, 'utf8')
    .replace(/<svg[^>]*>/, '')
    .replace('</svg>', '')
    .replace(/<rect[^>]*\/>/, '');
  const out = join(tmp, 'icon-maskable.svg');
  writeFileSync(
    out,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${INDIGO}"/><g transform="translate(102.4 102.4) scale(0.8)">${inner}</g></svg>`
  );
  return out;
}

function solidSvg() {
  const out = join(tmp, 'icon-background.svg');
  writeFileSync(
    out,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><rect width="108" height="108" fill="${INDIGO}"/></svg>`
  );
  return out;
}

function buildIco(out) {
  const parts = [16, 24, 32, 48, 64, 256].map((size) => {
    const png = join(tmp, `ico-${size}.png`);
    renderPng(masterSvg, size, png, true);
    return png;
  });
  execFileSync('convert', [...parts, out]);
  emit(out);
}

function buildIcns(out) {
  const types = [
    ['icp4', 16],
    ['icp5', 32],
    ['icp6', 64],
    ['ic07', 128],
    ['ic08', 256],
    ['ic09', 512],
    ['ic10', 1024]
  ];
  const chunks = types.map(([type, size]) => {
    const png = join(tmp, `icns-${size}.png`);
    renderPng(masterSvg, size, png, true);
    const data = readFileSync(png);
    const header = Buffer.alloc(8);
    header.write(type, 0, 'ascii');
    header.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([header, data]);
  });
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 'ascii');
  header.writeUInt32BE(body.length + 8, 4);
  writeFileSync(out, Buffer.concat([header, body]));
  emit(out);
}

// Android adaptive sets: legacy launcher + round at 48dp, foreground,
// background and monochrome layers at 108dp, per density.
const DENSITIES = [
  ['ldpi', 0.75],
  ['mdpi', 1],
  ['hdpi', 1.5],
  ['xhdpi', 2],
  ['xxhdpi', 3],
  ['xxxhdpi', 4]
];

function androidSet(resDir, densities, backgroundPng, forceRgba = false) {
  const round = roundSvg();
  const solid = solidSvg();
  for (const [density, scale] of densities) {
    const dir = join(resDir, `mipmap-${density}`);
    render(masterSvg, Math.round(48 * scale), join(dir, 'ic_launcher.png'), forceRgba);
    render(round, Math.round(48 * scale), join(dir, 'ic_launcher_round.png'), forceRgba);
    render(foregroundSvg, Math.round(108 * scale), join(dir, 'ic_launcher_foreground.png'), forceRgba);
    if (backgroundPng) {
      render(solid, Math.round(108 * scale), join(dir, 'ic_launcher_background.png'), forceRgba);
    }
    render(monochromeSvg, Math.round(108 * scale), join(dir, 'ic_launcher_monochrome.png'), forceRgba);
  }
}

// The adaptive background colour lives in values XML (and in the legacy
// template vector); retint it in place, preserving each file's format.
function retint(path, from) {
  writeFileSync(path, readFileSync(path, 'utf8').replaceAll(from, INDIGO));
  emit(path);
}

console.log('Web (public/):');
copyFileSync(masterSvg, join(frontend, 'public', 'favicon.svg'));
emit(join(frontend, 'public', 'favicon.svg'));
render(masterSvg, 64, join(frontend, 'public', 'favicon.png'));
render(masterSvg, 192, join(frontend, 'public', 'icons', 'icon-192.png'));
render(masterSvg, 512, join(frontend, 'public', 'icons', 'icon-512.png'));
render(maskableSvg(), 512, join(frontend, 'public', 'icons', 'icon-maskable-512.png'));
render(masterSvg, 180, join(frontend, 'public', 'apple-touch-icon.png'));

console.log('Tauri (src-tauri/icons/):');
const tauri = join(frontend, 'src-tauri', 'icons');
for (const size of [32, 64, 128, 256]) {
  render(masterSvg, size, join(tauri, size === 256 ? '128x128@2x.png' : `${size}x${size}.png`), true);
}
render(masterSvg, 512, join(tauri, 'icon.png'), true);
for (const size of [30, 44, 50, 71, 89, 107, 142, 150, 284, 310]) {
  render(masterSvg, size, join(tauri, size === 50 ? 'StoreLogo.png' : `Square${size}x${size}Logo.png`), true);
}
buildIco(join(tauri, 'icon.ico'));
buildIcns(join(tauri, 'icon.icns'));
androidSet(join(tauri, 'android'), DENSITIES.slice(1), false, true);
for (const [name, px] of [
  ['AppIcon-20x20@1x.png', 20],
  ['AppIcon-20x20@2x.png', 40],
  ['AppIcon-20x20@2x-1.png', 40],
  ['AppIcon-20x20@3x.png', 60],
  ['AppIcon-29x29@1x.png', 29],
  ['AppIcon-29x29@2x.png', 58],
  ['AppIcon-29x29@2x-1.png', 58],
  ['AppIcon-29x29@3x.png', 87],
  ['AppIcon-40x40@1x.png', 40],
  ['AppIcon-40x40@2x.png', 80],
  ['AppIcon-40x40@2x-1.png', 80],
  ['AppIcon-40x40@3x.png', 120],
  ['AppIcon-60x60@2x.png', 120],
  ['AppIcon-60x60@3x.png', 180],
  ['AppIcon-76x76@1x.png', 76],
  ['AppIcon-76x76@2x.png', 152],
  ['AppIcon-83.5x83.5@2x.png', 167],
  ['AppIcon-512@2x.png', 1024]
]) {
  render(masterSvg, px, join(tauri, 'ios', name), true);
}
retint(join(tauri, 'android', 'values', 'ic_launcher_background.xml'), '#FFFFFF');

console.log('Capacitor (android/ + ios/):');
androidSet(join(frontend, 'android', 'app', 'src', 'main', 'res'), DENSITIES, true);
retint(join(frontend, 'android', 'app', 'src', 'main', 'res', 'values', 'ic_launcher_background.xml'), '#FFFFFF');
retint(join(frontend, 'android', 'app', 'src', 'main', 'res', 'drawable', 'ic_launcher_background.xml'), '#26A69A');
render(
  masterSvg,
  1024,
  join(frontend, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon-512@2x.png')
);

console.log(`Done: ${written} files generated from scripts/icon-source/.`);
