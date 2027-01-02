const path = require('node:path');
const { startBootHost } = require('./boot-streaming');

const [directory, ffmpeg] = process.argv.slice(2);
if (!path.isAbsolute(directory || '') || !path.isAbsolute(ffmpeg || '')) {
  throw Error('CineVault needs local profile and runtime directories.');
}

function exit(error) {
  if (error) process.stderr.write('CineVault startup host: ' + error.message + '\n');
  process.exitCode = error ? 1 : 0;
}

startBootHost(directory, ffmpeg, { onExit: exit }).then(host => {
  if (!host) return;
  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => void host.stop().catch(exit));
}).catch(exit);
