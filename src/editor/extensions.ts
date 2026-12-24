import { getSchema, type AnyExtension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import TextStyle from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import FontFamily from '@tiptap/extension-font-family';
import { fontStack, fontWeightFallback } from '../fonts';
import Highlight from '@tiptap/extension-highlight';
import { normColor } from '../formats/common';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import Link from '@tiptap/extension-link';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import CharacterCount from '@tiptap/extension-character-count';
import type { Schema } from '@tiptap/pm/model';
import { ParagraphFormat } from './extensions/paragraphFormat';
import { MathInline } from './extensions/math';
import { TextStyleExt } from './extensions/textStyleExt';
import {
  KImage,
  Bookmark,
  PageBreak,
  ColumnBreak,
  Footnote,
  KBulletList,
  KOrderedList,
  KTable,
  KTableCell, KTableRow,
  KTableHeader,
  KeyboardExtras,
  CellNoWrap,
  TextBox,
  TabStop,
  ParaHeadMark,
} from './extensions/nodes';
import { Search } from './extensions/search';
import { installFastForChild } from './decoSet';

// 아주 긴 문서에서 꾸밈 찾기가 블록 수의 제곱만큼 느려지지 않게 (decoSet)
installFastForChild();
import { Pagination } from './extensions/pagination';
import { TableResize } from './extensions/tableResize';
import { CheckMarks } from './extensions/checkMarks';
import { Insertion, Deletion, TrackChanges } from './extensions/trackChanges';
import { TrackRange } from './extensions/trackRange';
import { CommentMark } from './extensions/comments';
import { HwpMetrics } from './extensions/hwpMetrics';
import { HwpKeep } from './extensions/hwpKeep';
import { TabFill } from './extensions/tabFill';
import { Sections } from './extensions/sections';
import { Shape } from './extensions/shape';
import { FloatWrap } from './extensions/floatWrap';
import { ObjectPick } from './extensions/objectPick';
import { ClickHere } from './extensions/clickHere';
import { CrossRef } from './extensions/crossRef';
import { Formula } from './extensions/formula';
import { AutoNum, Compose, KStrike, KUnderline, Ruby } from './extensions/charMarks';

/** 문서 스키마를 구성하는 확장 (편집기 없이 변환에도 사용) */
export function getExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      bulletList: false,
      orderedList: false,
      // 취소선은 종류·색을 가진 것으로 바꿔 쓴다 (KStrike)
      strike: false,
      history: { depth: 1000, newGroupDelay: 600 },
      dropcursor: { color: '#2f6fd6', width: 2 },
    }),
    KUnderline,
    KStrike,
    Ruby,
    Compose,
    AutoNum,
    ClickHere,
    CrossRef,
    Formula,
    TextStyle,
    Color,
    // 글꼴 이름은 그대로 저장하고, 화면에는 대체 글꼴 목록을 붙여 그린다
    FontFamily.extend({
      // 글꼴을 고르면 한글 문서에서 온 언어별 글꼴(영문·한자·기호)도 그 글꼴로 통일한다
      addCommands() {
        return {
          ...this.parent?.(),
          setFontFamily:
            (fontFamily: string) =>
            ({ chain }: any) =>
              chain().setMark('textStyle', { fontFamily, langFonts: null, eaFont: null }).run(),
        };
      },
      addGlobalAttributes() {
        return [
          {
            types: this.options.types,
            attributes: {
              fontFamily: {
                default: null,
                parseHTML: (el: HTMLElement) => el.style.fontFamily?.split(',')[0].replace(/['"]/g, '').trim() || null,
                renderHTML: (a: Record<string, any>) => {
                  if (!a.fontFamily) return {};
                  const w = fontWeightFallback(String(a.fontFamily));
                  // eaFont: Word 문서의 한글 글꼴 (영문 글꼴에 없는 글자를 그린다)
                  const ea = typeof a.eaFont === 'string' && a.eaFont.trim() ? a.eaFont : null;
                  return { style: `font-family: ${fontStack(a.fontFamily, { ea })}${w ? `; font-weight: ${w}` : ''}` };
                },
              },
            },
          },
        ];
      },
    }),
    // 형광펜 색도 색 값만 받는다
    Highlight.extend({
      addAttributes() {
        return {
          color: {
            default: null,
            parseHTML: (el: HTMLElement) => normColor(el.getAttribute('data-color') || el.style.backgroundColor),
            renderHTML: (a: Record<string, any>) => {
              const c = normColor(a.color);
              return c ? { 'data-color': c, style: `background-color: ${c}; color: inherit` } : {};
            },
          },
        };
      },
    }).configure({ multicolor: true }),
    Subscript,
    Superscript,
    Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { rel: null, target: null } }),
    KImage,
    KTable,
    KTableRow,
    KTableHeader,
    KTableCell,
    KBulletList,
    KOrderedList,
    TaskList,
    TaskItem.configure({ nested: true }),
    ParagraphFormat,
    TextStyleExt,
    Bookmark,
    PageBreak,
    ColumnBreak,
    Footnote,
    MathInline,
    TextBox,
    TabStop,
    Shape,
    ParaHeadMark,
    // 검토: 변경 내용(넣음/지움)과 메모
    Insertion,
    Deletion,
    CommentMark,
  ];
}

/** 편집 화면용 확장 (스키마 + 편집 기능) */
export function getEditorExtensions(): AnyExtension[] {
  return [...getExtensions(), KeyboardExtras, CellNoWrap, Search, CharacterCount, Pagination, TableResize, CheckMarks, TrackChanges, TrackRange, HwpMetrics, HwpKeep, Sections, TabFill, FloatWrap, ObjectPick];
}

let cachedSchema: Schema | null = null;
export function getDocSchema(): Schema {
  if (!cachedSchema) cachedSchema = getSchema(getExtensions());
  return cachedSchema;
}
