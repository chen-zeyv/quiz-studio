/**
 * 统一数据模型。所有实体使用全局 UUID 主键 + updatedAt 时间戳，
 * 以支持跨设备 .qbank.zip 增量合并（设计方案 §9-1）。
 */

export type QuestionType = 'single' | 'multiple' | 'judge' | 'fill' | 'subjective' | 'material';

export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
  single: '单选题',
  multiple: '多选题',
  judge: '判断题',
  fill: '填空题',
  subjective: '简答题',
  material: '材料',
};

/** 多选题少选判分策略（设计方案 §9-2） */
export type MultipleRule = 'strict' | 'proportional' | 'fixed';

export interface GradingRules {
  multiple: MultipleRule;
  /** multiple = 'fixed' 时少选得分比例（0~1） */
  partialRatio: number;
  fillIgnoreCase: boolean;
  /** 忽略空白与常见标点 */
  fillIgnorePunct: boolean;
  /** 多空答案可互换顺序 */
  fillOrderless: boolean;
  /** 错题连续答对 N 次后移出错题本 */
  wrongRemoveStreak: number;
}

export const DEFAULT_GRADING: GradingRules = {
  multiple: 'strict',
  partialRatio: 0.5,
  fillIgnoreCase: true,
  fillIgnorePunct: true,
  fillOrderless: false,
  wrongRemoveStreak: 3,
};

export interface Bank {
  id: string;
  name: string;
  description: string;
  grading: GradingRules;
  createdAt: number;
  updatedAt: number;
}

export interface Chapter {
  id: string;
  bankId: string;
  parentId: string | null;
  name: string;
  order: number;
  updatedAt: number;
}

export interface Option {
  /** 选项稳定 id，答案引用 id 而非字母，乱序安全 */
  id: string;
  text: string;
}

export interface Question {
  id: string;
  bankId: string;
  chapterId: string | null;
  /** 材料组合题：子题指向父级 material 题 */
  parentId: string | null;
  /** 来源文件 id（多文件导入到同一题库时追踪归属） */
  sourceFileId?: string | null;
  type: QuestionType;
  /** Markdown，支持 KaTeX 公式、代码块、media: 图片 */
  stem: string;
  options: Option[];
  /**
   * single/multiple: 正确选项 id 列表
   * judge: ['true'] | ['false']
   * fill: 每空一项，同一空的多个可接受答案用 | 分隔
   * subjective: [参考答案]
   * material: []
   */
  answer: string[];
  analysis: string;
  tags: string[];
  difficulty: number;
  /** 是否允许选项乱序（命中“以上/全对”等关键词时自动为 false，§9-3） */
  allowShuffle: boolean;
  /** 原地改题时递增（§9-4） */
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface PaperItem {
  questionId: string;
  score: number;
}

export interface Paper {
  id: string;
  bankId: string;
  name: string;
  items: PaperItem[];
  durationMin: number;
  /** 套卷级判分规则覆盖，null 时使用题库规则 */
  grading: GradingRules | null;
  createdAt: number;
  updatedAt: number;
}

export type SelfGrade = 'right' | 'partial' | 'wrong';

export interface QuestionSnapshot {
  stem: string;
  options: Option[];
  answer: string[];
  type: QuestionType;
}

export type SessionKind = 'practice' | 'memorize' | 'exam';

export interface Attempt {
  id: string;
  questionId: string;
  bankId: string;
  sessionId: string;
  kind: SessionKind;
  response: string[];
  /** 主观题未自评时为 null */
  correct: boolean | null;
  ratio: number;
  selfGrade: SelfGrade | null;
  /** 猜对/不牢固：不计入连对出队 */
  unsure: boolean;
  durationMs: number;
  questionVersion: number;
  /** 作答当时的题面快照，改题后复盘不失真 */
  snapshot: QuestionSnapshot;
  createdAt: number;
}

/** 由作答记录推导出的统计 + 用户自有字段（星标/笔记） */
export interface QuestionStat {
  questionId: string;
  bankId: string;
  total: number;
  correct: number;
  streak: number;
  inWrongBook: boolean;
  /** 手动移出错题本的时间戳（早于此时间的错题记录不会在重算时重新拉回错题本） */
  wrongDismissedAt?: number;
  lastAttemptAt: number;
  /** 艾宾浩斯 / SM-2 下次建议复习时间戳（0 表示未排期） */
  nextReviewAt?: number;
  /** 当前复习间隔（天） */
  reviewIntervalDays?: number;
  /** 记忆易度系数（SM-2，默认 2.5） */
  easeFactor?: number;
  starred: boolean;
  /** 星标最近一次修改时间（与作答统计解耦，防跨设备覆盖） */
  starredUpdatedAt?: number;
  note: string;
  /** 笔记最近一次修改时间（与作答统计解耦，防跨设备覆盖） */
  noteUpdatedAt?: number;
  updatedAt: number;
}

export interface SessionResult {
  score: number;
  fullScore: number;
  correctCount: number;
  wrongCount: number;
  pendingCount: number;
}

export interface Session {
  id: string;
  bankId: string;
  kind: SessionKind;
  title: string;
  paperId: string | null;
  /** 第几轮（同一套卷多轮重刷，§9-7） */
  round: number;
  questionIds: string[];
  /** 每题的选项显示顺序（option id 列表） */
  optionOrders: Record<string, string[]>;
  answers: Record<string, string[]>;
  /** 练习模式下已提交判分的题 */
  submitted: Record<string, boolean>;
  selfGrades: Record<string, SelfGrade>;
  unsure: Record<string, boolean>;
  timeSpent: Record<string, number>;
  scores: Record<string, number>;
  current: number;
  status: 'active' | 'finished';
  /** 模拟考倒计时（分钟），0 表示不计时 */
  durationMin: number;
  /** 实际已用时（秒），关闭软件期间暂停计时 */
  elapsedSec: number;
  startedAt: number;
  finishedAt: number | null;
  result: SessionResult | null;
  updatedAt: number;
}

export interface MediaItem {
  /** SHA-256 内容哈希，天然去重 */
  hash: string;
  mime: string;
  blob: Blob;
  createdAt: number;
}

/** 题库内的来源文件记录（支持一个题库挂载多个 Word/PDF/Excel/Markdown 文件） */
export interface SourceFile {
  id: string;
  bankId: string;
  name: string;
  format: string;
  size: number;
  questionCount: number;
  chapterId: string | null;
  paperId: string | null;
  importedAt: number;
  updatedAt: number;
}

export type TombstoneEntity = 'bank' | 'chapter' | 'question' | 'paper' | 'sourceFile' | 'session';

/** 软删除墓碑记录：跨设备 .qbank.zip 增量同步时传播删除操作，避免已删条目复活 */
export interface Tombstone {
  id: string;
  entity: TombstoneEntity;
  deletedAt: number;
}
