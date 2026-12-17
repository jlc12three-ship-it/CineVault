const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

function createMobileTranscode(executable, resolveFile) {
  let current;
  let pending = Promise.resolve();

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

  function start(requestedFile) {
    return serialize(async () => {
      const file = await resolveFile(requestedFile);
      if (current) {
        const previous = current;
        current = undefined;
        await clear(previous);
      }
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cinevault-mobile-'));
      const child = spawn(executable, [
        '-nostdin', '-hide_banner', '-loglevel', 'error',
        '-protocol_whitelist', 'file',
        '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,mpeg,mpegts,flv',
        '-i', file, '-map', '0:V:0', '-map', '0:a:0?',
        '-vf', 'scale=w=min(1920\\,iw):h=min(1080\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '22',
        '-maxrate', '6M', '-bufsize', '12M', '-force_key_frames', 'expr:gte(t,n_forced*4)',
        '-c:a', 'aac', '-ac', '2', '-b:a', '160k',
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
      return job.token;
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
