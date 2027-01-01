const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const inputOptions = [
  '-nostdin', '-hide_banner', '-protocol_whitelist', 'file',
  '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,mpeg,mpegts,flv'
];
const directContainer = /\.(mp4|m4v|mov)$/i;
const mp4Container = /\.(mp4|m4v)$/i;
const streamThreads = String(Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 2))));
const textSubtitles = new Set(['subrip', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']);
const sidecarFormats = new Map([['.srt', 'srt'], ['.vtt', 'webvtt'], ['.ass', 'ass'], ['.ssa', 'ass']]);
const languageNames = new Intl.DisplayNames('en', { type: 'language', fallback: 'none' });
const subtitleBytes = 4 * 1024 * 1024;
const segmentSeconds = 2;
const minimumStreamSpace = 512 * 1024 * 1024;
const abandonedStreamAge = 24 * 60 * 60 * 1000;

async function hasStreamSpace(directory) {
  const stat = await fs.statfs(directory).catch(() => null);
  return !stat || stat.bavail * stat.bsize >= minimumStreamSpace;
}

async function prepareStreamCache() {
  const directory = path.join(os.tmpdir(), 'cinevault-transcodes');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(directory)).isDirectory()) throw Error('Invalid CineVault stream cache.');
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^stream-[a-z0-9]{6}$/i.test(entry.name)) continue;
    const folder = path.join(directory, entry.name);
    const marker = path.join(folder, 'owner.json');
    try {
      const info = await fs.lstat(marker);
      if (!info.isFile() || info.size > 128 || Date.now() - info.mtimeMs < abandonedStreamAge) continue;
      const { pid } = JSON.parse(await fs.readFile(marker, 'utf8'));
      if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) continue;
      try { process.kill(pid, 0); }
      catch (error) {
        if (error.code === 'ESRCH') await fs.rm(folder, { recursive: true, force: true });
      }
    } catch { /* Only remove old, explicitly marked CineVault sessions from stopped processes. */ }
  }
  return directory;
}

function trackLanguage(value = '') {
  if (!/^(?!und$|unk$)[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/i.test(value)) return '';
  try { return Intl.getCanonicalLocales(value)[0].toLowerCase(); }
  catch { return ''; }
}

function trackLabel(kind, number, language, title) {
  let name = language.toUpperCase();
  try { if (language) name = languageNames.of(language) || name; } catch {}
  const description = title?.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 100);
  if (!description) return name || kind + ' ' + number;
  return name && name.toLowerCase() !== description.toLowerCase() ? description + ' · ' + name : description;
}

function readInputInfo(log) {
  const container = /^Input #0, ([a-z0-9_,]+), from /m.exec(log)?.[1];
  if (!container) return null;
  const streams = [...log.matchAll(/^ +Stream #0:(\d+)(?:\[[^\]\r\n]+\])?(?:\(([^)\r\n]+)\))?: (Video|Audio|Subtitle): ([^\r\n]+)((?:\r?\n(?! *Stream #) {4,}[^\r\n]*)*)/gm)]
    .map(([, id, language, kind, details, metadata]) => ({
      id: Number(id), language: trackLanguage(language), kind, details,
      title: /^\s*title\s*:\s*(.*)/im.exec(metadata)?.[1]
    }));
  const videos = streams.filter(stream => stream.kind === 'Video' && !stream.details.includes('(attached pic)'));
  const audio = streams.filter(stream => stream.kind === 'Audio').map((stream, index) => {
    const codec = /^\w+/.exec(stream.details)?.[0];
    const layout = /\bHz, ([^,]+)/.exec(stream.details)?.[1];
    const label = trackLabel('Audio', index + 1, stream.language, stream.title);
    return {
      id: stream.id, language: stream.language, codec,
      label: [label, codec?.toUpperCase(), layout].filter(Boolean).join(' · '),
      default: stream.details.includes('(default)'),
      compatible: /^aac \(LC\)/.test(stream.details) && /, (mono|stereo),/.test(stream.details)
    };
  });
  const subtitles = streams.filter(stream => stream.kind === 'Subtitle' && textSubtitles.has(/^\w+/.exec(stream.details)?.[0]))
    .map((stream, index) => {
      const forced = stream.details.includes('(forced)');
      const label = trackLabel('Subtitles', index + 1, stream.language, stream.title);
      return {
        id: 's' + stream.id, language: stream.language, label: forced ? label + ' · Forced' : label,
        default: stream.details.includes('(default)'), forced, stream: stream.id
      };
    });
  const video = videos[0]?.details || '';
  const resolution = /, (\d+)x(\d+)(?:[\s,]|$)/.exec(video);
  const width = Number(resolution?.[1]);
  const height = Number(resolution?.[2]);
  const frameRate = Number(/, (\d+(?:\.\d+)?) fps\b/.exec(video)?.[1]);
  const hdr = /\b(?:smpte2084|arib-std-b67)\b/.test(video);
  const interlaced = /\b(?:top first|bottom first|interlaced)\b/.test(video);
  const yuv420 = /, yuvj?420p(?:\(|,)/.test(video);
  const hevcTag = /\((hvc1|hev1) \/ /.exec(video)?.[1];
  const durationLine = /^\s*Duration: ([^,]+), [^\r\n]+/m.exec(log);
  const bitrate = Number(/bitrate: (\d+) kb\/s/.exec(durationLine?.[0] || '')?.[1]);
  const time = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(durationLine?.[1] || '');
  const duration = time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : null;
  return {
    container: container.split(','),
    videos: videos.length,
    audio, subtitles, duration, hdr, interlaced, frameRate, width, height, yuv420, hevcTag,
    hevc10: /^hevc \(Main 10\)/.test(video) && /, yuv420p10le(?:\(|,)/.test(video),
    videoCodec: /^\w+/.exec(video)?.[0],
    compatible4kAvc: /^h264\b/.test(video) && yuv420 && !hdr && !interlaced &&
      width <= 3840 && height <= 2160 && (width > 1920 || height > 1080) && frameRate > 0 && frameRate <= 60,
    compatibleVideo: /^h264\b/.test(video) && yuv420 && !hdr && !interlaced &&
      width <= 1920 && height <= 1080 && frameRate > 0 && frameRate <= 60 && bitrate > 0 && bitrate <= 12000
  };
}

async function inspectInput(executable, file, signal) {
  try {
    const { stderr } = await execFileAsync(executable, [
      ...inputOptions, '-probesize', '5000000', '-analyzeduration', '2000000', '-i', file
    ], { windowsHide: true, maxBuffer: 256 * 1024, timeout: 3500, signal });
    return readInputInfo(stderr);
  } catch (error) {
    // With no output filename, FFmpeg prints the input streams and exits with code 1.
    return error.code === 1 && typeof error.stderr === 'string' ? readInputInfo(error.stderr) : null;
  }
}

async function copyStart(executable, file, position, signal) {
  try {
    const { stdout } = await execFileAsync(executable, [
      ...inputOptions, '-loglevel', 'error', '-ss', String(position), '-noaccurate_seek', '-i', file,
      '-map', '0:V:0', '-c:v', 'copy', '-frames:v', '1', '-f', 'framecrc', 'pipe:1'
    ], { windowsHide: true, maxBuffer: 8192, timeout: 2000, signal });
    const timeBase = /^#tb 0: (\d+)\/(\d+)\s*$/m.exec(stdout);
    const firstPacket = /^0,\s*-?\d+,\s*(-?\d+),/m.exec(stdout);
    if (timeBase && firstPacket) {
      const origin = position + Number(firstPacket[1]) * Number(timeBase[1]) / Number(timeBase[2]);
      if (origin >= position - 8 && origin <= position + 0.05) return Math.max(0, origin);
    }
  } catch {}
  return null;
}

function shiftSubtitle(data, seconds) {
  const offset = Math.round(seconds * 1000);
  const milliseconds = time => Math.round(time.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0) * 1000);
  function format(ms) {
    const parts = [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60];
    return parts.map(part => String(part).padStart(2, '0')).join(':') + '.' + String(ms % 1000).padStart(3, '0');
  }
  const time = '(?:\\d{2,}:)?[0-5]\\d:[0-5]\\d\\.\\d{3}';
  const timing = new RegExp(`^(${time})[ \\t]+-->[ \\t]+(${time})([ \\t].*)?$`);
  return data.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/).flatMap((block, index) => {
    if (!index || /^(?:NOTE\b|STYLE\s|REGION\s)/.test(block)) return [block];
    const lines = block.split('\n');
    const timingLine = lines[0].includes('-->') ? 0 : 1;
    const range = timing.exec(lines[timingLine] || '');
    if (!range) return [block];
    const end = milliseconds(range[2]) - offset;
    if (end <= 0) return [];
    lines[timingLine] = format(Math.max(0, milliseconds(range[1]) - offset)) + ' --> ' + format(end) + (range[3] || '');
    return [lines.join('\n')];
  }).join('\n\n');
}

async function readSidecarDirectory(directory) {
  const entries = [];
  const files = await fs.opendir(directory);
  for await (const entry of files) {
    if (!entry.isFile()) continue;
    const extension = path.extname(entry.name).toLowerCase();
    const format = sidecarFormats.get(extension);
    if (!format) continue;
    const stem = entry.name.slice(0, -extension.length).toLowerCase();
    entries.push({ name: entry.name, extension, format, stem });
  }
  return entries;
}

function findSidecars(file, entries) {
  const directory = path.dirname(file);
  const base = path.basename(file, path.extname(file)).toLowerCase();
  const found = [];
  for (const { name, extension, format, stem } of entries) {
    if (stem !== base && !stem.startsWith(base + '.')) continue;
    const suffix = stem.slice(base.length + 1);
    const parts = suffix ? suffix.split('.') : [];
    const forced = parts.includes('forced');
    const defaultTrack = parts.includes('default');
    const hearingImpaired = parts.includes('sdh') || parts.includes('cc');
    const languageParts = parts.filter(part => !['forced', 'default', 'sdh', 'cc'].includes(part));
    const language = trackLanguage(languageParts[0]);
    if (languageParts.length > 1 || (languageParts.length && !language && !/^(und|unk)$/.test(languageParts[0]))) continue;
    const id = 'f' + createHash('sha256').update(name).digest('hex').slice(0, 24);
    const label = trackLabel('External subtitles', found.length + 1, language);
    const detail = [forced && 'Forced', hearingImpaired && 'SDH', extension.slice(1).toUpperCase()].filter(Boolean);
    found.push({
      id, language, label: label + ' · ' + detail.join(' · '),
      default: defaultTrack, forced, file: path.join(directory, name), format
    });
    if (found.length >= 32) break;
  }
  return found.sort((a, b) => a.file.localeCompare(b.file));
}

function canPlayOriginal(file, info, audio, capabilities) {
  if (!info) return directContainer.test(file);
  if (info.videos !== 1 || info.audio.length > 1) return false;
  if (directContainer.test(file) && info.container.includes('mp4') && (!audio || audio.compatible)) {
    if (info.compatibleVideo) return true;
    if (!mp4Container.test(file) || info.interlaced || !(info.width <= 3840 && info.height <= 2160 &&
      info.frameRate > 0 && info.frameRate <= 60)) return false;
    if (info.videoCodec === 'hevc') return Boolean(info.hevcTag && capabilities.has(info.hevcTag + (info.yuv420 ? '' : '10')) &&
      (info.yuv420 || info.hevc10) && (!info.hdr || capabilities.has('hdr')));
    if (info.hdr || !info.yuv420) return false;
    if (info.videoCodec === 'h264') return capabilities.has(info.frameRate > 30 ? 'avc4k60' : 'avc4k');
    if (info.videoCodec === 'av1') return capabilities.has('av1');
  }
  if (!/\.webm$/i.test(file) || !info.container.includes('webm') || !info.yuv420 || info.hdr || info.interlaced) return false;
  if (info.videoCodec !== 'vp8' && info.videoCodec !== 'vp9') return false;
  const format = audio ? `${info.videoCodec}-${audio.codec}` : info.videoCodec;
  return capabilities.has(format);
}

function videoConversion(info, lowBandwidth, television) {
  const compact = lowBandwidth && !television;
  const height = compact ? 720 : 1080;
  const width = compact ? 1280 : 1920;
  const maxFrameRate = lowBandwidth ? 30 : 60;
  const filters = [];
  if (info?.interlaced) filters.push('yadif=mode=send_frame:deint=interlaced');
  if (info?.frameRate > maxFrameRate) filters.push('fps=' + maxFrameRate);
  filters.push(`scale=w=min(${width}\\,iw):h=min(${height}\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2`);
  if (info?.hdr) {
    // Downscale in the source color space before converting to linear RGB for tone mapping.
    filters.push('zscale=transfer=linear:npl=100', 'format=gbrpf32le', 'zscale=primaries=bt709',
      'tonemap=tonemap=hable', 'zscale=transfer=bt709:matrix=bt709:range=limited');
  }
  return [
    '-vf', filters.join(','), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads:v', streamThreads,
    '-preset', 'veryfast', '-crf', lowBandwidth ? '24' : '21',
    '-maxrate', lowBandwidth ? (television ? '4M' : '2M') : '8M',
    '-bufsize', lowBandwidth ? (television ? '8M' : '4M') : '16M',
    '-force_key_frames', `expr:gte(t,n_forced*${segmentSeconds})`
  ];
}

function createMobileTranscode(executable, resolveFile) {
  const streams = new Map();
  let pending = Promise.resolve();
  const inputCache = new Map();
  const probing = new Set();
  const subtitleJobs = new Set();
  const subtitleCache = new Map();
  const sidecarDirectories = new Map();
  const controller = new AbortController();
  let streamCache;

  async function inputInfo(file) {
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw Error('This title is not a file.');
    const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    let cached = inputCache.get(file);
    if (cached?.stamp !== stamp) {
      const info = (async () => {
        while (probing.size >= 4) await Promise.race(probing);
        if (controller.signal.aborted) return null;
        const job = inspectInput(executable, file, controller.signal);
        probing.add(job);
        try { return await job; }
        finally { probing.delete(job); }
      })();
      cached = { stamp, info };
    }
    inputCache.delete(file);
    inputCache.set(file, cached);
    if (inputCache.size > 256) inputCache.delete(inputCache.keys().next().value);
    const info = await cached.info;
    if (!info && inputCache.get(file) === cached) inputCache.delete(file);
    return { info, stamp };
  }

  async function sidecarsFor(file) {
    const directory = path.dirname(file);
    const stat = await fs.stat(directory);
    const stamp = `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const now = Date.now();
    let cached = sidecarDirectories.get(directory);
    if (cached?.stamp !== stamp || now >= cached.expires) {
      cached = { stamp, expires: now + 5000, entries: readSidecarDirectory(directory) };
    }
    sidecarDirectories.delete(directory);
    sidecarDirectories.set(directory, cached);
    if (sidecarDirectories.size > 12) sidecarDirectories.delete(sidecarDirectories.keys().next().value);
    try {
      const entries = await cached.entries;
      if (entries.length > 8192 && sidecarDirectories.get(directory) === cached) sidecarDirectories.delete(directory);
      return findSidecars(file, entries);
    } catch (error) {
      if (sidecarDirectories.get(directory) === cached) sidecarDirectories.delete(directory);
      throw error;
    }
  }

  async function trackInfo(requestedFile) {
    // Discover sidecars from the canonical directory so Windows short paths
    // and directory aliases resolve to the same file at validation time.
    const file = await fs.realpath(await resolveFile(requestedFile));
    const [{ info, stamp }, sidecars] = await Promise.all([
      inputInfo(file), sidecarsFor(file).catch(() => [])
    ]);
    return { file, stamp, info, subtitles: [...(info?.subtitles || []), ...sidecars] };
  }

  async function tracks(requestedFile) {
    const { info, subtitles } = await trackInfo(requestedFile);
    return {
      audio: (info?.audio || []).map(({ id, label, language, default: defaultTrack }) =>
        ({ id, label, language, default: defaultTrack })),
      subtitles: subtitles.map(({ id, label, language, default: defaultTrack, forced }) =>
        ({ id, label, language, default: defaultTrack, forced })),
      duration: info?.duration ?? null
    };
  }

  async function subtitle(requestedFile, id) {
    const { file, stamp, subtitles } = await trackInfo(requestedFile);
    const track = subtitles.find(candidate => candidate.id === id);
    if (!track) return null;

    let source = file;
    let sourceStamp = stamp;
    if (track.file) {
      const stat = await fs.lstat(track.file);
      if (!stat.isFile() || stat.size > subtitleBytes) return null;
      source = await fs.realpath(track.file);
      if (path.relative(track.file, source)) return null;
      sourceStamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    }
    const cacheKey = JSON.stringify([file, sourceStamp, id]);
    let cached = subtitleCache.get(cacheKey);
    if (!cached) {
      cached = (async () => {
        while (subtitleJobs.size >= 2) await Promise.race(subtitleJobs);
        if (controller.signal.aborted) return null;
        const job = execFileAsync(executable, [
          ...inputOptions, '-loglevel', 'error',
          ...(track.format ? ['-format_whitelist', track.format, '-f', track.format] : []),
          '-i', source, '-map', track.file ? '0:s:0' : '0:' + track.stream,
          '-c:s', 'webvtt', '-f', 'webvtt', 'pipe:1'
        ], { windowsHide: true, maxBuffer: subtitleBytes, timeout: 45000, signal: controller.signal })
          .then(({ stdout }) => stdout.startsWith('WEBVTT') ? stdout : null, () => null);
        subtitleJobs.add(job);
        try { return await job; }
        finally { subtitleJobs.delete(job); }
      })();
    }
    subtitleCache.delete(cacheKey);
    subtitleCache.set(cacheKey, cached);
    if (subtitleCache.size > 8) subtitleCache.delete(subtitleCache.keys().next().value);
    const data = await cached;
    if (!data && subtitleCache.get(cacheKey) === cached) subtitleCache.delete(cacheKey);
    return data;
  }

  async function clear(job) {
    clearTimeout(job.idle);
    clearInterval(job.storageTimer);
    if (!job.finished) job.child.kill();
    await job.done;
    await (job.removing ??= fs.rm(job.directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
      .catch(error => { job.removing = undefined; throw error; }));
  }

  function touch(job, waiting = false) {
    clearTimeout(job.idle);
    job.idle = setTimeout(() => {
      void stop(job.token).catch(() => {});
    }, waiting ? 90_000 : 10 * 60_000);
    job.idle.unref();
  }

  function serialize(action) {
    const result = pending.then(action);
    pending = result.catch(() => {});
    return result;
  }

  function stop(token) {
    if (!token) controller.abort();
    return serialize(async () => {
      const stopped = token ? [streams.get(token)].filter(Boolean) : [...streams.values()];
      for (const job of stopped) streams.delete(job.token);
      await Promise.all(stopped.map(clear));
    });
  }

  async function start(requestedFile, preference, audioId, capabilities = new Set(), position = 0, signal) {
    const file = await fs.realpath(await resolveFile(requestedFile));
    const { info } = await inputInfo(file);
    if (controller.signal.aborted || signal?.aborted) return null;
    const selectedAudio = audioId === undefined ? info?.audio.find(track => track.default) || info?.audio[0]
      : info?.audio.find(track => track.id === audioId);
    if (audioId !== undefined && !selectedAudio) return null;
    if (preference === 'direct' && canPlayOriginal(file, info, selectedAudio, capabilities)) return { mode: 'direct' };
    const lowBandwidth = preference === 'low-bandwidth';
    const television = capabilities.has('tv');
    const compatible4kAvc = television && info?.compatible4kAvc &&
      capabilities.has(info.frameRate > 30 ? 'avc4k60' : 'avc4k');
    const startAt = Math.max(0, Math.min(position, Number.isFinite(info?.duration) ? info.duration - 1 : position));
    const copyAudio = !lowBandwidth && preference !== 'compatibility' &&
      (selectedAudio ? selectedAudio.compatible : Boolean(info));
    return serialize(async () => {
      if (controller.signal.aborted || signal?.aborted) return null;
      if ([...streams.values()].filter(job => !job.storageFailure).length >= 2) return { busy: true };
      const cache = await (streamCache ??= prepareStreamCache().catch(error => {
        streamCache = undefined;
        throw error;
      }));
      if (!await hasStreamSpace(cache)) return { storageFailure: true };
      if (controller.signal.aborted || signal?.aborted) return null;
      let offset = startAt;
      let convertVideo = lowBandwidth || preference === 'compatibility' || !(info?.compatibleVideo || compatible4kAvc);
      if (startAt && !convertVideo) {
        // Stream copy includes preroll from a keyframe. Return its source time for accurate seeking and subtitles.
        const keyframe = await copyStart(executable, file, startAt, signal || controller.signal);
        if (controller.signal.aborted || signal?.aborted) return null;
        if (keyframe === null) convertVideo = true;
        else offset = keyframe;
      }
      const mode = convertVideo ? 'transcode' : copyAudio ? 'remux' : 'audio';
      const directory = await fs.mkdtemp(path.join(cache, 'stream-'));
      try {
        await fs.writeFile(path.join(directory, 'owner.json'), JSON.stringify({ pid: process.pid }), { mode: 0o600 });
      } catch (error) {
        await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
      if (controller.signal.aborted || signal?.aborted) {
        await fs.rm(directory, { recursive: true, force: true });
        return null;
      }
      const videoOptions = convertVideo ? videoConversion(info, lowBandwidth, television) : ['-c:v', 'copy'];
      // Trim audio and video together on an accurate seek. Stream-copied audio would retain the prior GOP's preroll.
      const audioOptions = copyAudio && !(startAt && convertVideo) ? ['-c:a', 'copy']
        : ['-c:a', 'aac', '-ac', '2', '-b:a', lowBandwidth ? '96k' : '160k'];
      const child = spawn(executable, [
        ...inputOptions, '-loglevel', 'error', '-threads:v', streamThreads, '-filter_threads', streamThreads,
        ...(startAt ? ['-ss', String(startAt), ...(convertVideo ? [] : ['-noaccurate_seek'])] : []),
        '-i', file, '-map', '0:V:0', '-map', selectedAudio ? '0:' + selectedAudio.id : '0:a:0?',
        ...videoOptions, ...audioOptions,
        '-f', 'hls', '-hls_time', String(segmentSeconds), '-hls_playlist_type', 'event',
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
          job.finished = true;
          clearInterval(job.storageTimer);
          if (code !== 0) job.error ||= 'The PC could not convert this video for playback.';
          resolve();
        });
      });
      streams.set(job.token, job);
      let checkingStorage = false;
      job.storageTimer = setInterval(async () => {
        if (checkingStorage) return;
        checkingStorage = true;
        try {
          if (await hasStreamSpace(cache) || job.finished || streams.get(job.token) !== job) return;
          job.storageFailure = true;
          job.error = 'The PC ran low on free space while converting this video. Free up space and retry.';
          await clear(job).catch(() => {});
          if (streams.get(job.token) === job) touch(job, true);
        } finally { checkingStorage = false; }
      }, 3000);
      job.storageTimer.unref();
      touch(job, true);
      return { token: job.token, mode, duration: info?.duration ?? null, offset: Math.round(offset * 1000) / 1000,
        ...(lowBandwidth ? { quality: 'low-bandwidth' } : {}) };
    });
  }

  async function asset(token, name, checkOnly = false) {
    const job = streams.get(token);
    if (!job) return null;
    touch(job);
    if (job.error) return { error: job.error, status: job.storageFailure ? 507 : 422 };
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

  return { start, stop, asset, tracks, subtitle };
}

module.exports = { createMobileTranscode, shiftSubtitle };
