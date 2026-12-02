const { spawn } = require('node:child_process');
const path = require('node:path');

const electron = require.resolve('electron/cli.js');
const child = spawn(process.execPath, [electron, '.'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, WARISAT_PROFILE: 'vypn-lab' },
    stdio: 'inherit'
});
child.on('exit', code => process.exitCode = code ?? 0);
