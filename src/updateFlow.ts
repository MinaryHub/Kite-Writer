import { app } from './app/controller';
import { platform } from './platform';
import { dueForCheck, isNewer, markChecked, parseRelease, skippedVersion, skipVersion } from './update';

let running = false;

/**
 * 업데이트 확인. manual: 도구 → 업데이트 확인 (결과를 늘 알리고, 건너뛴 버전·하루 한 번 제한을 따르지 않는다)
 */
export async function checkForUpdate(manual = false) {
  if (running) return;
  if (!manual && (app.prefs.updateCheck === false || !dueForCheck())) return;
  running = true;
  try {
    let r: Awaited<ReturnType<typeof platform.updateCheck>>;
    try {
      r = await platform.updateCheck();
    } catch (e: any) {
      if (manual) app.toast(`업데이트를 확인하지 못했습니다: ${String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error', 6000);
      return;
    }
    if (!r.target) {
      if (manual) app.toast(platform.isAndroid ? '이 판은 앱 안에서 업데이트를 확인할 수 없습니다. GitHub 릴리스에서 새 APK 를 받아 주세요.' : '이 판은 스토어(또는 설치한 곳)에서 업데이트합니다.', 'info', 6000);
      return;
    }
    markChecked();
    const rel = parseRelease(r.json, r.target);
    const cur = await platform.version();
    if (!rel || !isNewer(rel.version, cur)) {
      if (manual) app.toast(`최신 버전을 쓰고 있습니다 (${cur}).`, 'info');
      return;
    }
    if (!manual && skippedVersion() === rel.version) return;
    const how =
      r.target === 'android'
        ? '"받기" 를 누르면 새 APK 를 내려받습니다. 받은 파일을 눌러 설치하세요 (처음이면 "출처를 알 수 없는 앱" 설치를 허용해야 합니다).'
        : '"지금 업데이트" 를 누르면 설치 파일을 받아 설치한 뒤 Kite 를 다시 엽니다.';
    const buttons = [
      ...(rel.asset ? [{ id: 'go', label: r.target === 'android' ? '받기' : '지금 업데이트', primary: true }] : []),
      { id: 'page', label: '바뀐 내용 보기' },
      { id: 'later', label: '나중에' },
      { id: 'skip', label: '이 버전 건너뛰기' },
    ];
    const pick = await app.confirm('새 버전이 나왔습니다', `Kite ${rel.version} 이(가) 나왔습니다. 지금 쓰는 버전은 ${cur} 입니다.\n${rel.asset ? how : '이 기기에 맞는 설치 파일이 릴리스에 없습니다.'}`, buttons);
    if (pick === 'skip') skipVersion(rel.version);
    else if (pick === 'page') platform.openExternal(rel.page);
    else if (pick === 'go' && rel.asset) {
      if (r.target === 'android') {
        platform.openExternal(rel.asset.url);
        app.toast('내려받기가 끝나면 알림이나 내려받은 파일에서 눌러 설치하세요.', 'info', 8000);
        return;
      }
      if (app.docs.some((d) => d.dirty)) {
        app.toast('저장하지 않은 문서가 있습니다. 저장한 뒤 다시 업데이트하세요 (도구 → 업데이트 확인).', 'warn', 7000);
        return;
      }
      app.set({ busy: '업데이트 받는 중…' });
      try {
        await platform.updateInstall(rel.asset.url, (p) => app.set({ busy: `업데이트 받는 중… ${Math.round(p * 100)}%` }));
        app.set({ busy: '설치하는 중… Kite 가 곧 다시 열립니다.' });
      } catch (e: any) {
        app.set({ busy: null });
        app.toast(`업데이트하지 못했습니다: ${String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error', 7000);
      }
    }
  } finally {
    running = false;
  }
}
