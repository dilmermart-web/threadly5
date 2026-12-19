// Server-side poster thumbnail: grabs one frame from an uploaded clip (used when the uploader didn't pick a poster
// and the browser didn't generate one). Best effort: any failure returns null and the thread just shows the film-strip icon.
const { execFile } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
let ffmpeg = null;
try { ffmpeg = require('@ffmpeg-installer/ffmpeg').path; } catch { /* not installed on this platform */ }
exports.enabled = () => !!ffmpeg;
exports.frame = async (buffer, ext, seconds) => {
  if (!ffmpeg) return null;
  const base = path.join(os.tmpdir(), 'thr-' + crypto.randomUUID()), inp = base + '.' + (ext === 'webm' ? 'webm' : 'mp4'), out = base + '.jpg';
  try {
    await fs.promises.writeFile(inp, buffer);
    const at = String(Math.min(2, Math.max(0, (+seconds || 2) / 2)));
    await new Promise((ok, no) => execFile(ffmpeg, ['-y', '-v', 'error', '-ss', at, '-i', inp, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '5', out],
      { timeout: 15000 }, e => e ? no(e) : ok()));
    const b = await fs.promises.readFile(out);
    return b.length > 0 && b.length < 1000000 ? b : null; // poster limit is 1 MB
  } catch { return null; }
  finally { fs.promises.unlink(inp).catch(() => {}); fs.promises.unlink(out).catch(() => {}); }
};
