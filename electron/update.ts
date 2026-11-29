import { app, ipcMain, net } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { STORE_BUILD } from './flags';

/**
 * 업데이트 (윈도우 설치판): GitHub 의 최신 릴리스 정보를 읽고, 사용자가 고르면 설치 파일을 받아 조용히 설치한 뒤 다시 실행한다.
 * 스토어판은 스토어가 업데이트하므로 하지 않는다. 화면(src/update.ts)이 새 버전인지 판단한다.
 */
const RELEASES_API = 'https://api.github.com/repos/MinaryHub/Kite-Writer/releases/latest';
/** 받을 수 있는 설치 파일 주소 (이 저장소 릴리스의 exe 만) */
const EXE_URL = /^https:\/\/github\.com\/MinaryHub\/Kite-Writer\/releases\/download\/v\d+\.\d+\.\d+\/[\w.%-]+\.exe$/;
const MAX_BYTES = 400 * 1024 * 1024;

const supported = () => process.platform === 'win32' && !STORE_BUILD && app.isPackaged;

export function setupUpdate() {
  ipcMain.handle('update:check', async () => {
    if (!supported()) return { supported: false };
    const res = await net.fetch(RELEASES_API, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Kite-Writer' } });
    if (!res.ok) throw new Error(`업데이트 정보를 읽지 못했습니다 (${res.status})`);
    const text = await res.text();
    if (text.length > 2_000_000) throw new Error('업데이트 정보가 너무 큽니다.');
    return { supported: true, json: JSON.parse(text) };
  });

  let busy = false;
  ipcMain.handle('update:install', async (e, url: string) => {
    if (!supported()) throw new Error('이 판은 앱 안에서 업데이트하지 않습니다.');
    if (typeof url !== 'string' || !EXE_URL.test(url)) throw new Error('설치 파일 주소가 올바르지 않습니다.');
    if (busy) return false;
    busy = true;
    try {
      const res = await net.fetch(url);
      if (!res.ok || !res.body) throw new Error(`설치 파일을 받지 못했습니다 (${res.status})`);
      const total = Number(res.headers.get('content-length')) || 0;
      if (total > MAX_BYTES) throw new Error('설치 파일이 너무 큽니다.');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-update-'));
      const file = path.join(dir, decodeURIComponent(url.split('/').pop() || 'Kite-Setup.exe').replace(/[^\w.-]/g, '_'));
      const out = fs.createWriteStream(file);
      let got = 0;
      let lastSent = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.byteLength;
        if (got > MAX_BYTES) throw new Error('설치 파일이 너무 큽니다.');
        if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
        const now = Date.now();
        if (total && now - lastSent > 300) {
          lastSent = now;
          e.sender.send('update:progress', got / total);
        }
      }
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
      if (total && got !== total) throw new Error('설치 파일을 끝까지 받지 못했습니다.');
      // 조용히 설치(/S)하고 끝나면 다시 실행(--force-run). 설치 프로그램이 Kite 가 끝나기를 기다리도록 바로 끝낸다
      spawn(file, ['/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
      setTimeout(() => app.quit(), 500);
      return true;
    } finally {
      busy = false;
    }
  });
}
