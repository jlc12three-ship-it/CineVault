const path = require('node:path');
const { startBootHost } = require('./boot-streaming');

const [directory, ffmpeg, parent] = process.argv.slice(2);
const supervisorId = Number(parent);
if (!path.isAbsolute(directory || '') || !path.isAbsolute(ffmpeg || '') ||
    !Number.isSafeInteger(supervisorId) || supervisorId <= 0) {
  throw Error('CineVault needs local profile and runtime directories and a startup supervisor.');
}

let supervisorWatch;
function exit(error) {
  clearInterval(supervisorWatch);
  if (error) process.stderr.write('CineVault startup host: ' + error.message + '\n');
  process.exitCode = error ? 1 : 0;
}

startBootHost(directory, ffmpeg, { onExit: exit }).then(host => {
  if (!host) return;
  const stop = () => {
    clearInterval(supervisorWatch);
    void host.stop().catch(exit);
  };
  // Task Scheduler can terminate the PowerShell action without stopping its child.
  // Shut down with the supervisor so a task restart never inherits a stale listener.
  supervisorWatch = setInterval(() => {
    try {
      process.kill(supervisorId, 0);
    } catch {
      stop();
    }
  }, 750);
  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, stop);
}).catch(exit);
