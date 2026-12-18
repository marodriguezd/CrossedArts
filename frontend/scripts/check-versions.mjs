#!/usr/bin/env node
/**
 * Guardarraíl de release: una sola versión y una sola identidad en todos
 * sus hogares. Antes esto era «discipline only» (checklist de release en
 * AGENTS.md); este script lo convierte en mecanismo: forma parte del
 * guantelete (`npm run gauntlet`) y falla si cualquier hogar diverge.
 *
 * Versión (deben coincidir EXACTAMENTE):
 *   - package.json                       "version"
 *   - package-lock.json                  "version" y packages[""].version
 *   - src-tauri/tauri.conf.json          "version"
 *   - src-tauri/Cargo.toml               [package] version
 *   - src-tauri/Cargo.lock               [[package]] crossedarts version
 *   - android/app/build.gradle           versionName
 *   - android/app/build.gradle           versionCode = major*10000 + minor*100 + patch
 *   - ../backend/pyproject.toml          [project] version
 *
 * Identidad (deben ser EXPECTED_ID):
 *   - src-tauri/tauri.conf.json          "identifier"
 *   - capacitor.config.ts                appId
 *   - android/app/build.gradle           namespace y applicationId
 *   - ios/App/App.xcodeproj/project.pbxproj  PRODUCT_BUNDLE_IDENTIFIER (todas)
 *
 * Sin dependencias: solo regex y JSON del propio Node.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_ID = 'com.marodriguezd.crossedarts';

const failures = [];
const read = (rel) => readFileSync(join(FRONTEND, rel), 'utf8');
const check = (label, actual, expected) => {
  if (actual !== expected) {
    failures.push(`${label}: esperado ${JSON.stringify(expected)}, encontrado ${JSON.stringify(actual)}`);
  }
};

// --- Versión canónica: package.json manda. ---
const pkg = JSON.parse(read('package.json'));
const version = pkg.version;
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  failures.push(`package.json: "version" no es semver X.Y.Z: ${JSON.stringify(version)}`);
}

const lock = JSON.parse(read('package-lock.json'));
check('package-lock.json "version"', lock.version, version);
check('package-lock.json packages[""].version', lock.packages?.['']?.version, version);

const tauriConf = JSON.parse(read('src-tauri/tauri.conf.json'));
check('tauri.conf.json "version"', tauriConf.version, version);

const cargoToml = read('src-tauri/Cargo.toml');
const cargoVersion = cargoToml.match(/\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1];
check('Cargo.toml [package] version', cargoVersion, version);

const cargoLock = read('src-tauri/Cargo.lock');
const lockBlock = cargoLock.match(/\[\[package\]\]\nname = "crossedarts"\nversion = "([^"]+)"/)?.[1];
check('Cargo.lock [[package]] crossedarts version', lockBlock, version);

const gradle = read('android/app/build.gradle');
const versionName = gradle.match(/versionName\s+"([^"]+)"/)?.[1];
check('build.gradle versionName', versionName, version);

const backendPyproject = read('../backend/pyproject.toml');
const backendVersion = backendPyproject.match(/\[project\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1];
check('backend/pyproject.toml [project] version', backendVersion, version);

// versionCode: regla general desde la serie 1.x → major*10000 + minor*100 + patch
// (la serie 0.9.x usaba 9000 + patch; 1.0.0 = 10000 mantiene la secuencia creciente).
const versionCode = gradle.match(/versionCode\s+(\d+)/)?.[1];
const semverMatch = version.match(/^(\d+)\.(\d+)\.(\d+)$/);
if (semverMatch && Number(semverMatch[2]) < 100 && Number(semverMatch[3]) < 100) {
  const expectedCode = String(Number(semverMatch[1]) * 10000 + Number(semverMatch[2]) * 100 + Number(semverMatch[3]));
  check('build.gradle versionCode (major*10000 + minor*100 + patch)', versionCode, expectedCode);
} else {
  failures.push(
    `build.gradle versionCode: la fórmula major*10000 + minor*100 + patch exige minor y patch < 100 y la versión es ${version}; ` +
      'actualiza la regla en scripts/check-versions.mjs y en AGENTS.md al cambiar de esquema.'
  );
}

// --- Identidad: todas las superficies son EXPECTED_ID. ---
check('tauri.conf.json "identifier"', tauriConf.identifier, EXPECTED_ID);

const capConfig = read('capacitor.config.ts');
check('capacitor.config.ts appId', capConfig.match(/appId:\s*'([^']+)'/)?.[1], EXPECTED_ID);

check('build.gradle namespace', gradle.match(/namespace\s*=\s*"([^"]+)"/)?.[1], EXPECTED_ID);
check('build.gradle applicationId', gradle.match(/applicationId\s+"([^"]+)"/)?.[1], EXPECTED_ID);

const pbxproj = read('ios/App/App.xcodeproj/project.pbxproj');
const bundleIds = [...pbxproj.matchAll(/PRODUCT_BUNDLE_IDENTIFIER = ([^;]+);/g)].map((m) => m[1].trim());
if (bundleIds.length === 0) {
  failures.push('project.pbxproj: no se encontró PRODUCT_BUNDLE_IDENTIFIER');
}
for (const id of bundleIds) {
  check('project.pbxproj PRODUCT_BUNDLE_IDENTIFIER', id, EXPECTED_ID);
}

if (failures.length > 0) {
  console.error(`✗ Consistencia de versión/identidad: ${failures.length} divergencia(s)`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`✓ Versión ${version} e identidad ${EXPECTED_ID} coherentes en todos sus hogares.`);
