'use strict';
/**
 * 對外公開的指令（share、line:tunnel）結束時一定要收乾淨：
 *   - Ctrl+C、關閉終端機視窗：收到訊號就結束
 *   - 終端機或 npm 被強制結束：Windows 上不會有任何訊號，而且 npm 中間隔了一層 cmd.exe，
 *     這個程序會變成孤兒繼續對外，所以定期確認啟動它的程序還在不在
 */
function onShutdown(stop, { everyMs = 1000 } = {}) {
  let done = false;
  const once = () => { if (done) return; done = true; stop(); };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    try { process.on(sig, once); } catch { /* 這個系統沒有這種訊號 */ }
  }
  const parent = process.ppid;
  const alive = () => {
    if (process.ppid !== parent) return false; // Linux、macOS：父程序結束後會改掛到別的程序
    try { process.kill(parent, 0); return true; } catch (err) { return err.code === 'EPERM'; }
  };
  setInterval(() => { if (!alive()) once(); }, everyMs).unref();
}

module.exports = { onShutdown };
