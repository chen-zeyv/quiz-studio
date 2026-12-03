import { describe, expect, it } from 'vitest';
import { applyDetachedAnswers, parseDetachedAnswers, parseQuestionText } from './textParser';
import { rowsToParsed } from '../io/spreadsheet';

describe('parseQuestionText', () => {
  it('parses chapters, choice, judge, fill, subjective', () => {
    const text = `# 2024 模拟卷
## 第一章 常识
### 第一节 地理
1. [单选] 中国的首都是？
A. 上海
B. 北京
C. 广州
D. 深圳
答案：B
解析：北京是首都。
标签：基础, 高频
难度：1

2. 下列属于质数的是（ ）
A、2  B、3  C、4  D、5
【答案】ABD

## 第二章 物理
3. 光在真空中传播速度约为 3×10^8 m/s。
答案：对

4. 勾股定理：$a^2+b^2=$____，圆面积 S = ____
答案：c^2|c²；πr^2

5. 简述牛顿第一定律。
答案：物体在不受外力时保持静止或匀速直线运动。
解析：
惯性定律，
多行解析。`;
    const { items, warnings } = parseQuestionText(text);
    expect(warnings).toEqual([]);
    expect(items).toHaveLength(5);

    expect(items[0]).toMatchObject({
      type: 'single',
      chapterPath: ['2024 模拟卷', '第一章 常识', '第一节 地理'],
      stem: '中国的首都是？',
      options: ['上海', '北京', '广州', '深圳'],
      answer: ['1'],
      analysis: '北京是首都。',
      tags: ['基础', '高频'],
      difficulty: 1,
    });
    expect(items[1]).toMatchObject({ type: 'multiple', options: ['2', '3', '4', '5'], answer: ['0', '1', '3'] });
    expect(items[2]).toMatchObject({ type: 'judge', answer: ['true'], chapterPath: ['2024 模拟卷', '第二章 物理'] });
    expect(items[3]).toMatchObject({ type: 'fill', answer: ['c^2|c²', 'πr^2'] });
    expect(items[4].type).toBe('subjective');
    expect(items[4].analysis).toBe('惯性定律，\n多行解析。');
  });

  it('parses material questions with (n) sub-questions', () => {
    const { items } = parseQuestionText(`1. [材料] 阅读下面材料回答问题。
某公司 2023 年营收 100 亿元。
(1) 营收是多少？
A. 50 亿
B. 100 亿
答案：B
(2) 判断：营收超过 80 亿。
答案：√
2. 独立的题
答案：x`);
    expect(items).toHaveLength(2);
    expect(items[0].type).toBe('material');
    expect(items[0].stem).toContain('某公司');
    expect(items[0].children.map((c) => c.type)).toEqual(['single', 'judge']);
    expect(items[1].type).toBe('judge');
  });

  it('keeps code blocks intact and warns on missing answers', () => {
    const { items, warnings } = parseQuestionText('1. 输出是什么？\n```js\n1. console.log(1)\nA. 不是选项\n```\nA. 1\nB. 2\n');
    expect(items).toHaveLength(1);
    expect(items[0].stem).toContain('console.log');
    expect(items[0].options).toEqual(['1', '2']);
    expect(warnings.length).toBeGreaterThan(0);
  });
});

describe('rowsToParsed', () => {
  it('maps spreadsheet columns', () => {
    const [p] = rowsToParsed([
      { 题型: '多选', 题干: 'x', 选项A: '1', 选项B: '2', 选项C: '3', 答案: 'AC', 章节: '一/二', 标签: 'a，b', 难度: '4' },
    ]);
    expect(p).toMatchObject({ type: 'multiple', options: ['1', '2', '3'], answer: ['0', '2'], chapterPath: ['一', '二'], tags: ['a', 'b'], difficulty: 4 });
  });
});

describe('Word/PDF detached answers & Chinese section headers', () => {  it('auto-pairs trailing 参考答案 section (range + per-item analysis)', () => {
    const exam = `一、单项选择题
1. 地球绕太阳公转一周约为？
A. 24小时
B. 365天
C. 30天
D. 7天
2. 下列哪个是偶数？
A. 1
B. 3
C. 4
D. 5

二、判断题
3. 太阳从东边升起。

参考答案与解析
1. B 解析：公转周期约 365 天。
2. C
3. 对`;
    const { items, warnings } = parseQuestionText(exam);
    expect(warnings).toEqual([]);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ type: 'single', answer: ['1'], analysis: '公转周期约 365 天。' });
    expect(items[1]).toMatchObject({ type: 'single', answer: ['2'] });
    expect(items[2]).toMatchObject({ type: 'judge', answer: ['true'] });
  });

  it('parses compact range & inline detached answers', () => {
    const m = parseDetachedAnswers('1-3 ABC  4-5 DD\n6.AC 7.对');
    expect(m.get(1)?.answer).toBe('A');
    expect(m.get(3)?.answer).toBe('C');
    expect(m.get(5)?.answer).toBe('D');
    expect(m.get(6)?.answer).toBe('AC');
    expect(m.get(7)?.answer).toBe('对');

    const { items } = parseQuestionText('1. Q1\nA. a\nB. b\n2. Q2\nA. a\nB. b');
    const paired = applyDetachedAnswers(items, '1-2 BA');
    expect(paired.matched).toBe(2);
    expect(paired.items[0].answer).toEqual(['1']);
    expect(paired.items[1].answer).toEqual(['0']);
  });
});

const CHOICE_BODY = `1. 中国的首都是？
A. 上海
B. 北京
C. 广州
D. 深圳`;

describe('解析字段提取（同行多字段 / 别名 / 裸标签）', () => {
  it('parses 【答案】与【解析】写在同一行', () => {
    const { items } = parseQuestionText(`${CHOICE_BODY}\n【答案】B【解析】乙才对。`);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: 'single', stem: '中国的首都是？', answer: ['1'], analysis: '乙才对。' });
    expect(items[0].options).toEqual(['上海', '北京', '广州', '深圳']);
  });

  it('parses 答案：与 解析：写在同一行（含句号分隔与半角冒号）', () => {
    const a = parseQuestionText(`${CHOICE_BODY}\n答案：B 解析：乙才对。`);
    expect(a.items[0]).toMatchObject({ answer: ['1'], analysis: '乙才对。' });

    const b = parseQuestionText(`${CHOICE_BODY}\n答案:B 解析:乙才对`);
    expect(b.items[0]).toMatchObject({ answer: ['1'], analysis: '乙才对' });

    const c = parseQuestionText(`${CHOICE_BODY}\n答案：B。解析：乙才对。`);
    expect(c.items[0]).toMatchObject({ answer: ['1'], analysis: '乙才对。' });
  });

  it('parses 选项与字段同行，且最后一项选项不被污染', () => {
    const { items } = parseQuestionText('1. 下列哪项是对的？\nA. 甲 B. 乙 C. 丙 D. 丁 答案：B 解析：乙才对。');
    expect(items).toHaveLength(1);
    expect(items[0].options).toEqual(['甲', '乙', '丙', '丁']);
    expect(items[0].answer).toEqual(['1']);
    expect(items[0].analysis).toBe('乙才对。');
  });

  it('parses 【试题解析】别名', () => {
    const { items } = parseQuestionText('1. 地球是圆的。\n答案：对\n【试题解析】常识判断，太阳系行星均为球体。');
    expect(items[0]).toMatchObject({ type: 'judge', answer: ['true'], analysis: '常识判断，太阳系行星均为球体。' });
  });

  it('parses 裸标签“解析”并收录其后所有行', () => {
    const { items } = parseQuestionText(`${CHOICE_BODY}\n答案：B\n解析\n乙才对。\n第二行解析。`);
    expect(items[0].answer).toEqual(['1']);
    expect(items[0].analysis).toBe('乙才对。\n第二行解析。');
  });

  it('parses 分析：别名并支持多行续行', () => {
    const { items } = parseQuestionText(`${CHOICE_BODY}\n答案：B\n分析：乙才对。\n补充第二行。`);
    expect(items[0]).toMatchObject({ answer: ['1'], analysis: '乙才对。\n补充第二行。' });
  });

  it('does not treat plain stem words as analysis field', () => {
    const { items } = parseQuestionText('1. 请分析：下面数据说明了什么？\n答案：略');
    expect(items[0].stem).toBe('请分析：下面数据说明了什么？');
    expect(items[0].analysis).toBe('');
    expect(items[0].answer).toEqual(['略']);

    // 题干本身以“分析：”开头时同样必须保留为题干
    const b = parseQuestionText('1. 分析：下面数据说明了什么？\n答案：略');
    expect(b.items[0].stem).toBe('分析：下面数据说明了什么？');
    expect(b.items[0].analysis).toBe('');
  });

  it('parses detached answers written as 1.【答案】B【解析】… with multi-line analysis', () => {
    const m = parseDetachedAnswers('1.【答案】B【解析】乙才对。\n继续说明。\n2、C\n3 D');
    expect(m.get(1)).toEqual({ answer: 'B', analysis: '乙才对。\n继续说明。' });
    expect(m.get(2)?.answer).toBe('C');
    expect(m.get(3)?.answer).toBe('D');
  });

  it('keeps 选项正文以“分析：”开头时不切字段', () => {
    const { items } = parseQuestionText('1. 题干\nA. 甲\nB. 乙\nC. 分析：下列数据\nD. 丁\n答案：C\n解析：应选 C。');
    expect(items).toHaveLength(1);
    expect(items[0].options).toEqual(['甲', '乙', '分析：下列数据', '丁']);
    expect(items[0].answer).toEqual(['2']);
    expect(items[0].analysis).toBe('应选 C。');
  });

  it('strips trailing punctuation from inline answer value', () => {
    const { items } = parseQuestionText(`${CHOICE_BODY}\n答案：B。解析：乙才对。`);
    expect(items[0].answer).toEqual(['1']);
    expect(items[0].analysis).toBe('乙才对。');
    expect(items[0].stem).toBe('中国的首都是？');
  });

  it('splits analysis glued to the answer value without any separator', () => {
    const a = parseQuestionText(`${CHOICE_BODY}\n答案：B解析：乙才对。`);
    expect(a.items[0]).toMatchObject({ answer: ['1'], analysis: '乙才对。' });
    expect(a.items[0].options).toEqual(['上海', '北京', '广州', '深圳']);

    // 填空：不再出现 answer=['甲解析：说明']
    const b = parseQuestionText('1. 中国的首都是____\n答案：北京解析：首都为北京。');
    expect(b.items[0].type).toBe('fill');
    expect(b.items[0].answer).toEqual(['北京']);
    expect(b.items[0].analysis).toBe('首都为北京。');

    // 简答：答案只保留要点，解析不含答案内容
    const c = parseQuestionText('1. 简述本方案的要点。\n答案：要点一；要点二解析：补充说明。');
    expect(c.items[0].type).toBe('subjective');
    expect(c.items[0].answer).toEqual(['要点一；要点二']);
    expect(c.items[0].analysis).toBe('补充说明。');

    const d = parseQuestionText('1. 简述地球形状。\n答案：球体详解：近似椭球。');
    expect(d.items[0].answer).toEqual(['球体']);
    expect(d.items[0].analysis).toBe('近似椭球。');
  });

  it('keeps “分析” 出现在解析正文中时不再二次切分', () => {
    const { items } = parseQuestionText(`${CHOICE_BODY}\n答案：B 解析：应选乙。分析过程见教材`);
    expect(items[0].answer).toEqual(['1']);
    expect(items[0].analysis).toBe('应选乙。分析过程见教材');

    // 全称标签各自独占一行时同样正确
    const d = parseQuestionText('1. 某题\nA. 甲\nB. 乙\n正确答案：B\n答案解析：应选乙。');
    expect(d.items[0]).toMatchObject({ type: 'single', answer: ['1'], analysis: '应选乙。' });
  });

  it('splits analysis glued to the answer in detached answers too', () => {
    const m = parseDetachedAnswers('1. B解析：乙才对。\n2. 甲解析: 说明');
    expect(m.get(1)).toEqual({ answer: 'B', analysis: '乙才对。' });
    expect(m.get(2)).toEqual({ answer: '甲', analysis: '说明' });
  });

  it('parses indented field lines (Word/PDF 提取常见缩进)', () => {
    const { items } = parseQuestionText(`${CHOICE_BODY}\n  答案：B\n  解析：乙才对。`);
    expect(items[0]).toMatchObject({ answer: ['1'], analysis: '乙才对。' });
  });

  it('parses detached 1.【答案】B【解析】… back to the question', () => {
    const { items } = parseQuestionText('1. Q1\nA. a\nB. b\n2. Q2\nA. a\nB. b');
    const paired = applyDetachedAnswers(items, '1.【答案】B【解析】乙才对。\n继续说明。\n2. A');
    expect(paired.matched).toBe(2);
    expect(paired.items[0]).toMatchObject({ answer: ['1'], analysis: '乙才对。\n继续说明。' });
    expect(paired.items[1].answer).toEqual(['0']);
  });

  it('parses options glued together without separator (…具体D. …)', () => {
    const { items } = parseQuestionText('1. 题干（）\nA. 甲    B. 乙    C. 丙D. 丁\n【答案】ABCD');
    expect(items[0].options).toEqual(['甲', '乙', '丙', '丁']);
    expect(items[0].answer).toEqual(['0', '1', '2', '3']);
  });

  it('moves the A option written at the end of the stem line', () => {
    const { items } = parseQuestionText('1. 题干说明（）    A. 甲\nB. 乙\nC. 丙\nD. 丁\n【答案】B');
    expect(items[0].stem).toBe('题干说明（）');
    expect(items[0].options).toEqual(['甲', '乙', '丙', '丁']);
    expect(items[0].answer).toEqual(['1']);
  });

  describe('判断题题干末尾残留答案', () => {    it('剥离“。错”这类写在题干里的答案', () => {
      const { items } = parseQuestionText(
        '1. 社会进步是不可抗拒的历史潮流，因此，社会发展是直线上升的。错\n【答案】错\n【解析】前进性与曲折性统一。',
      );
      expect(items[0].type).toBe('judge');
      expect(items[0].stem).toBe('社会进步是不可抗拒的历史潮流，因此，社会发展是直线上升的。');
      expect(items[0].answer).toEqual(['false']);
    });

    it('剥离空格分隔的“ 对”与符号“√”', () => {
      const { items } = parseQuestionText('1. 十月革命实现了社会主义从理想到现实 对\n【答案】对\n2. 剩余价值在流通中产生 √\n【答案】错');
      expect(items[0].stem).toBe('十月革命实现了社会主义从理想到现实');
      expect(items[0].answer).toEqual(['true']);
      expect(items[1].stem).toBe('剩余价值在流通中产生');
      expect(items[1].answer).toEqual(['false']);
    });

    it('不误伤“是正确的”“下列说法错误”这类题干本义', () => {
      const { items } = parseQuestionText(
        '1. 这种说法是正确的\n【答案】错\n2. 下列说法错误的是\nA. 甲\nB. 乙\n【答案】B',
      );
      expect(items[0].stem).toBe('这种说法是正确的');
      expect(items[1].stem).toBe('下列说法错误的是');
    });
  });

  describe('题干括号内嵌答案提取与防泄题遮盖', () => {
    it('自动提取并遮盖题干末尾单选答案（B）', () => {
      const { items, warnings } = parseQuestionText(
        '1. 利用人工智能预测蛋白质三维结构说明（B）\nA. 人工智能可以取代人类意识\nB. 实践工具延伸了人类认识器官\nC. 科学发现不再依赖实践\nD. 真理是主观的',
      );
      expect(warnings).toEqual([]);
      expect(items[0].type).toBe('single');
      expect(items[0].stem).toBe('利用人工智能预测蛋白质三维结构说明（　）');
      expect(items[0].answer).toEqual(['1']);
    });

    it('同时存在题干（B）和独立【答案】B 时，仍遮盖题干防泄题', () => {
      const { items } = parseQuestionText(
        '1. 利用人工智能预测蛋白质三维结构说明（B）\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n答案：B\n解析：科技赋能认识。',
      );
      expect(items[0].stem).toBe('利用人工智能预测蛋白质三维结构说明（　）');
      expect(items[0].answer).toEqual(['1']);
      expect(items[0].analysis).toBe('科技赋能认识。');
    });

    it('支持多选内嵌（A、C）与判断内嵌（√）且不误伤如图(A)所示', () => {
      const { items, warnings } = parseQuestionText(
        '1. 下列属于马克思主义基本立场的是（A、C）。\nA. 人民立场\nB. 唯心主义\nC. 实践观点\nD. 宿命论\n2. 实践是检验真理的唯一标准。（√）\n3. 如图(A)所示，该电路中电流方向为（ ）\nA. 顺时针\nB. 逆时针\n答案：B',
      );
      expect(warnings).toEqual([]);
      expect(items[0]).toMatchObject({ type: 'multiple', stem: '下列属于马克思主义基本立场的是（　）。', answer: ['0', '2'] });
      expect(items[1]).toMatchObject({ type: 'judge', stem: '实践是检验真理的唯一标准。（　）', answer: ['true'] });
      expect(items[2]).toMatchObject({ type: 'single', stem: '如图(A)所示，该电路中电流方向为（ ）', answer: ['1'] });
    });

    it('支持小写(b)、方括号[B]、空括号外（）B、多样题号与无标点选项', () => {
      const { items, warnings } = parseQuestionText(
        `第1题 题干说明（b）A. 甲
B. 乙
C. 丙
【2】 题干说明[AC]
A 选项一
B 选项二
C 选项三
3：题干说明（）B。
A. 甲
B. 乙
4. 题干说明（ ） 答案：A
A. 甲
B. 乙`,
      );
      expect(warnings).toEqual([]);
      expect(items).toHaveLength(4);
      expect(items[0]).toMatchObject({ num: 1, type: 'single', stem: '题干说明（　）', options: ['甲', '乙', '丙'], answer: ['1'] });
      expect(items[1]).toMatchObject({ num: 2, type: 'multiple', stem: '题干说明（　）', options: ['选项一', '选项二', '选项三'], answer: ['0', '2'] });
      expect(items[2]).toMatchObject({ num: 3, type: 'single', stem: '题干说明（　）。', answer: ['1'] });
      expect(items[3]).toMatchObject({ num: 4, type: 'single', stem: '题干说明（ ）', answer: ['0'] });
    });

    it('Excel 导入自动去掉选项单元格内多余的 A. / B、 前缀', () => {
      const [p] = rowsToParsed([
        { 题型: '单选', 题干: '测试（B）', 选项A: 'A. 第一项', 选项B: 'B、第二项', 选项C: '(C) 第三项', 答案: 'B' },
      ]);
      expect(p.stem).toBe('测试（　）');
      expect(p.options).toEqual(['第一项', '第二项', '第三项']);
      expect(p.answer).toEqual(['1']);
    });

    it('答案行含英文词或解释文字时不串扰选项字母（AlphaFold2 / DNA / GDP / 选B，不是C）', () => {
      const { items, warnings } = parseQuestionText(
        `1. 题干一
A. 甲
B. 乙
C. 丙
D. 丁
答案：B（因为AlphaFold2的DNA）

2. 题干二
A. 甲
B. 乙
C. 丙
D. 丁
答案：选B，不是C

3. 题干三
A. 甲
B. 乙
C. 丙
D. 丁
答案：A，GDP增长

4. 题干四
A. 甲
B. 乙
C. 丙
D. 丁
答案：本题考察AlphaFold2，选AC`,
      );
      expect(warnings).toEqual([]);
      expect(items[0]).toMatchObject({ type: 'single', answer: ['1'] });
      expect(items[1]).toMatchObject({ type: 'single', answer: ['1'] });
      expect(items[2]).toMatchObject({ type: 'single', answer: ['0'] });
      expect(items[3]).toMatchObject({ type: 'multiple', answer: ['0', '2'] });
    });

    it('支持句首括号答案（（√）… / (×)… / （B）…）并剥离防泄题', () => {
      const { items, warnings } = parseQuestionText(
        `1. （√）实践是检验真理的唯一标准。
2. (×) 剩余价值在流通中产生。
3. （B）利用人工智能预测蛋白质三维结构说明（ ）
A. 甲
B. 乙
C. 丙`,
      );
      expect(warnings).toEqual([]);
      expect(items[0]).toMatchObject({ type: 'judge', stem: '实践是检验真理的唯一标准。', answer: ['true'] });
      expect(items[1]).toMatchObject({ type: 'judge', stem: '剩余价值在流通中产生。', answer: ['false'] });
      expect(items[2]).toMatchObject({ type: 'single', stem: '利用人工智能预测蛋白质三维结构说明（ ）', answer: ['1'] });
    });

    it('支持小写选项 a./b./c. 与全角题号，且不误切选项中的 e.g. / USB.', () => {
      const { items, warnings } = parseQuestionText(
        `１．下列哪项正确？
a. 第一项
b. 第二项
c. 第三项
答案：b

２．英文缩写测试
A. 例如 e.g. 蛋白质折叠
B. 详见 USB. 接口说明
答案：A`,
      );
      expect(warnings).toEqual([]);
      expect(items).toHaveLength(2);
      expect(items[0]).toMatchObject({ num: 1, options: ['第一项', '第二项', '第三项'], answer: ['1'] });
      expect(items[1]).toMatchObject({
        num: 2,
        options: ['例如 e.g. 蛋白质折叠', '详见 USB. 接口说明'],
        answer: ['0'],
      });
    });

    it('支持填空题括号空位校验、多行题干末行内联答案与小写/多样题号分离答案区', () => {
      const fillRes = parseQuestionText(
        `三、填空题
1. 马克思主义最鲜明的品格是（ ）和（ ）。
答案：实践性`,
      );
      expect(fillRes.items[0].type).toBe('fill');
      expect(fillRes.items[0].warnings).toEqual(['题干有 2 个空，但答案有 1 项']);

      const multiStem = parseQuestionText(
        `1. 第一行题干
第二行题干（ ） 答案：B
A. 甲
B. 乙`,
      );
      expect(multiStem.warnings).toEqual([]);
      expect(multiStem.items[0]).toMatchObject({ stem: '第一行题干\n第二行题干（ ）', answer: ['1'] });

      const detached = parseDetachedAnswers('1-3 abc\n第4题 d\n【5】对');
      expect(detached.get(1)?.answer).toBe('A');
      expect(detached.get(3)?.answer).toBe('C');
      expect(detached.get(4)?.answer).toBe('d');
      expect(detached.get(5)?.answer).toBe('对');
    });

    it('支持空括号外小写字母答案（）b、分离答案区全角题号与带空格的 Excel 选项列头', () => {
      const lowerAfterEmpty = parseQuestionText('1. 题干说明（）b。\nA. 甲\nB. 乙');
      expect(lowerAfterEmpty.warnings).toEqual([]);
      expect(lowerAfterEmpty.items[0]).toMatchObject({ stem: '题干说明（　）。', answer: ['1'] });

      const fwDetached = parseDetachedAnswers('１－２ AB\n第３题 错');
      expect(fwDetached.get(1)?.answer).toBe('A');
      expect(fwDetached.get(2)?.answer).toBe('B');
      expect(fwDetached.get(3)?.answer).toBe('错');

      const [excelRow] = rowsToParsed([
        { 题型: '单选', 题干: '表头带空格测试', '选项 A': '甲', 'Option B': '乙', 答案: 'B' },
      ]);
      expect(excelRow.options).toEqual(['甲', '乙']);
      expect(excelRow.answer).toEqual(['1']);
    });

    it('不把“3. 判断对错题（每题1分，共10题10分）”等大题标题误切为简答题', () => {
      const { items } = parseQuestionText(
        `3. 判断对错题（每题1分，共10题10分）
1. 实践是检验真理的唯一标准。
答案：对`,
      );
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ type: 'judge', stem: '实践是检验真理的唯一标准。', answer: ['true'] });
    });

    it('分离式答案回填保留不定项多选题型且支持小写 (t)/(f) 判断括号', () => {
      const { items } = parseQuestionText(
        `二、不定项选择题
1. 下列关于实践的说法正确的是（ ）
A. 实践是认识的基础
B. 认识决定实践
C. 实践与认识无关

参考答案
1. A`,
      );
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ type: 'multiple', answer: ['0'] });

      const judgeLower = parseQuestionText('1. 地球围绕太阳公转。（t）\n2. 月球是恒星。（f）');
      expect(judgeLower.items[0]).toMatchObject({ type: 'judge', stem: '地球围绕太阳公转。（　）', answer: ['true'] });
      expect(judgeLower.items[1]).toMatchObject({ type: 'judge', stem: '月球是恒星。（　）', answer: ['false'] });
    });
  });
});


