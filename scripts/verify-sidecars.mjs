export const SIDECAR_TARGETS = [
  ['macos', 'macho', 0x0100000c], ['macos-intel', 'macho', 0x01000007],
  ['windows', 'pe', 0x8664], ['windows-arm', 'pe', 0xaa64],
  ['linux', 'elf', 62], ['linux-arm', 'elf', 183],
];
const validName = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);

function verifyBinary(data, name, format, machine) {
  if (format === 'macho') {
    if (data.length < 32 || data.readUInt32LE(0) !== 0xfeedfacf || data.readUInt32LE(12) !== 2) {
      throw new Error(`${name}: Mach-O 可执行文件格式错误`);
    }
    if (data.readUInt32LE(4) !== machine) throw new Error(`${name}: Mach-O 架构错误`);
  } else if (format === 'elf') {
    if (data.length < 64 || !data.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) || data[4] !== 2 || data[5] !== 1 || ![2, 3].includes(data.readUInt16LE(16))) {
      throw new Error(`${name}: ELF 可执行文件格式错误`);
    }
    if (data.readUInt16LE(18) !== machine) throw new Error(`${name}: ELF 架构错误`);
  } else {
    if (data.length < 64 || data.toString('ascii', 0, 2) !== 'MZ') throw new Error(`${name}: PE 文件格式错误`);
    const offset = data.readUInt32LE(0x3c);
    if (offset > data.length - 24 || data.toString('ascii', offset, offset + 4) !== 'PE\0\0') throw new Error(`${name}: PE 文件格式错误`);
    if (data.readUInt16LE(offset + 4) !== machine) throw new Error(`${name}: PE 架构错误`);
    const characteristics = data.readUInt16LE(offset + 22);
    if ((characteristics & 0x2000) !== 0 || (characteristics & 0x0002) === 0) {
      throw new Error(`${name}: PE 必须是可执行映像，不能是 DLL`);
    }
  }
}

/** Validate the package's declared bin/ executables, without changing legacy runtime/ packages. */
export function verifySidecars(manifest, entries) {
  const files = entries.filter(entry => entry.name.startsWith('bin/') && !entry.name.endsWith('/'));
  if (!Object.hasOwn(manifest, 'sidecars') && files.length === 0) return;
  if (!Array.isArray(manifest.sidecars)) throw new Error('bin/ 必须由 sidecars 数组声明');
  const allowed = new Map();
  const ids = new Set();
  const bins = new Set();
  for (const sidecar of manifest.sidecars) {
    if (!sidecar || !validName(sidecar.id) || !validName(sidecar.bin)) throw new Error('sidecars id/bin 名称非法');
    if (ids.has(sidecar.id) || bins.has(sidecar.bin)) throw new Error('sidecars id/bin 不得重复');
    ids.add(sidecar.id); bins.add(sidecar.bin);
    for (const [suffix, format, machine] of SIDECAR_TARGETS) {
      const name = `bin/${sidecar.bin}-${suffix}${suffix.startsWith('windows') ? '.exe' : ''}`;
      allowed.set(name, { format, machine });
    }
  }
  const actual = new Map();
  for (const file of files) {
    if (!allowed.has(file.name)) throw new Error(`bin/ 含未声明文件: ${file.name}`);
    if (actual.has(file.name)) throw new Error(`bin/ 含重复文件: ${file.name}`);
    actual.set(file.name, file);
  }
  for (const [name, { format, machine }] of allowed) {
    const file = actual.get(name);
    if (!file) throw new Error(`sidecars 合包缺少文件: ${name}`);
    verifyBinary(file.data, name, format, machine);
  }
}
