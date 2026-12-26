// Hears every song in a folder once, and writes what it heard to charts.json beside them, so that the aura replay
// can choose the song that fits a game before fetching any (site/js/beats.js). Run it after changing the songs:
//   node tools/chart-songs.mjs <folder with the songs>
// It needs Google Chrome, which can decode mp3s. A song without a chart still plays, but is only picked when none has one.
import { createServer } from 'node:http';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const folder = process.argv[2];
if (!folder) { console.error('Usage: node tools/chart-songs.mjs <folder with the songs>'); process.exit(1); }
const files = readdirSync(folder).filter(f => /\.(mp3|m4a|ogg|opus|webm|wav|flac)$/i.test(f)).sort();
const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url);
  if (path === '/') return res.setHeader('Content-Type', 'text/html').end('<p>');
  if (path === '/beats.js') return res.setHeader('Content-Type', 'text/javascript').end(readFileSync(new URL('../site/js/beats.js', import.meta.url)));
  if (files.includes(path.slice(1))) return res.end(readFileSync(join(folder, path.slice(1))));
  res.writeHead(404).end();
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ channel: 'chrome' }), charts = {}, todo = [...files];
await Promise.all([0, 1, 2, 3].map(async () => {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  for (let file; (file = todo.shift());) {
    charts[file] = await page.evaluate(async file => {
      const { listen, toChart, monoOf } = await import('/beats.js');
      const buffer = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await (await fetch(`/${encodeURIComponent(file)}`)).arrayBuffer());
      return toChart(listen(monoOf(buffer), buffer.sampleRate));
    }, file);
  }
}));
await browser.close();
server.close();
writeFileSync(join(folder, 'charts.json'), `{\n${files.map(f => `${JSON.stringify(f)}: ${JSON.stringify(charts[f])}`).join(',\n')}\n}\n`);
for (const f of files) console.log(`${f}: ${charts[f].beat} s a beat, drops at ${charts[f].drops.map((d, i) => `${Math.round(charts[f].first + d * charts[f].beat)} s (${charts[f].power[i]})`).join(', ') || 'none'}`);
