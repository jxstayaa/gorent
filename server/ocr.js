import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { mkdtemp, copyFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// Isolate image decoding/OCR so an unreadable image or a timeout cannot stop the API.
export async function recognizeId(document) {
  const require = createRequire(import.meta.url);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gorent-ocr-'));
  let child, exited;
  try {
    await Promise.all(['eng', 'ara'].map((code) => copyFile(require.resolve(`@tesseract.js-data/${code}/4.0.0_best_int/${code}.traineddata.gz`), path.join(dir, `${code}.traineddata.gz`))));
    return await new Promise((resolve, reject) => {
      child = fork(fileURLToPath(new URL('./ocr-process.js', import.meta.url)), [], {
        windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: ['--max-old-space-size=512'],
      });
      exited = new Promise((resolveExit) => child.once('exit', resolveExit));
      let settled = false;
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve(result);
      };
      // Several passes, and more orientations for sideways photos, take longer than one read.
      const timer = setTimeout(() => finish(new Error('ID extraction timed out')), 180000);
      child.once('error', (e) => finish(e));
      child.once('exit', () => finish(new Error('ID extraction failed')));
      child.once('message', (message) => {
        if (message.error) finish(new Error('ID extraction failed'));
        else finish(null, { text: message.text, fields: message.fields });
      });
      child.send({ data: document.data, langPath: dir }, (error) => { if (error) finish(error); });
    });
  } finally {
    if (child?.pid && child.exitCode == null) { child.kill(); await exited; }
    if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('gorent-ocr-')) await rm(dir, { recursive: true, force: true });
  }
}
