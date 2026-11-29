/**
 * 업데이트 알림: GitHub 의 최신 릴리스를 확인해 새 버전이 있으면 알린다.
 *  - 안드로이드: 새 APK 를 브라우저로 받는다 (설치는 사용자가 누른다: 스토어 밖 앱은 조용히 설치할 수 없다)
 *  - 윈도우 설치판: 설치 파일을 받아 조용히 설치하고 다시 실행한다
 *  - Microsoft Store 판·브라우저: 확인하지 않는다 (스토어가 업데이트한다)
 * 시작할 때 하루 한 번 (환경 설정에서 끌 수 있다), 도구 → 업데이트 확인으로 언제든.
 */
export const RELEASES_API = 'https://api.github.com/repos/MinaryHub/Kite-Writer/releases/latest';
/** 받을 수 있는 파일 주소 (이 저장소의 릴리스 파일만) */
const ASSET_URL = /^https:\/\/github\.com\/MinaryHub\/Kite-Writer\/releases\/download\/v\d+\.\d+\.\d+\/[\w.%-]+$/;

export type UpdateTarget = 'android' | 'windows';

export interface ReleaseInfo {
  version: string;
  /** 릴리스 페이지 */
  page: string;
  notes: string;
  /** 이 기기에 맞는 파일 */
  asset: { name: string; url: string; size: number } | null;
}

/** '1.5.10' 이 '1.5.9' 보다 새로운가 (앞의 v·뒤의 -beta 등은 무시) */
export function isNewer(latest: string, current: string): boolean {
  const parse = (v: string) =>
    (/(\d+)\.(\d+)\.(\d+)/.exec(v || '') || [])
      .slice(1, 4)
      .map(Number);
  const a = parse(latest);
  const b = parse(current);
  if (a.length !== 3 || b.length !== 3) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** GitHub 릴리스 응답 → 필요한 것만. 이상하면 null */
export function parseRelease(json: unknown, target: UpdateTarget): ReleaseInfo | null {
  const r = json as { tag_name?: unknown; html_url?: unknown; body?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown };
  if (!r || typeof r.tag_name !== 'string' || r.draft || r.prerelease) return null;
  const m = /^v?(\d+\.\d+\.\d+)$/.exec(r.tag_name);
  if (!m) return null;
  const assets = Array.isArray(r.assets) ? r.assets : [];
  const want = target === 'android' ? /\.apk$/i : /^Kite[ .]Setup[ .].*\.exe$/i;
  // 안드로이드는 서명한 release APK 를 먼저
  const list = assets
    .map((a: any) => ({ name: String(a?.name || ''), url: String(a?.browser_download_url || ''), size: Number(a?.size) || 0 }))
    .filter((a) => want.test(a.name) && ASSET_URL.test(a.url))
    .sort((x, y) => Number(/release/i.test(y.name)) - Number(/release/i.test(x.name)));
  const page = typeof r.html_url === 'string' && /^https:\/\/github\.com\/MinaryHub\/Kite-Writer\/releases\//.test(r.html_url) ? r.html_url : 'https://github.com/MinaryHub/Kite-Writer/releases/latest';
  return { version: m[1], page, notes: typeof r.body === 'string' ? r.body.slice(0, 2000) : '', asset: list[0] || null };
}

export const isAssetUrl = (u: string) => ASSET_URL.test(u);

const DAY = 24 * 60 * 60 * 1000;
const LAST_KEY = 'kite:update:last';
const SKIP_KEY = 'kite:update:skip';
const store = {
  get(k: string) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* 무시 */
    }
  },
};

/** 시작할 때 확인할 때가 되었나 (하루 한 번) */
export function dueForCheck(now = Date.now()): boolean {
  const last = Number(store.get(LAST_KEY) || 0);
  return !(last > 0 && now - last < DAY && now >= last);
}
export const markChecked = (now = Date.now()) => store.set(LAST_KEY, String(now));
export const skippedVersion = () => store.get(SKIP_KEY) || '';
export const skipVersion = (v: string) => store.set(SKIP_KEY, v);
