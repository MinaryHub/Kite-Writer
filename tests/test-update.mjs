// 업데이트 알림: 버전 비교, GitHub 릴리스 응답에서 기기에 맞는 파일 고르기, 다른 저장소·이상한 주소 거르기, 하루 한 번
//   node tests/test-update.mjs
import { load } from './harness.mjs';
const u = await load('src/update.ts');

let failed = 0;
const ok = (cond, label, extra = '') => {
  if (!cond) failed++;
  console.log((cond ? 'OK   ' : 'FAIL ') + label + (cond ? '' : ' ' + extra));
};

ok(u.isNewer('1.5.10', '1.5.9') && u.isNewer('v2.0.0', '1.9.9') && !u.isNewer('1.5.4', '1.5.4') && !u.isNewer('1.5.3', '1.5.4') && !u.isNewer('abc', '1.0.0'), '버전 비교 (자리마다 수로)');

const D = 'https://github.com/MinaryHub/Kite-Writer/releases/download/v1.5.5/';
const rel = {
  tag_name: 'v1.5.5',
  html_url: 'https://github.com/MinaryHub/Kite-Writer/releases/tag/v1.5.5',
  body: '바뀐 것',
  draft: false,
  prerelease: false,
  assets: [
    { name: 'Kite-1.5.5-release.aab', browser_download_url: D + 'Kite-1.5.5-release.aab', size: 7 },
    { name: 'Kite-1.5.5-debug.apk', browser_download_url: D + 'Kite-1.5.5-debug.apk', size: 9 },
    { name: 'Kite-1.5.5-release.apk', browser_download_url: D + 'Kite-1.5.5-release.apk', size: 8 },
    { name: 'Kite.1.5.5.appx', browser_download_url: D + 'Kite.1.5.5.appx', size: 170 },
    { name: 'Kite.Setup.1.5.5.exe', browser_download_url: D + 'Kite.Setup.1.5.5.exe', size: 118 },
  ],
};
const a = u.parseRelease(rel, 'android');
ok(a.version === '1.5.5' && a.asset.name === 'Kite-1.5.5-release.apk', '안드로이드: 서명한 release APK 를 고른다', JSON.stringify(a.asset));
const w = u.parseRelease(rel, 'windows');
ok(w.asset.name === 'Kite.Setup.1.5.5.exe' && w.page.endsWith('/tag/v1.5.5'), '윈도우: 설치 파일(exe), 릴리스 페이지');
ok(u.parseRelease({ ...rel, draft: true }, 'android') === null && u.parseRelease({ ...rel, prerelease: true }, 'android') === null && u.parseRelease({ ...rel, tag_name: 'nightly' }, 'android') === null, '초안·미리 보기·버전 아닌 태그는 무시');
const evil = u.parseRelease({ ...rel, html_url: 'https://evil.example/x', assets: [{ name: 'Kite.Setup.1.5.5.exe', browser_download_url: 'https://evil.example/Kite.Setup.1.5.5.exe' }, { name: 'Kite-1.5.5-release.apk', browser_download_url: 'https://github.com/other/repo/releases/download/v1.5.5/Kite-1.5.5-release.apk' }] }, 'windows');
ok(evil.asset === null && evil.page === 'https://github.com/MinaryHub/Kite-Writer/releases/latest', '이 저장소의 릴리스 파일이 아닌 주소는 받지 않는다');
ok(u.parseRelease(null, 'android') === null && u.parseRelease({ tag_name: 'v1.5.5' }, 'android').asset === null, '망가진 응답');

// 하루 한 번
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
const now = Date.now();
ok(u.dueForCheck(now), '처음에는 확인한다');
u.markChecked(now);
ok(!u.dueForCheck(now + 3600e3) && u.dueForCheck(now + 25 * 3600e3), '확인한 뒤 하루 동안은 다시 확인하지 않는다');
u.skipVersion('1.5.5');
ok(u.skippedVersion() === '1.5.5', '건너뛴 버전 기억');

console.log(failed ? `${failed}개 실패` : '모두 통과');
process.exit(failed ? 1 : 0);
