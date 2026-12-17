const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const inputOptions = [
  '-nostdin', '-hide_banner', '-protocol_whitelist', 'file',
  '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,mpeg,mpegts,flv'
];
const directContainer = /\.(mp4|m4v|mov)$/i;

function readInputInfo(log) {
  const container = /^Input #0, ([a-z0-9_,]+), from /m.exec(log)?.[1];
  if (!container) return null;
  const streams = [...log.matchAll(/^\s*Stream #0:\d+[^\r\n]*?: (Video|Audio): ([^\r\n]+)/gm)];
  const videos = streams.filter(([, type, info]) => type === 'Video' && !info.includes('(attached pic)'));
  const audios = streams.filter(([, type]) => type === 'Audio');
  const video = videos[0]?.[2] || '';
  const audio = audios[0]?.[2] || '';
  const resolution = /, (\d+)x(\d+)(?:[\s,]|$)/.exec(video);
  const frameRate = Number(/, (\d+(?:\.\d+)?) fps\b/.exec(video)?.[1]);
  const bitrate = Number(/^\s*Duration: [^\r\n]+?bitrate: (\d+) kb\/s/m.exec(log)?.[1]);
  return {
    container: container.split(','),
    videos: videos.length,
    audios: audios.length,
    compatibleVideo: /^h264\b/.test(video) && /, yuv420p(?:\(|,)/.test(video) &&
      resolution && Number(resolution[1]) <= 1920 && Number(resolution[2]) <= 1080 &&
      frameRate > 0 && frameRate <= 60 && bitrate > 0 && bitrate <= 12000,
    compatibleAudio: !audio || (/^aac \(LC\)/.test(audio) && /, (mono|stereo),/.test(audio))
  };
}

async function inspectInput(executable, file) {
  try {
    const { stderr } = await execFileAsync(executable, [
      ...inputOptions, '-probesize', '5000000', '-analyzeduration', '2000000', '-i', file
    ], { windowsHide: true, maxBuffer: 256 * 1024, timeout: 3500 });
    return readInputInfo(stderr);
  } catch (error) {
    // With no output filename, FFmpeg prints the input streams and exits with code 1.
    return error.code === 1 && typeof error.stderr === 'string' ? readInputInfo(error.stderr) : null;
  }
}

function createMobileTranscode(executable, resolveFile) {
  let current;
  let pending = Promise.resolve();
  const inputCache = new Map();

  async function playbackMode(file, preference) {
    if (preference === 'compatibility') return 'transcode';
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw Error('This title is not a file.');
    const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    let cached = inputCache.get(file);
    if (cached?.stamp !== stamp) {
      cached = { stamp, info: await inspectInput(executable, file) };
    }
    inputCache.delete(file);
    if (cached.info) inputCache.set(file, cached);
    if (inputCache.size > 256) inputCache.delete(inputCache.keys().next().value);

    const { info } = cached;
    if (preference === 'direct' && directContainer.test(file) && (!info ||
        (info.compatibleVideo && info.compatibleAudio && info.container.includes('mp4') &&
          info.videos === 1 && info.audios <= 1))) return 'direct';
    if (!info?.compatibleVideo) return 'transcode';
    return info.compatibleAudio ? 'remux' : 'audio';
  }

  async function clear(job) {
    clearTimeout(job.idle);
    job.child.kill();
    await job.done;
    await fs.rm(job.directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }

  function touch(job) {
    clearTimeout(job.idle);
    job.idle = setTimeout(() => {
      void stop(job.token).catch(() => {});
    }, 10 * 60_000);
    job.idle.unref();
  }

  function serialize(action) {
    const result = pending.then(action);
    pending = result.catch(() => {});
    return result;
  }

  function stop(token) {
    return serialize(async () => {
      if (!current || (token && current.token !== token)) return;
      const job = current;
      current = undefined;
      await clear(job);
    });
  }

  function start(requestedFile, preference) {
    return serialize(async () => {
      const file = await resolveFile(requestedFile);
      const mode = await playbackMode(file, preference);
      if (mode === 'direct') return { mode };
      if (current) {
        const previous = current;
        current = undefined;
        await clear(previous);
      }
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cinevault-mobile-'));
      const videoOptions = mode === 'transcode' ? [
        '-vf', 'scale=w=min(1920\\,iw):h=min(1080\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '22',
        '-maxrate', '6M', '-bufsize', '12M', '-force_key_frames', 'expr:gte(t,n_forced*4)'
      ] : ['-c:v', 'copy'];
      const audioOptions = mode === 'remux' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-ac', '2', '-b:a', '160k'];
      const child = spawn(executable, [
        ...inputOptions, '-loglevel', 'error',
        '-i', file, '-map', '0:V:0', '-map', '0:a:0?',
        ...videoOptions, ...audioOptions,
        '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'event',
        '-hls_flags', 'independent_segments+temp_file', '-hls_segment_filename', 'part-%06d.ts', 'index.m3u8'
      ], { cwd: directory, windowsHide: true, stdio: 'ignore' });
      const job = { token: randomUUID(), directory, child };
      job.done = new Promise(resolve => {
        child.once('error', error => {
          job.error = error.code === 'ENOENT'
            ? 'The Windows streaming runtime is missing. Install the latest CineVault setup on your PC.'
            : 'The PC could not start the mobile stream.';
        });
        child.once('close', code => {
          if (code !== 0) job.error ||= 'The PC could not convert this video for playback.';
          resolve();
        });
      });
      current = job;
      touch(job);
      return { token: job.token, mode };
    });
  }

  async function asset(token, name, checkOnly = false) {
    const job = current;
    if (job?.token !== token) return null;
    touch(job);
    if (job.error) return { error: job.error };
    const file = path.join(job.directory, name);
    try {
      if (checkOnly) {
        await fs.access(file);
        return { pending: false };
      }
      return { data: await fs.readFile(file) };
    } catch (error) {
      if (error.code === 'ENOENT') return { pending: true };
      throw error;
    }
  }

  return { start, stop, asset };
}

module.exports = { createMobileTranscode };
