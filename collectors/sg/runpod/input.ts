import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export async function boundedInput(path: string, maximum: number, privateFile = true) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = await file.stat();
    if (
      !stats.isFile() ||
      stats.nlink !== 1 ||
      (privateFile && (stats.uid !== process.getuid?.() || (stats.mode & 0o7777) !== 0o600)) ||
      stats.size < 1 ||
      stats.size > maximum
    )
      throw Error('Invalid private input');
    // Bound the actual read even if the file grows after stat.
    const bytes = Buffer.alloc(stats.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const { bytesRead } = await file.read(bytes, used, bytes.length - used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used !== stats.size) throw Error('Unstable input');
    return bytes.subarray(0, used);
  } finally {
    await file.close();
  }
}
