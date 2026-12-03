import { describe, expect, it } from 'vitest';
import {
  ANALYSIS_TEMPLATE,
  appendAnalysisTemplate,
  computeKnowledgeDiagnostics,
  extractKnowledgeTags,
  hasAnalysisTemplate,
  parseAnalysisSections,
  SECTION_ORDER,
  SECTION_TITLE,
} from './analysis';
import type { Question, QuestionStat } from '../db/types';

describe('parseAnalysisSections', () => {
  it('无标记时返回全文，sections 为空', () => {
    const text = '先看题干。\n再用排除法。';
    const p = parseAnalysisSections(text);
    expect(p.body).toBe('先看题干。\n再用排除法。');
    expect(p.sections).toEqual([]);
  });

  it('空文本返回空正文与空分块', () => {
    expect(parseAnalysisSections('')).toEqual({ body: '', sections: [] });
    expect(parseAnalysisSections('   \n\n ')).toEqual({ body: '', sections: [] });
  });

  it('四类方括号标记各自识别，kind / title / text 正确', () => {
    const text = ['【考点】', '主语判断', '【口诀】', '先找主语', '【易错点】', '别把定语当主语', '【举一反三】', '被动句同理'].join('\n');
    const p = parseAnalysisSections(text);
    expect(p.body).toBe('');
    expect(p.sections).toEqual([
      { kind: 'term', title: '考点', text: '主语判断' },
      { kind: 'mnemonic', title: '记忆口诀', text: '先找主语' },
      { kind: 'pitfall', title: '易错点', text: '别把定语当主语' },
      { kind: 'extend', title: '举一反三', text: '被动句同理' },
    ]);
  });

  it('识别行内的方括号标记（正文。+【口诀】）', () => {
    const p = parseAnalysisSections('正文。【口诀】先看主语');
    expect(p.body).toBe('正文。');
    expect(p.sections).toEqual([{ kind: 'mnemonic', title: '记忆口诀', text: '先看主语' }]);
  });

  it('冒号形式仅在行首生效，正文中间的“考点：”不切分', () => {
    const p = parseAnalysisSections(['这是正文。考点：主语一般在句首。', '考点：行首要识别'].join('\n'));
    expect(p.body).toBe('这是正文。考点：主语一般在句首。');
    expect(p.sections).toEqual([{ kind: 'term', title: '考点', text: '行首要识别' }]);
  });

  it('行首冒号允许缩进，横排半角冒号同样识别', () => {
    const p = parseAnalysisSections(['  【无标记正文】', '  口诀:先看主语', '易错点: 忽略定语'].join('\n'));
    expect(p.body).toBe('【无标记正文】');
    expect(p.sections).toEqual([
      { kind: 'mnemonic', title: '记忆口诀', text: '先看主语' },
      { kind: 'pitfall', title: '易错点', text: '忽略定语' },
    ]);
  });

  it('同类标记出现多次时合并为一个分块（\\n 连接）', () => {
    const p = parseAnalysisSections(['【口诀】先看主语', '【口诀】再看谓语'].join('\n'));
    expect(p.body).toBe('');
    expect(p.sections).toEqual([{ kind: 'mnemonic', title: '记忆口诀', text: '先看主语\n再看谓语' }]);
  });

  it('多行内容保留换行与 Markdown / 公式', () => {
    const text = ['【口诀】', '- **先看主语**', '- 再看谓语', '', '注意 $a+b$ 的顺序'].join('\n');
    const p = parseAnalysisSections(text);
    expect(p.body).toBe('');
    expect(p.sections).toEqual([
      { kind: 'mnemonic', title: '记忆口诀', text: '- **先看主语**\n- 再看谓语\n\n注意 $a+b$ 的顺序' },
    ]);
  });

  it('识别别名【记忆口诀】与【易错】', () => {
    const p = parseAnalysisSections(['【记忆口诀】三长一短选最短', '【易错】混淆“必须”与“可以”'].join('\n'));
    expect(p.sections).toEqual([
      { kind: 'mnemonic', title: '记忆口诀', text: '三长一短选最短' },
      { kind: 'pitfall', title: '易错点', text: '混淆“必须”与“可以”' },
    ]);
  });

  it('代码块内的标记不识别', () => {
    const text = ['正文', '```', '【口诀】不应识别', '```', '', '【口诀】真口诀'].join('\n');
    const p = parseAnalysisSections(text);
    expect(p.body).toBe('正文\n```\n【口诀】不应识别\n```');
    expect(p.sections).toEqual([{ kind: 'mnemonic', title: '记忆口诀', text: '真口诀' }]);
  });

  it('标记前有正文、标记后内容归入该分块（混合情况）', () => {
    const text = ['先看题干。', '【口诀】先找主语', '最后再检查一遍。'].join('\n');
    const p = parseAnalysisSections(text);
    expect(p.body).toBe('先看题干。');
    expect(p.sections).toEqual([{ kind: 'mnemonic', title: '记忆口诀', text: '先找主语\n最后再检查一遍。' }]);
  });

  it('内容为空的分类不产出分块（不渲染空卡片）', () => {
    const p = parseAnalysisSections('【考点】【口诀】先看主语');
    expect(p.body).toBe('');
    expect(p.sections).toEqual([{ kind: 'mnemonic', title: '记忆口诀', text: '先看主语' }]);
  });

  it('标记紧邻时逐个切开，不把后续标记吞进前一段', () => {
    const p = parseAnalysisSections('【考点】A【口诀】B【易错点】C【举一反三】D');
    expect(p.body).toBe('');
    expect(p.sections).toEqual([
      { kind: 'term', title: '考点', text: 'A' },
      { kind: 'mnemonic', title: '记忆口诀', text: 'B' },
      { kind: 'pitfall', title: '易错点', text: 'C' },
      { kind: 'extend', title: '举一反三', text: 'D' },
    ]);
  });

  it('去掉分块开头多余的冒号与句号，空分块被丢弃', () => {
    const p = parseAnalysisSections(['【口诀】：。先看主语', '【举一反三】', '【易错点】别硬背'].join('\n'));
    expect(p.body).toBe('');
    expect(p.sections).toEqual([
      { kind: 'mnemonic', title: '记忆口诀', text: '先看主语' },
      { kind: 'pitfall', title: '易错点', text: '别硬背' },
    ]);
  });

  it('半角方括号 [口诀] 不被识别', () => {
    const p = parseAnalysisSections('用 [口诀] 标注也可以，但这只是正文。');
    expect(p.body).toBe('用 [口诀] 标注也可以，但这只是正文。');
    expect(p.sections).toEqual([]);
  });

  it('只有结构化分块、没有正文时 body 为空字符串', () => {
    const p = parseAnalysisSections('【考点】主语判断');
    expect(p.body).toBe('');
    expect(p.sections).toHaveLength(1);
  });
});

describe('analysis 常量与编辑器模板工具', () => {
  it('SECTION_TITLE / SECTION_ORDER 覆盖四类', () => {
    expect(SECTION_ORDER).toEqual(['term', 'mnemonic', 'pitfall', 'extend']);
    expect(SECTION_ORDER.map((k) => SECTION_TITLE[k])).toEqual(['考点', '记忆口诀', '易错点', '举一反三']);
  });

  it('appendAnalysisTemplate 空内容直接插入模板', () => {
    expect(appendAnalysisTemplate('')).toBe(ANALYSIS_TEMPLATE);
    expect(appendAnalysisTemplate('   ')).toBe(ANALYSIS_TEMPLATE);
  });

  it('appendAnalysisTemplate 在已有内容后空一行追加，不覆盖原内容', () => {
    const out = appendAnalysisTemplate('原来的解析。');
    expect(out).toBe(`原来的解析。\n\n${ANALYSIS_TEMPLATE}`);
    expect(out.startsWith('原来的解析。')).toBe(true);
    expect(out.endsWith('【举一反三】')).toBe(true);
  });

  it('hasAnalysisTemplate 能识别方括号与行首冒号模板', () => {
    expect(hasAnalysisTemplate('')).toBe(false);
    expect(hasAnalysisTemplate('普通解析，没有结构。')).toBe(false);
    expect(hasAnalysisTemplate('【口诀】看主语')).toBe(true);
    expect(hasAnalysisTemplate('考点：行首冒号')).toBe(true);
    expect(hasAnalysisTemplate('正文提到考点：但不在行首')).toBe(false);
  });

  it('extractKnowledgeTags 自动从【考点】提取并拆分知识点标签', () => {
    expect(extractKnowledgeTags('正文。\n【考点】一元论/二元论\n【口诀】都是一元论')).toEqual(['一元论', '二元论']);
    expect(extractKnowledgeTags('【考点】马克思主义哲学的组成部分。')).toEqual(['马克思主义哲学的组成部分']);
    expect(extractKnowledgeTags('普通解析无考点')).toEqual([]);
  });

  it('computeKnowledgeDiagnostics 汇总高频与薄弱考点统计', () => {
    const mkQ = (id: string, analysis: string, tags: string[] = []): Question => ({
      id,
      bankId: 'b',
      chapterId: null,
      parentId: null,
      type: 'single',
      stem: 's',
      options: [],
      answer: [],
      analysis,
      tags,
      difficulty: 3,
      allowShuffle: true,
      version: 1,
      createdAt: 0,
      updatedAt: 0,
    });
    const qs = [
      mkQ('q1', '【考点】量变质变规律'),
      mkQ('q2', '【考点】量变质变规律'),
      mkQ('q3', '【考点】意识的本质'),
    ];
    const stats = new Map<string, QuestionStat>([
      ['q1', { questionId: 'q1', bankId: 'b', total: 2, correct: 1, streak: 0, inWrongBook: true, lastAttemptAt: 1, starred: false, note: '', updatedAt: 1 }],
      ['q2', { questionId: 'q2', bankId: 'b', total: 2, correct: 2, streak: 2, inWrongBook: false, lastAttemptAt: 1, starred: false, note: '', updatedAt: 1 }],
    ]);
    const diag = computeKnowledgeDiagnostics(qs, stats);
    const m = new Map(diag.map((d) => [d.name, d]));
    expect(m.get('量变质变规律')?.questionCount).toBe(2);
    expect(m.get('量变质变规律')?.wrongBookCount).toBe(1);
    expect(m.get('量变质变规律')?.accuracy).toBeCloseTo(0.75);
    expect(m.get('意识的本质')?.accuracy).toBeNull();
  });

  it('recognizes colon aliases 记忆口诀： and 易错： consistently with bracket markers', () => {
    const parsed = parseAnalysisSections('记忆口诀：先看主语再看谓语\n易错：容易混淆状语');
    expect(parsed.sections).toEqual([
      { kind: 'mnemonic', title: '记忆口诀', text: '先看主语再看谓语' },
      { kind: 'pitfall', title: '易错点', text: '容易混淆状语' },
    ]);
  });
});
