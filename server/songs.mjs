// The aura replay's songs: whatever audio files are in the data folder's songs/ (DATA_DIR/songs), not part
// of the site's code. GET /api/songs lists them, GET /songs/<file> plays one. A songs.json beside them can say who
// made each, for the page to show: { "<file>": { title, artist, url, license, licenseUrl } }
// And a charts.json what each sounds like, for choosing one (tools/chart-songs.mjs)
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

const TYPES = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.webm': 'audio/webm', '.wav': 'audio/wav', '.flac': 'audio/flac' };
const BIGGEST = 30e6;

export function makeSongs(dir) {
  async function list() {
    if (!dir) return [];
    try {
      const files = (await readdir(dir, { withFileTypes: true })).filter(f => f.isFile() && TYPES[extname(f.name).toLowerCase()]);
      let about = {};
      try { about = JSON.parse(await readFile(join(dir, 'songs.json'), 'utf8')) || {}; } catch { /* none, or not readable: just their names */ }
      let charts = {};
      try { charts = JSON.parse(await readFile(join(dir, 'charts.json'), 'utf8')) || {}; } catch { /* none: one is picked at random */ }
      return files.map(f => ({ title: f.name.slice(0, -extname(f.name).length), ...about[f.name], file: f.name, ...(charts[f.name] && { chart: charts[f.name] }) })).sort((a, b) => String(a.title).localeCompare(String(b.title)));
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
