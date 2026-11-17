import test from 'node:test';
import assert from 'node:assert/strict';
import { verifySidecars } from './verify-sidecars.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function executable(suffix) {
  const data = Buffer.alloc(128);
  if (suffix.startsWith('macos')) {
    data.writeUInt32LE(0xfeedfacf, 0);
    data.writeUInt32LE(suffix === 'macos' ? 0x0100000c : 0x01000007, 4);
    data.writeUInt32LE(2, 12);
  } else if (suffix.startsWith('windows')) {
    data.write('MZ'); data.writeUInt32LE(64, 0x3c);
    data.write('PE\0\0', 64); data.writeUInt16LE(suffix === 'windows' ? 0x8664 : 0xaa64, 68);
    data.writeUInt16LE(0x0002, 64 + 4 + 18);
  } else {
    data.set([0x7f, 0x45, 0x4c, 0x46, 2, 1], 0);
    data.writeUInt16LE(2, 16); data.writeUInt16LE(suffix === 'linux' ? 62 : 183, 18);
  }
  return data;
}
const suffixes = ['macos', 'macos-intel', 'windows', 'windows-arm', 'linux', 'linux-arm'];
const manifest = { sidecars: [{ id: 'bun', bin: 'bun' }] };
const entries = () => suffixes.map(suffix => ({ name: `bin/bun-${suffix}${suffix.startsWith('windows') ? '.exe' : ''}`, data: executable(suffix) }));

test('accepts a declared six-platform combined package', () => assert.doesNotThrow(() => verifySidecars(manifest, entries())));
test('rejects extra, missing, duplicate, malformed and undeclared files', () => {
  assert.throws(() => verifySidecars(manifest, entries().slice(1)), /macos/);
  assert.throws(() => verifySidecars(manifest, [...entries(), { name: 'bin/smuggled', data: Buffer.from('x') }]), /smuggled/);
  assert.throws(() => verifySidecars({}, entries()), /sidecars|声明/);
  assert.throws(() => verifySidecars({ sidecars: 'bad' }, []), /sidecars/);
  assert.throws(() => verifySidecars({ sidecars: [{ id: 'a', bin: '../escape' }] }, entries()), /bin|名称/);
});
test('rejects wrong executable architecture and binary format', () => {
  const files = entries(); files[0].data = executable('macos-intel');
  assert.throws(() => verifySidecars(manifest, files), /架构|architecture/);
  files[0].data = Buffer.from('shell script');
  assert.throws(() => verifySidecars(manifest, files), /格式|format/);
});
test('rejects renamed DLL and non-executable PE images', () => {
  const files = entries();
  files[2].data.writeUInt16LE(0x2002, 86);
  assert.throws(() => verifySidecars(manifest, files), /DLL|可执行/);
  files[2].data.writeUInt16LE(0, 86);
  assert.throws(() => verifySidecars(manifest, files), /可执行/);
});

test('legacy packages without bin or declarations remain valid', () => assert.doesNotThrow(() => verifySidecars({}, [{name: 'runtime/bun', data: Buffer.from('old') }])));

test('pack and verify include declared executables and their checksums', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-sidecar-pack-'));
  const scripts = path.dirname(fileURLToPath(import.meta.url));
  const write = (name, data) => {
    const target = path.join(fixture, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  };
  try {
    for (const name of ['pack-plugin.mjs', 'verify-plugin.mjs', 'verify-sidecars.mjs']) {
      write(`scripts/${name}`, fs.readFileSync(path.join(scripts, name)));
    }
    write('plugin.json', JSON.stringify({ ...manifest, uuid: 'test', packid: 'test', version: '0.1.0', entry: 'dist/index.html' }));
    for (const name of ['dist/index.html', 'logo.svg', 'build/server/index.js', 'build/web/index.html',
      'runtime/launch.mjs', 'runtime/bun-test', 'lib/macOS.dylib', 'lib/Windows.dll', 'lib/Linux.so']) write(name, 'fixture');
    for (const entry of entries()) write(entry.name, entry.data);
    execFileSync(process.execPath, [path.join(fixture, 'scripts/pack-plugin.mjs')]);
    const sums = fs.readFileSync(path.join(fixture, 'dist-pack/SHA256SUMS'), 'utf8');
    for (const entry of entries()) assert.ok(sums.includes(`  ${entry.name}\n`), entry.name);
    const result = execFileSync(process.execPath, [path.join(fixture, 'scripts/verify-plugin.mjs')], { encoding: 'utf8' });
    assert.match(result, /校验通过/);
    fs.rmSync(path.join(fixture, 'bin'), { recursive: true });
    write('plugin.json', JSON.stringify({ uuid: 'test', packid: 'test', version: '0.1.0', entry: 'dist/index.html' }));
    execFileSync(process.execPath, [path.join(fixture, 'scripts/pack-plugin.mjs')]);
    assert.ok(!fs.existsSync(path.join(fixture, 'dist-pack/bin')) || fs.readdirSync(path.join(fixture, 'dist-pack/bin')).length === 0);
    const rebuilt = execFileSync(process.execPath, [path.join(fixture, 'scripts/verify-plugin.mjs')], { encoding: 'utf8' });
    assert.match(rebuilt, /校验通过/);
  } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
});
