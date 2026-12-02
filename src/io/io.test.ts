import { describe, expect, it } from 'vitest';
import { rowsToParsed, sanitizeSpreadsheetCell } from './spreadsheet';
import { questionFingerprint } from './convert';
import { simpleJsonToParsed } from './qbank';

describe('spreadsheet security & parsing', () => {
  it('neutralizes spreadsheet formula injection prefixes', () => {
    expect(sanitizeSpreadsheetCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(sanitizeSpreadsheetCell('+1+1')).toBe("'+1+1");
    expect(sanitizeSpreadsheetCell('-2+3')).toBe("'-2+3");
    expect(sanitizeSpreadsheetCell('@cmd')).toBe("'@cmd");
    expect(sanitizeSpreadsheetCell('普通文本')).toBe('普通文本');
    expect(sanitizeSpreadsheetCell('')).toBe('');
  });

  it('parses spreadsheet rows with Chinese/English headers', () => {
    const items = rowsToParsed([
      {
        题型: '多选',
        题干: '属于质数的有？',
        选项A: '2',
        选项B: '3',
        选项C: '4',
        答案: 'AB',
        解析: '4 不是质数',
        章节: '数学/数论',
        标签: '基础,高频',
        难度: '2',
      },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].type).toBe('multiple');
    expect(items[0].answer).toEqual(['0', '1']);
    expect(items[0].chapterPath).toEqual(['数学', '数论']);
    expect(items[0].tags).toEqual(['基础', '高频']);
  });
});

describe('deduplication fingerprint & simple JSON', () => {
  it('normalizes whitespace, fullwidth chars, and option order without false-positiving generic stems', () => {
    const f1 = questionFingerprint('single', '中国的 首都是？', ['北京', '上海']);
    const f2 = questionFingerprint('single', '中国的首都是?', ['上海', '北京']);
    const f3 = questionFingerprint('multiple', '中国的首都是?', ['北京', '上海']);
    expect(f1).toBe(f2);
    expect(f1).not.toBe(f3);

    // 真实案例：同题干“下列哪一句表述是错误的（）”但选项不同，绝不能误判为重复题
    const generic1 = questionFingerprint('single', '下列哪一句表述是错误的（      ）', ['价值规律是商品生产的基本规律', '等价交换']);
    const generic2 = questionFingerprint('single', '下列哪一句表述是错误的（）', ['商品的价值包括质的规定与量的规定', '价值实体']);
    expect(generic1).not.toBe(generic2);

    // 材料题共用通用题干但子题不同，不能误杀去重
    const mat1 = questionFingerprint('material', '阅读以下材料，回答问题', [], [generic1]);
    const mat2 = questionFingerprint('material', '阅读以下材料，回答问题', [], [generic2]);
    const mat1Dup = questionFingerprint('material', '阅读以下材料，回答问题', [], [generic1]);
    expect(mat1).not.toBe(mat2);
    expect(mat1).toBe(mat1Dup);
  });

  it('converts simple JSON list into ParsedQuestion', () => {
    const list = simpleJsonToParsed([
      { type: '判断', stem: '地球是圆的', answer: '对', chapter: '地理/常识', tags: ['入门'], difficulty: 1 },
    ]);
    expect(list[0].type).toBe('judge');
    expect(list[0].answer).toEqual(['true']);
    expect(list[0].chapterPath).toEqual(['地理', '常识']);
  });
});
