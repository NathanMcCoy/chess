// The aura replay's songs: whatever audio files are in the data folder's songs/ (DATA_DIR/songs), not part
// of the site's code. GET /api/songs lists them, GET /songs/<file> plays one.
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

const TYPES = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.webm': 'audio/webm', '.wav': 'audio/wav', '.flac': 'audio/flac' };
const BIGGEST = 30e6;

export function makeSongs(dir) {
  async function list() {
    if (!dir) return [];
    try {
      const files = (await readdir(dir, { withFileTypes: true })).filter(f => f.isFile() && TYPES[extname(f.name).toLowerCase()]);
      return files.map(f => ({ file: f.name, title: f.name.slice(0, -extname(f.name).length) })).sort((a, b) => a.title.localeCompare(b.title));
    } catch { return []; }   // no such folder: no songs
  }
  return {
    list,
    // One file, by a name on the list (so nothing else in the data folder can be asked for)
    async read(name) {
      if (!(await list()).some(s => s.file === name)) return null;
      const full = join(dir, name), info = await stat(full);
      if (info.size > BIGGEST) return null;
      return { type: TYPES[extname(name).toLowerCase()], size: info.size, tag: `W/"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`, body: () => readFile(full) };
    },
  };
}
