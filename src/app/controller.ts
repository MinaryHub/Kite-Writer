import { DocTab } from '../doc/docTab';
import { platform } from '../platform';
import { importDocument, exportDocument, SAVE_FORMATS, OPEN_FILTERS } from '../formats';
import { baseName, splitExt, MAX_IMPORT_BYTES } from '../formats/common';
import type { DocProtect, SaveFormatId } from '../types';
import { withPrintRoot, printPlans } from '../print';
import { viewState } from '../editor/viewState';
import { KOREAN_FONTS, LATIN_FONTS, installedFonts, privateFontNames, ensurePrivateFonts, collectFontNames, registerPdfFonts, applyPdfFontVars, embeddedAliases } from '../fonts';

import * as versions from './versions';

export interface DialogState {
  type: string;
  props?: any;
}

export interface ConfirmButton {
  id: string;
  label: string;
  primary?: boolean;
  danger?: boolean;
}

export interface ConfirmState {
  title: string;
  message: string;
  buttons: ConfirmButton[];
  resolve: (id: string) => void;
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'warn';
}

export interface Prefs {
  autosaveMinutes: number;
  defaultFont: string;
  defaultFontSize: number;
  spellcheck: boolean;
  recentFonts: string[];
  defaultSaveFormat: SaveFormatId;
  /** 화면 테마 (system: 운영체제 설정을 따름) */
  theme: 'light' | 'dark' | 'system';
  /** 어두운 테마에서 종이도 어둡게 (화면에서만, 인쇄는 그대로) */
  darkPaper: boolean;
  /** 최근에 쓴 명령 (명령 팔레트) */
  recentCommands: string[];
  /** AI 앱(MCP)의 수정을 변경 제안으로 남긴다 */
  mcpSuggest: boolean;
  /** 변경 내용·메모에 남길 이름 */
  userName: string;
  /** 축소해서 쪽이 가로로 둘 이상 들어가면 여러 쪽 보기로 바꾼다 (한글처럼) */
  autoMultiPage?: boolean;
  /** 시작할 때 새 버전이 나왔는지 확인한다 (하루 한 번. 없으면 켬) */
  updateCheck?: boolean;
}

export interface ViewOptions {
  ruler: boolean;
  statusbar: boolean;
  marks: boolean;
  guides: boolean;
  transparent: boolean;
  toolbar: boolean;
  formatbar: boolean;
}

export interface PainterState {
  marks: any[];
  para: Record<string, any> | null;
}

let toastSeq = 0;

/** 파일 오류 코드를 사람이 읽을 수 있는 말로 */
export function friendlyFsError(e: any): string {
  const msg = String(e?.message || e || '');
  const code = e?.code || (/\b(EPERM|EBUSY|EACCES|ENOSPC|ENOENT|EROFS|EISDIR|ENAMETOOLONG)\b/.exec(msg) || [])[1];
  switch (code) {
    case 'EPERM':
    case 'EBUSY':
      return '다른 프로그램에서 이 파일을 사용 중입니다. 그 프로그램에서 닫은 뒤 다시 저장하거나, 다른 이름으로 저장하세요.';
    case 'EACCES':
    case 'EROFS':
      return '이 위치에 쓸 권한이 없습니다. 다른 폴더에 저장하세요.';
    case 'ENOSPC':
      return '디스크 공간이 부족합니다.';
    case 'ENOENT':
      return '폴더가 없거나 이동되었습니다. 다른 이름으로 저장하세요.';
    case 'EISDIR':
      return '폴더 이름과 같은 이름으로는 저장할 수 없습니다.';
    case 'ENAMETOOLONG':
      return '파일 이름이 너무 깁니다.';
  }
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

export class AppController {
  docs: DocTab[] = [];
  activeId: string | null = null;
  zoom = 1;
  zoomMode: 'custom' | 'width' | 'page' = 'custom';
  /** 여러 쪽 보기 (쪽 사본을 격자로; 누르면 그 자리로 돌아가 편집) */
  multiPage = false;
  /** 축소해서 저절로 여러 쪽 보기가 됐을 때, 그 전의 배율 (편집으로 돌아갈 때 되돌린다) */
  private autoMultiFrom: number | null = null;
  view: ViewOptions = { ruler: true, statusbar: true, marks: false, guides: true, transparent: true, toolbar: true, formatbar: true };
  dialog: DialogState | null = null;
  confirmState: ConfirmState | null = null;
  findOpen: 'find' | 'replace' | null = null;
  previewOpen = false;
  aiOpen = false;
  /** AI 앱(MCP)이 한 작업 기록 (최근 것이 앞) */
  mcpLog: { time: number; client: string; tool: string; title: string; ok: boolean; edits: boolean; detail: string }[] = [];
  toasts: Toast[] = [];
  busy: string | null = null;
  recent: string[] = [];
  systemFonts: string[] = [];
  painter: PainterState | null = null;
  prefs: Prefs = {
    autosaveMinutes: 5,
    defaultFont: '함초롬바탕',
    defaultFontSize: 10,
    spellcheck: false,
    recentFonts: [],
    defaultSaveFormat: 'hwpx',
    theme: 'system',
    darkPaper: false,
    recentCommands: [],
    mcpSuggest: false,
    userName: '',
  };
  /** 명령 팔레트 */
  paletteOpen = false;
  /** 문서 검사 창 */
  checkOpen = false;
  /** 검토 창 (메모·변경 내용) */
  reviewOpen = false;
  versionsOpen = false;
  reviewTab: 'comments' | 'changes' = 'comments';
  /** 메모 입력 칸을 바로 연다 */
  commentDraft = false;
  private listeners = new Set<() => void>();
  private untitledNo = 0;
  private autosaveTimer: any = null;
  /** 원본을 덮어쓰기 전에 확인이 필요한 문서: 손실 경고가 있던 가져온 문서 / 복구된 문서 */
  private overwriteConfirm = new Map<string, 'lossy' | 'recovered'>();
  private docUnsubs = new Map<string, () => void>();

  get active(): DocTab | null {
    return this.docs.find((d) => d.id === this.activeId) || null;
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  emit() {
    this.syncPdfFontVars();
    this.listeners.forEach((f) => f());
  }

  private pdfVarsKey = '';
  /** 지금 보고 있는 문서의 PDF 글꼴만 켠다 */
  private syncPdfFontVars() {
    const tab = this.active;
    const fams = (tab?.settings.pdfFonts || []).map((f: any) => String(f.family || ''));
    const key = (tab?.id || '') + '|' + fams.length + '|' + embeddedAliases.size;
    if (key === this.pdfVarsKey) return;
    this.pdfVarsKey = key;
    applyPdfFontVars(fams);
    // 글꼴이 바뀌었으니 쪽 배치를 다시 잰다 (글꼴을 다 받은 뒤에도 한 번 더)
    if (tab && fams.length) {
      const relayout = () => tab.editor.storage.pagination?.schedule?.();
      relayout();
      void document.fonts?.ready.then(relayout);
    }
  }

  set(p: Partial<AppController>) {
    Object.assign(this, p);
    this.emit();
  }

  async init() {
    versions.startAutoVersions(() => this.docs);
    try {
      const prefs = await platform.getPrefs();
      if (prefs && typeof prefs === 'object') this.prefs = { ...this.prefs, ...prefs };
      if (prefs?.view) this.view = { ...this.view, ...prefs.view };
      if (prefs?.zoom) this.zoom = prefs.zoom;
      // 휴대폰처럼 좁은 화면: 처음엔 눈금자를 감추고, 늘 쪽 폭에 맞춰 연다
      if (typeof window !== 'undefined' && window.innerWidth < 760) {
        if (!prefs?.view) this.view = { ...this.view, ruler: false };
        this.zoomMode = 'width';
      }
    } catch {
      /* 무시 */
    }
    this.applyTheme();
    this.recent = await platform.getRecent();
    platform.listFonts().then((f) => {
      this.systemFonts = f;
      f.forEach((n) => installedFonts.add(n));
      this.emit();
      // 한컴오피스 폴더의 글꼴 이름을 알아 두고, 이미 열린 문서에 필요한 것은 올린다
      platform.listPrivateFonts().then((groups) => {
        for (const g of groups) for (const n of g) privateFontNames.set(n, g);
        for (const d of this.docs) this.loadDocFonts(d);
      });
    });
    platform.onOpenFiles((files) => files.forEach((f) => this.openPath(f)));
    platform.onRequestClose(() => this.requestQuit(), {
      // 안드로이드 뒤로 가기: 열린 옆 창부터 닫는다
      closePanel: () => {
        for (const k of ['findOpen', 'aiOpen', 'checkOpen', 'reviewOpen', 'versionsOpen'] as const) {
          if (this[k]) {
            this.set({ [k]: k === 'findOpen' ? null : false } as any);
            return true;
          }
        }
        if (this.multiPage) {
          this.leaveMultiPage();
          return true;
        }
        return false;
      },
      hasUnsaved: () => this.docs.some((d) => d.dirty),
      toast: (t) => this.toast(t),
    });
    // AI 앱 연결(MCP) 도구 처리기 (준비됨 신호는 첫 문서가 열린 뒤에 보낸다)
    (await import('./mcpHandlers')).installMcpHandlers();
    platform.onAutosaveNow(async () => {
      try {
        // 앱이 뒤로 가거나 로그오프할 때: 모아 둔 설정도 바로 쓴다
        if (this.prefsTimer) this.savePrefs(true);
        await this.autosaveNow(true);
      } finally {
        platform.autosaveFlushed();
      }
    });
    const initial = await platform.initialFiles();
    for (const f of initial) await this.openPath(f);
    await this.checkRecovery();
    // 안드로이드는 최근 문서가 있으면 빈 문서 대신 시작 화면(최근 문서 목록)을 보여 준다
    if (!this.docs.length && !(platform.isAndroid && this.recent.length)) this.newDoc();
    platform.mcp.ready();
    this.restartAutosave();
    this.emit();
    // 새 버전 알림: 시작 직후의 일(복구·열기)을 방해하지 않게 조금 뒤에
    setTimeout(() => void import('../updateFlow').then((m) => m.checkForUpdate(false)).catch(() => {}), 8000);
  }

  private prefsTimer: any = null;
  /**
   * 설정 저장. 배율 끌기·Ctrl+휠처럼 잇달아 부르는 경우가 많아 잠시 모았다가 한 번 쓴다 (데스크톱 앱은 디스크에 쓴다).
   * immediate: 끝낼 때처럼 바로 써야 할 때
   */
  savePrefs(immediate = false) {
    clearTimeout(this.prefsTimer);
    const write = () => {
      this.prefsTimer = null;
      platform.setPrefs({ ...this.prefs, view: this.view, zoom: this.zoom });
    };
    if (immediate) write();
    else this.prefsTimer = setTimeout(write, 400);
  }

  // ---------------- 테마 ----------------
  private themeQuery: MediaQueryList | null = null;
  /** 실제로 쓰는 테마 */
  get effectiveTheme(): 'light' | 'dark' {
    if (this.prefs.theme === 'dark' || this.prefs.theme === 'light') return this.prefs.theme;
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  /** 테마를 문서 루트에 반영 (대화 상자 등 앱 밖에 붙는 요소까지 같은 색을 쓰게) */
  applyTheme() {
    if (typeof document === 'undefined') return;
    const dark = this.effectiveTheme === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    if (dark && this.prefs.darkPaper) document.documentElement.dataset.paper = 'dark';
    else delete document.documentElement.dataset.paper;
    if (!this.themeQuery && window.matchMedia) {
      this.themeQuery = window.matchMedia('(prefers-color-scheme: dark)');
      this.themeQuery.addEventListener('change', () => {
        if (this.prefs.theme === 'system') {
          this.applyTheme();
          this.emit();
        }
      });
    }
  }
  setTheme(theme: Prefs['theme'], darkPaper = this.prefs.darkPaper) {
    this.prefs = { ...this.prefs, theme, darkPaper };
    this.applyTheme();
    this.savePrefs();
    this.emit();
  }

  // ---------------- 알림 ----------------
  toast(text: string, kind: Toast['kind'] = 'info', ms = 3500) {
    const t = { id: ++toastSeq, text, kind };
    this.toasts = [...this.toasts, t];
    this.emit();
    setTimeout(() => {
      this.toasts = this.toasts.filter((x) => x.id !== t.id);
      this.emit();
    }, ms);
  }

  confirm(title: string, message: string, buttons: ConfirmButton[]): Promise<string> {
    return new Promise((resolve) => {
      this.confirmState = {
        title,
        message,
        buttons,
        resolve: (id) => {
          this.confirmState = null;
          this.emit();
          resolve(id);
        },
      };
      this.emit();
    });
  }

  openDialog(type: string, props?: any) {
    this.dialog = { type, props };
    this.emit();
  }

  closeDialog() {
    this.dialog = null;
    this.emit();
    setTimeout(() => this.active?.editor.commands.focus(), 0);
  }

  // ---------------- 문서 ----------------
  /** 문서가 쓰는 글꼴 가운데 한컴 폴더에만 있는 것과 문서에 담긴 PDF 글꼴을 올린다 */
  private loadDocFonts(tab: DocTab) {
    // PDF 에서 꺼낸 글꼴 (자동 저장에서 복구한 문서도 같은 글꼴로)
    if (tab.settings.pdfFonts) void registerPdfFonts(tab.settings.pdfFonts).then(() => this.emit());
    if (!privateFontNames.size) return;
    const names = collectFontNames(tab.editor.getJSON());
    void ensurePrivateFonts(names, (n) => platform.readPrivateFont(n));
  }

  /** 영문 맞춤법 밑줄 설정을 열린 모든 문서에 (새 탭·다시 시작해도 설정대로) */
  applySpellcheck() {
    for (const d of this.docs) (d.editor.view.dom as HTMLElement).setAttribute('spellcheck', String(!!this.prefs.spellcheck));
  }

  private addDoc(tab: DocTab) {
    (tab.editor.view.dom as HTMLElement).setAttribute('spellcheck', String(!!this.prefs.spellcheck));
    this.docs = [...this.docs, tab];
    this.loadDocFonts(tab);
    this.activeId = tab.id;
    this.docUnsubs.set(
      tab.id,
      tab.subscribe(() => {
        this.updateTitle();
        this.emit();
      }),
    );
    this.updateTitle();
    this.emit();
    setTimeout(() => tab.editor.commands.focus('start'), 50);
  }

  /** 사본(버전 기록 등)을 새 탭으로 연다 */
  openCopy(title: string, doc: { content: any; settings?: any; meta?: any }) {
    const tab = new DocTab({ title, content: doc.content, settings: doc.settings, meta: doc.meta });
    this.addDoc(tab);
    return tab;
  }

  newDoc() {
    this.untitledNo++;
    const tab = new DocTab({ title: `빈 문서 ${this.untitledNo}` });
    if (this.prefs.defaultFont !== '함초롬바탕' || this.prefs.defaultFontSize !== 10) {
      tab.editor.commands.setContent({
        type: 'doc',
        content: [{ type: 'paragraph', attrs: { fontSize: this.prefs.defaultFontSize } }],
      });
      tab.editor.chain().setFontFamily(this.prefs.defaultFont).setFontSize(this.prefs.defaultFontSize).run();
      tab.markSaved();
    }
    this.addDoc(tab);
    return tab;
  }

  activate(id: string) {
    const cur = this.active;
    if (cur) cur.scrollTop = document.querySelector(`[data-doc="${cur.id}"]`)?.scrollTop || 0;
    this.activeId = id;
    this.updateTitle();
    this.emit();
    setTimeout(() => this.active?.editor.commands.focus(), 30);
  }

  private lastTitle = '';
  updateTitle() {
    const d = this.active;
    const t = d ? `${d.dirty ? '* ' : ''}${d.title} - Kite` : 'Kite';
    // 문서가 알릴 때마다 부르므로 바뀐 때만 창 제목을 바꾼다 (데스크톱 앱은 주 프로세스를 거친다)
    if (t === this.lastTitle) return;
    this.lastTitle = t;
    platform.setTitle(t);
  }

  async openFiles() {
    const files = await platform.openFiles(OPEN_FILTERS);
    for (const f of files) {
      // 이미 열린 파일은 새 탭을 만들지 않는다 (두 탭이 서로의 저장을 덮어쓰게 된다)
      const existing = f.path ? this.docs.find((d) => d.path && d.path.toLowerCase() === f.path!.toLowerCase()) : null;
      if (existing) {
        this.activate(existing.id);
        continue;
      }
      await this.openData(f.name, f.data, f.path);
    }
  }

  async openPath(p: string) {
    const existing = this.docs.find((d) => d.path && d.path.toLowerCase() === p.toLowerCase());
    if (existing) {
      this.activate(existing.id);
      return;
    }
    try {
      const f = await platform.readPath(p);
      await this.openData(f.name, f.data, f.path);
    } catch (e: any) {
      const msg = String(e?.message || e);
      if (/ENOENT|찾을 수 없|not found|\(404\)/i.test(msg)) {
        // 옮겨졌거나 지워진 파일: 최근 문서 목록에서도 뺀다
        this.toast(`'${baseName(p)}' 파일을 찾을 수 없습니다. 옮겨졌거나 지워졌습니다.`, 'error', 6000);
        this.set({ recent: await platform.removeRecent(p) });
      } else this.toast(`파일을 열 수 없습니다: ${msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error', 6000);
    }
  }

  async openData(name: string, data: Uint8Array, path: string | null) {
    if (data.byteLength > MAX_IMPORT_BYTES) {
      this.toast(`'${name}' 파일이 너무 큽니다 (${Math.round(data.byteLength / 1048576)}MB). ${Math.round(MAX_IMPORT_BYTES / 1048576)}MB 이하만 열 수 있습니다.`, 'error', 7000);
      return;
    }
    this.set({ busy: `'${name}' 불러오는 중…` });
    // 진행 표시가 그려지도록 한 프레임 양보
    await new Promise((r) => setTimeout(r, 30));
    try {
      const loaded = await importDocument(name, data, {
        convertLegacyDoc: (d) => platform.convertDoc(d) as any,
        onProgress: (p) => this.set({ busy: `'${name}' 불러오는 중… ${Math.round(p * 100)}%` }),
      });
      const [stem] = splitExt(name);
      const cur = this.active;
      // 수정하지 않은 빈 새 문서는 교체
      const replace = cur && !cur.path && !cur.dirty && cur.editor.state.doc.textContent.length === 0 && cur.editor.state.doc.childCount <= 1;
      const tab = new DocTab({
        content: loaded.content,
        settings: loaded.settings,
        meta: loaded.meta,
        title: loaded.format === 'pdf' || loaded.format === 'doc' ? stem : name,
        path: loaded.format === 'pdf' || loaded.format === 'doc' ? null : path,
        sourceFormat: loaded.format,
        warnings: loaded.warnings,
        protect: loaded.protect,
      });
      if (loaded.format === 'pdf' || loaded.format === 'doc') tab.title = `${stem} (${loaded.format.toUpperCase()}에서 변환)`;
      if (loaded.protect) tab.title = `${name} (배포용·읽기 전용)`;
      if (replace && cur) this.closeTab(cur.id, true);
      // 변환하면서 잃은 것이 있는 문서는 원본을 덮어쓰기 전에 한 번 확인한다
      if (tab.path && tab.saveFormat && loaded.warnings.length) this.overwriteConfirm.set(tab.id, 'lossy');
      this.addDoc(tab);
      if (path) this.recent = await platform.addRecent(path);
      if (loaded.warnings.length) this.toast(loaded.warnings.slice(0, 2).join(' / '), 'warn', 6000);
      if (loaded.protect) this.toast(protectNotice(loaded.protect), 'info', 9000);
    } catch (e: any) {
      console.error(e);
      this.toast(`'${name}' 파일을 열 수 없습니다: ${e?.message || e}`, 'error', 7000);
    } finally {
      this.set({ busy: null });
    }
  }

  /** 보호된 문서에서 막힌 일이면 알리고 true */
  protectedBlocks(tab: DocTab, what: 'save' | 'print'): boolean {
    const p = tab.protect;
    if (!p || (what === 'print' && !p.noPrint)) return false;
    this.toast(what === 'save' ? '배포용 문서는 고치거나 다른 형식으로 저장할 수 없습니다.' : '배포용 문서는 인쇄하거나 PDF 로 저장할 수 없습니다.', 'warn', 5000);
    return true;
  }

  async save(tab = this.active): Promise<boolean> {
    if (!tab) return false;
    if (this.protectedBlocks(tab, 'save')) return false;
    if (!tab.path || !tab.saveFormat) return this.saveAs(tab);
    const reason = this.overwriteConfirm.get(tab.id);
    if (reason) {
      const msg =
        reason === 'recovered'
          ? `'${baseName(tab.path)}' 은(는) 자동 저장본에서 복구한 문서입니다. 디스크의 파일이 더 새로울 수 있습니다. 원본을 덮어쓸까요?`
          : `'${baseName(tab.path)}' 을(를) 불러올 때 일부 기능을 변환하지 못했습니다:\n${tab.warnings.slice(0, 3).join('\n')}\n\n이대로 원본을 덮어쓰면 그 내용이 사라집니다. 덮어쓸까요?`;
      const r = await this.confirm('원본 덮어쓰기', msg, [
        { id: 'saveAs', label: '다른 이름으로 저장', primary: true },
        { id: 'overwrite', label: '덮어쓰기', danger: true },
        { id: 'cancel', label: '취소' },
      ]);
      if (r === 'cancel') return false;
      if (r === 'saveAs') return this.saveAs(tab);
      this.overwriteConfirm.delete(tab.id);
    }
    return this.writeTo(tab, tab.path, tab.saveFormat);
  }

  async saveAs(tab = this.active, format?: SaveFormatId): Promise<boolean> {
    if (!tab) return false;
    if (this.protectedBlocks(tab, 'save')) return false;
    const fmt = format || tab.saveFormat || this.prefs.defaultSaveFormat;
    const def = SAVE_FORMATS.find((f) => f.id === fmt) || SAVE_FORMATS[0];
    const [stem] = splitExt(tab.path ? baseName(tab.path) : tab.title.replace(/\s*\(.*에서 변환\)$/, ''));
    const dir = tab.path ? tab.path.slice(0, tab.path.length - baseName(tab.path).length) : '';
    // 안드로이드는 형식이 여럿이면 저장 위치를 고르기 전에 형식부터 묻는다: 형식을 정해 부른 경우엔 묻지 않는다
    const choices = format && platform.isAndroid ? [def] : [def, ...SAVE_FORMATS.filter((f) => f.id !== def.id && f.id !== 'pdf')];
    const filters = choices.map((f) => ({ name: f.name, extensions: [f.ext] }));
    const target = await platform.chooseSavePath(dir + stem + '.' + def.ext, filters);
    if (!target) return false;
    const [, ext] = splitExt(target);
    const chosen = (SAVE_FORMATS.find((f) => f.ext === ext)?.id || fmt) as SaveFormatId;
    if (chosen === 'pdf') {
      // PDF 내보내기는 편집 가능한 저장이 아니다: 문서는 그대로 '수정됨' 으로 두어 닫을 때 다시 묻는다
      await this.exportPdf(tab, target);
      return false;
    }
    // 확장자가 없거나 모르는 것(보고서.v2)이면 고른 형식의 확장자를 붙인다
    const finalPath = SAVE_FORMATS.some((f) => f.ext === ext) ? target : `${target}.${def.ext}`;
    return this.writeTo(tab, finalPath, chosen);
  }

  /** 저장 중인 탭 (Ctrl+S 를 누르고 있거나 저장 중에 다시 눌러도 두 번 쓰지 않는다) */
  private saving = new Set<string>();

  private async writeTo(tab: DocTab, path: string, format: SaveFormatId): Promise<boolean> {
    if (this.saving.has(tab.id)) return false;
    this.saving.add(tab.id);
    try {
      return await this.writeToInner(tab, path, format);
    } finally {
      this.saving.delete(tab.id);
    }
  }

  private async writeToInner(tab: DocTab, path: string, format: SaveFormatId): Promise<boolean> {
    // 변경 내용은 DOCX·HWPX, 메모는 DOCX 만 저장한다: 저장하지 못하는 것이 있으면 알리고 고르게 한다
    if (format !== 'docx') {
      const { hasReviewMarks, keepsChanges, keepsComments } = await import('../formats/review');
      const r = hasReviewMarks(tab.editor.getJSON());
      const lostChanges = r.changes && !keepsChanges(format);
      const lostComments = r.comments && !keepsComments(format);
      if (lostChanges || lostComments) {
        const what = [lostChanges ? '변경 내용 기록' : '', lostComments ? '메모' : ''].filter(Boolean).join('과 ');
        const how = lostChanges ? '변경은 모두 반영하고 메모는 뺀 상태로 저장합니다.' : '메모는 뺀 상태로 저장합니다 (변경 내용 기록은 그대로 저장합니다).';
        const pick = await this.confirm(
          '검토 내용 저장',
          `${format.toUpperCase()} 형식에는 ${what}을(를) 저장할 수 없습니다.\n${how} (편집 중인 문서는 그대로 남습니다)\n\n검토 내용을 그대로 두려면 Word(DOCX)로 저장하세요.`,
          [
            { id: 'save', label: '반영하여 저장', primary: true },
            { id: 'docx', label: 'Word(DOCX)로 저장' },
            { id: 'cancel', label: '취소' },
          ],
        );
        if (pick === 'cancel') return false;
        if (pick === 'docx') return this.saveAs(tab, 'docx');
      }
    }
    this.set({ busy: '저장하는 중…' });
    try {
      // 저장하는 동안 더 고친 것은 저장되지 않았으므로 '수정됨' 으로 남겨야 한다
      const snap = tab.editor.state.doc;
      const data = await exportDocument(format, tab.toKDocument(), { pageCount: tab.layout.pageCount });
      await platform.writeFile(path, data);
      if (platform.hasFilePaths) {
        tab.path = path;
        tab.title = baseName(path);
        tab.saveFormat = format;
        this.recent = await platform.addRecent(path);
      } else {
        tab.title = baseName(path);
        tab.saveFormat = format;
      }
      tab.markSaved(snap);
      void versions.snapshot(tab, 'save');
      this.overwriteConfirm.delete(tab.id);
      if (!tab.dirty) platform.autosaveRemove(tab.id);
      this.toast(`저장했습니다: ${baseName(path)}`);
      if (format === 'md' || format === 'txt' || format === 'html') this.toast('이 형식은 일부 서식(쪽 설정, 글꼴 등)이 저장되지 않습니다.', 'warn', 5000);
      return true;
    } catch (e: any) {
      console.error(e);
      this.toast(`저장하지 못했습니다: ${friendlyFsError(e)}`, 'error', 7000);
      return false;
    } finally {
      this.set({ busy: null });
      this.updateTitle();
    }
  }

  async exportPdf(tab = this.active, path?: string) {
    if (!tab) return;
    if (this.protectedBlocks(tab, 'print')) return;
    const [stem] = splitExt(tab.path ? baseName(tab.path) : tab.title);
    // 안드로이드는 인쇄 화면에서 PDF 로 저장한다
    if (platform.isAndroid) this.toast("인쇄 화면 위쪽의 프린터 목록에서 'PDF로 저장'을 고르세요.", 'info', 6000);
    this.set({ busy: 'PDF 만드는 중…' });
    try {
      const out = await withPrintRoot(tab, (g) => platform.printToPdf({ widthMm: g.wMm, heightMm: g.hMm, defaultPath: stem + '.pdf', path }));
      if (out) this.toast(`PDF로 저장했습니다: ${baseName(out)}`);
    } catch (e: any) {
      this.toast(`PDF 저장 실패: ${friendlyFsError(e)}`, 'error');
    } finally {
      this.set({ busy: null });
    }
  }

  async print(tab = this.active) {
    if (!tab) return;
    if (this.protectedBlocks(tab, 'print')) return;
    try {
      await withPrintRoot(tab, (g) => platform.print({ widthMm: g.wMm, heightMm: g.hMm, landscape: tab.settings.page.landscape }));
    } catch (e: any) {
      this.toast(`인쇄 실패: ${e?.message || e}`, 'error');
    }
  }

  async closeTab(id: string, force = false): Promise<boolean> {
    const tab = this.docs.find((d) => d.id === id);
    if (!tab) return true;
    if (!force && tab.dirty) {
      this.activate(id);
      const r = await this.confirm('저장 확인', `'${tab.title}' 문서의 변경 내용을 저장하시겠습니까?`, [
        { id: 'save', label: '저장', primary: true },
        { id: 'discard', label: '저장 안 함', danger: true },
        { id: 'cancel', label: '취소' },
      ]);
      if (r === 'cancel') return false;
      if (r === 'save' && !(await this.save(tab))) return false;
    }
    const idx = this.docs.indexOf(tab);
    // 공동 편집 중인 문서를 닫으면 공동 편집도 끝낸다
    void import('../collab/session').then((m) => {
      if (m.collabState()?.tabId === id) void m.stopCollab();
    });
    this.docUnsubs.get(id)?.();
    this.docUnsubs.delete(id);
    this.docs = this.docs.filter((d) => d.id !== id);
    platform.autosaveRemove(tab.id);
    if (this.activeId === id) this.activeId = this.docs[Math.min(idx, this.docs.length - 1)]?.id || null;
    setTimeout(() => tab.destroy(), 0);
    this.updateTitle();
    this.emit();
    return true;
  }

  async requestQuit() {
    for (const d of [...this.docs]) {
      if (d.dirty && !(await this.closeTab(d.id))) return;
    }
    this.savePrefs(true);
    platform.closeConfirmed();
  }

  // ---------------- 자동 저장 / 복구 ----------------
  restartAutosave() {
    if (this.autosaveTimer) clearInterval(this.autosaveTimer);
    const m = this.prefs.autosaveMinutes;
    if (!m || m <= 0) return;
    this.autosaveTimer = setInterval(() => this.autosaveNow(), m * 60 * 1000);
  }

  private autosavedDoc = new WeakMap<DocTab, unknown>();
  private autosaveWarned = false;
  /**
   * 자동 저장. 큰 문서는 직렬화에 수백 ms 가 걸리므로 평소에는 입력이 멈춘 유휴 시간에 문서 하나씩 처리한다.
   * (immediate: 로그오프·종료 때처럼 바로 해야 할 때)
   */
  async autosaveNow(immediate = false) {
    const jobs: Promise<unknown>[] = [];
    const idle = () => new Promise<void>((r) => ((window as any).requestIdleCallback ? (window as any).requestIdleCallback(() => r(), { timeout: 4000 }) : setTimeout(r, 0)));
    for (const d of this.docs) {
      // 보호된 문서는 풀어 놓은 내용을 디스크에 남기지 않는다
      if (!d.dirty || d.protect) continue;
      // 지난 자동 저장 뒤로 바뀐 것이 없으면 건너뛴다
      if (this.autosavedDoc.get(d) === d.editor.state.doc) continue;
      if (!immediate) {
        await idle();
        // 기다리는 동안 저장했거나 '저장 안 함' 으로 닫은 문서는 쓰지 않는다 (다음 실행에 낡은 복구본이 뜬다)
        if (!this.docs.includes(d) || !d.dirty) continue;
      }
      const doc = d.editor.state.doc;
      const json = JSON.stringify({ title: d.title, path: d.path, saveFormat: d.saveFormat, doc: d.toKDocument(), time: Date.now() });
      jobs.push(
        Promise.resolve(platform.autosaveWrite(d.id, json)).then(
          // 쓰기에 성공했을 때만 '자동 저장함' 으로 친다 (실패하면 다음 차례에 다시 쓴다)
          () => this.autosavedDoc.set(d, doc),
          (e) => {
            console.error(e);
            if (!this.autosaveWarned) {
              this.autosaveWarned = true;
              this.toast('자동 저장에 실패했습니다. 문서를 직접 저장해 두세요.', 'warn', 7000);
            }
          },
        ),
      );
    }
    await Promise.all(jobs);
  }

  private async checkRecovery() {
    const list = await platform.autosaveList();
    if (!list.length) return;
    const r = await this.confirm(
      '문서 복구',
      `비정상적으로 종료되어 저장되지 않은 문서 ${list.length}개가 있습니다. 복구하시겠습니까?`,
      [
        { id: 'yes', label: '복구', primary: true },
        { id: 'no', label: '삭제', danger: true },
        // Esc·닫기 단추·안드로이드 뒤로 가기도 이것: 지우지 않고 다음에 다시 묻는다
        { id: 'cancel', label: '나중에' },
      ],
    );
    if (r === 'cancel') return;
    let failed = 0;
    const done: string[] = [];
    for (const item of list) {
      if (r === 'yes') {
        try {
          const data = JSON.parse(item.json);
          if (!data?.doc?.content) throw new Error('empty');
          const tab = new DocTab({
            content: data.doc.content,
            settings: data.doc.settings,
            meta: data.doc.meta,
            title: data.title + ' (복구됨)',
            path: typeof data.path === 'string' ? data.path : null,
          });
          tab.saveFormat = data.saveFormat;
          tab.markDirty();
          if (tab.path) this.overwriteConfirm.set(tab.id, 'recovered');
          this.addDoc(tab);
        } catch {
          // 깨진 복구 파일은 지우지 않고 남겨 둔다 (유일한 사본일 수 있다)
          failed++;
          continue;
        }
      }
      done.push(item.id);
    }
    // 복구한 문서를 새 탭 이름으로 먼저 자동 저장한 뒤에 원래 복구 파일을 지운다 (그 사이에 또 꺼져도 남도록)
    if (r === 'yes') await this.autosaveNow(true);
    for (const id of done) platform.autosaveRemove(id);
    if (failed) this.toast(`복구 파일 ${failed}개를 읽지 못했습니다. 파일은 자동 저장 폴더에 그대로 두었습니다.`, 'warn', 8000);
  }

  // ---------------- 보기 ----------------
  setZoom(z: number, mode: AppController['zoomMode'] = 'custom', opts?: { pinching?: boolean }) {
    const prev = this.zoom;
    const pinching = !!opts?.pinching;
    const prec = pinching ? 1000 : 100;
    const zoom = Math.max(0.25, Math.min(4, Math.round(z * prec) / prec));
    // 창 크기를 바꾸는 동안 맞춤 배율이 그대로면 다시 그리지 않는다
    if (zoom === prev && mode === this.zoomMode && !pinching) return;
    viewState.zoom = zoom;
    this.zoom = zoom;
    this.zoomMode = mode;
    // 사용자가 배율을 바꿀 때만 (폭·쪽 맞춤이나 두 손가락 확대 도중은 아님): 줄여서 쪽이 가로로 둘 들어가면 여러 쪽 보기로, 다시 키우면 돌아온다
    if (!pinching && mode === 'custom' && this.prefs.autoMultiPage !== false && zoom !== prev) {
      if (!this.multiPage && zoom < prev && this.fitsTwoPages(zoom)) {
        this.autoMultiFrom = prev;
        this.multiPage = true;
      } else if (this.multiPage && this.autoMultiFrom != null && zoom > prev && !this.fitsTwoPages(zoom)) {
        this.autoMultiFrom = null;
        this.multiPage = false;
      }
    }
    this.emit();
    // 배율은 CSS 변환이라 쪽 나누기를 다시 잴 필요가 없다 (큰 문서에서 확대/축소 때마다 300ms 가 들었다)
    if (!pinching) this.savePrefs();
  }

  /** 두 손가락 확대/축소가 끝난 뒤 최종 배율을 정리·저장하고 필요하면 여러 쪽 보기로 전환한다 */
  finishPinchZoom(startZoom: number) {
    const zoom = Math.max(0.25, Math.min(4, Math.round(this.zoom * 100) / 100));
    viewState.zoom = zoom;
    this.zoom = zoom;
    this.zoomMode = 'custom';
    if (this.prefs.autoMultiPage !== false && zoom !== startZoom) {
      if (!this.multiPage && zoom < startZoom && this.fitsTwoPages(zoom)) {
        this.autoMultiFrom = startZoom;
        this.multiPage = true;
      } else if (this.multiPage && this.autoMultiFrom != null && zoom > startZoom && !this.fitsTwoPages(zoom)) {
        this.autoMultiFrom = null;
        this.multiPage = false;
      }
    }
    this.emit();
    this.savePrefs();
  }

  /** 이 배율에서 작업 영역에 쪽이 가로로 둘 이상 들어가는가 (여러 쪽 보기의 열 계산과 같은 식) */
  private fitsTwoPages(zoom: number): boolean {
    const tab = this.active;
    if (!tab || typeof document === 'undefined') return false;
    const ws = document.querySelector('.work > .workspace.multi, .work > .workspace:not(.hidden-doc):not(.mp-hidden)') as HTMLElement | null;
    if (!ws || !ws.clientWidth) return false;
    const W = Math.max(...printPlans(tab).map((p) => p.g.W));
    return ws.clientWidth >= 2 * W * zoom + 60;
  }

  setMultiPage(on: boolean) {
    if (this.multiPage === on) return;
    this.multiPage = on;
    this.autoMultiFrom = null;
    this.emit();
  }

  /** 여러 쪽 보기에서 쪽을 눌러 편집으로 돌아간다: 축소해서 들어온 경우엔 그 전 배율로 */
  leaveMultiPage() {
    const back = this.autoMultiFrom;
    this.autoMultiFrom = null;
    this.multiPage = false;
    if (back != null) {
      this.zoom = viewState.zoom = back;
      this.zoomMode = 'custom';
      this.savePrefs();
    }
    this.emit();
  }

  toggleView(k: keyof ViewOptions) {
    this.view = { ...this.view, [k]: !this.view[k] };
    this.emit();
    this.savePrefs();
    setTimeout(() => window.dispatchEvent(new Event('kite:relayout')), 0);
  }

  /** 글꼴 목록 (서식 도구 상자가 매번 그릴 때 부르므로, 시스템 글꼴·최근 글꼴이 그대로면 앞서 만든 것을 돌려준다) */
  private fontListCache: { sys: string[]; recent: string[]; value: { korean: string[]; others: string[]; recent: string[] } } | null = null;
  fontList(): { korean: string[]; others: string[]; recent: string[] } {
    const c = this.fontListCache;
    if (c && c.sys === this.systemFonts && c.recent === this.prefs.recentFonts) return c.value;
    const value = this.buildFontList();
    this.fontListCache = { sys: this.systemFonts, recent: this.prefs.recentFonts, value };
    return value;
  }

  private buildFontList(): { korean: string[]; others: string[]; recent: string[] } {
    const sys = this.systemFonts;
    const isKo = (s: string) => /[가-힯]/.test(s);
    const set = new Set<string>();
    if (sys.length) {
      sys.forEach((f) => !f.startsWith('@') && set.add(f));
      set.add('함초롬바탕');
      set.add('함초롬돋움');
    } else {
      KOREAN_FONTS.forEach((f) => set.add(f));
      LATIN_FONTS.forEach((f) => set.add(f));
    }
    const all = [...set];
    const ko = new Intl.Collator('ko');
    const en = new Intl.Collator('en');
    return {
      recent: this.prefs.recentFonts.slice(0, 6),
      korean: all.filter(isKo).sort(ko.compare),
      others: all.filter((f) => !isKo(f)).sort(en.compare),
    };
  }

  rememberFont(f: string) {
    this.prefs.recentFonts = [f, ...this.prefs.recentFonts.filter((x) => x !== f)].slice(0, 8);
    this.savePrefs();
  }
}

export const app = new AppController();

/** 보호된 문서를 열 때 알림 */
export function protectNotice(p: DocProtect): string {
  const limits = [p.noCopy && '복사', p.noPrint && '인쇄'].filter(Boolean).join('·');
  return `배포용 문서라 읽기 전용으로 열었습니다. 고치거나 저장할 수 없고${limits ? `, ${limits}도 막혀 있습니다` : ''}.`;
}
