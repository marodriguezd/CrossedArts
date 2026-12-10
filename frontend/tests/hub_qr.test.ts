// Tests for the hub pairing QR payload (`src/platform/hubQr.ts`) and the
// injectable scanner bridge surface (`src/platform/qrScanner.ts`).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildHubPairingUrl,
  isPairingCode,
  parseHubPairingPayload,
  readHubPairingParams
} from '../src/platform/hubQr.ts';
import { qrScanner } from '../src/platform/qrScanner.ts';

const HUB = 'http://192.168.1.20:18731';
const CODE = '482916';

test('buildHubPairingUrl encodes origin and code in the hub-served URL', () => {
  assert.equal(
    buildHubPairingUrl(HUB, CODE),
    `${HUB}/?hub=${encodeURIComponent(HUB)}&code=${CODE}`
  );
});

test('buildHubPairingUrl normalizes sloppy hub addresses like the typed flow does', () => {
  assert.equal(
    buildHubPairingUrl('192.168.1.20:18731/', CODE),
    `${HUB}/?hub=${encodeURIComponent(HUB)}&code=${CODE}`
  );
});

test('buildHubPairingUrl rejects a bad origin or a malformed code', () => {
  assert.equal(buildHubPairingUrl('', CODE), null);
  assert.equal(buildHubPairingUrl('ftp://192.168.1.20:18731', CODE), null);
  assert.equal(buildHubPairingUrl(HUB, '12345'), null);
  assert.equal(buildHubPairingUrl(HUB, '1234567'), null);
  assert.equal(buildHubPairingUrl(HUB, 'abcdef'), null);
});

test('parseHubPairingPayload round-trips what buildHubPairingUrl produces', () => {
  const url = buildHubPairingUrl(HUB, CODE);
  assert.ok(url);
  assert.deepEqual(parseHubPairingPayload(url), { hubUrl: HUB, code: CODE });
});

test('parseHubPairingPayload falls back to the URL origin when hub is absent', () => {
  assert.deepEqual(parseHubPairingPayload(`${HUB}/?code=${CODE}`), {
    hubUrl: HUB,
    code: CODE
  });
});

test('parseHubPairingPayload rejects foreign or corrupt QR content', () => {
  // Plain text and non-URL content.
  assert.equal(parseHubPairingPayload(''), null);
  assert.equal(parseHubPairingPayload('hello world'), null);
  assert.equal(parseHubPairingPayload(CODE), null);
  // A URL that is not a pairing link.
  assert.equal(parseHubPairingPayload('https://example.com/'), null);
  assert.equal(parseHubPairingPayload(`${HUB}/`), null);
  // Malformed codes.
  assert.equal(parseHubPairingPayload(`${HUB}/?code=123`), null);
  assert.equal(parseHubPairingPayload(`${HUB}/?code=12x456`), null);
  // Non-http(s) schemes never reach the network layer.
  assert.equal(parseHubPairingPayload(`javascript://x/?code=${CODE}`), null);
  assert.equal(parseHubPairingPayload(`ftp://192.168.1.20/?code=${CODE}`), null);
  // A hub parameter that does not normalize invalidates the payload.
  assert.equal(parseHubPairingPayload(`${HUB}/?hub=ftp%3A%2F%2Fx&code=${CODE}`), null);
});

test('parseHubPairingPayload tolerates surrounding whitespace from decoders', () => {
  const url = buildHubPairingUrl(HUB, CODE);
  assert.ok(url);
  assert.deepEqual(parseHubPairingPayload(`  ${url}\n`), { hubUrl: HUB, code: CODE });
});

test('readHubPairingParams detects the startup parameters of a system-camera open', () => {
  assert.deepEqual(readHubPairingParams(`?hub=${encodeURIComponent(HUB)}&code=${CODE}`), {
    hubUrl: HUB,
    code: CODE
  });
  assert.deepEqual(readHubPairingParams(`?code=${CODE}`), { hubUrl: null, code: CODE });
});

test('readHubPairingParams ignores unrelated or malformed query strings', () => {
  assert.equal(readHubPairingParams(''), null);
  assert.equal(readHubPairingParams('?view=library'), null);
  assert.equal(readHubPairingParams('?code=999'), null);
  assert.equal(readHubPairingParams(`?hub=ftp%3A%2F%2Fx&code=${CODE}`), null);
});

test('isPairingCode accepts exactly six digits', () => {
  assert.equal(isPairingCode('000000'), true);
  assert.equal(isPairingCode('12345'), false);
  assert.equal(isPairingCode('1234567'), false);
  assert.equal(isPairingCode('12 456'), false);
});

test('the default scanner bridge reports unsupported without a DOM/camera', () => {
  // The node test environment has no navigator.mediaDevices: the bridge must say
  // so, so the UI falls back to the manual flow instead of throwing.
  assert.equal(qrScanner.isSupported(), false);
});
