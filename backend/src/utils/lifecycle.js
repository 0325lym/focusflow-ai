'use strict';
/**
 * 對外公開的指令（share、line:tunnel）結束時一定要收乾淨：
 *   - Ctrl+C、關閉終端機視窗：收到訊號就結束
 *   - 終端機或 npm 被強制結束：不會有任何訊號，而 npm 和這個程序之間還隔了一層 shell，
 *     這個程序會變成孤兒繼續對外，所以定期確認啟動它的程序還在不在。
 *     Windows 的 cmd.exe 會跟著 npm 一起結束，看父程序就夠；
 *     Linux、macOS 的 sh 會繼續活著，還要往上多看一層
 */
const { execFileSync } = require('node:child_process');

const exists = (pid) => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
};

/** 父程序的父程序（只用在 Linux、macOS；查不到就不看這一層） */
function grandparentPid(parent) {
  if (process.platform === 'win32') return null;
  try {
    const pid = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(parent)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    return pid > 1 ? pid : null;
  } catch { return null; }
}

function onShutdown(stop, { everyMs = 1000 } = {}) {
  let done = false;
  const once = () => { if (done) return; done = true; stop(); };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    try { process.on(sig, once); } catch { /* 這個系統沒有這種訊號 */ }
  }
  const parent = process.ppid;
  const launcher = grandparentPid(parent);
  const alive = () => process.ppid === parent // Linux、macOS：父程序結束後會改掛到別的程序
    && exists(parent) && (launcher === null || exists(launcher));
  setInterval(() => { if (!alive()) once(); }, everyMs).unref();
}

module.exports = { onShutdown };
