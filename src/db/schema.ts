import Dexie, { type EntityTable } from 'dexie';
import type { Attempt, Bank, Chapter, MediaItem, Paper, Question, QuestionStat, Session, SourceFile, Tombstone } from './types';

/**
 * 本地数据库（浏览器 IndexedDB）。
 * 所有读写都经由 repo.ts 的仓储函数，后续切换 Tauri + 原生 SQLite 时只需替换该层。
 */
export class QuizDB extends Dexie {
  banks!: EntityTable<Bank, 'id'>;
  chapters!: EntityTable<Chapter, 'id'>;
  questions!: EntityTable<Question, 'id'>;
  papers!: EntityTable<Paper, 'id'>;
  attempts!: EntityTable<Attempt, 'id'>;
  stats!: EntityTable<QuestionStat, 'questionId'>;
  sessions!: EntityTable<Session, 'id'>;
  media!: EntityTable<MediaItem, 'hash'>;
  sourceFiles!: EntityTable<SourceFile, 'id'>;
  tombstones!: EntityTable<Tombstone, 'id'>;

  constructor() {
    super('quiz-studio');
    this.version(1).stores({
      banks: 'id, updatedAt',
      chapters: 'id, bankId, parentId',
      questions: 'id, bankId, chapterId, parentId, type, *tags, updatedAt',
      papers: 'id, bankId',
      attempts: 'id, questionId, bankId, sessionId, createdAt',
      stats: 'questionId, bankId, inWrongBook, starred',
      sessions: 'id, bankId, status, paperId, updatedAt',
      media: 'hash',
    });
    this.version(2).stores({
      banks: 'id, updatedAt',
      chapters: 'id, bankId, parentId',
      questions: 'id, bankId, chapterId, parentId, sourceFileId, type, *tags, updatedAt',
      papers: 'id, bankId',
      attempts: 'id, questionId, bankId, sessionId, createdAt',
      stats: 'questionId, bankId, inWrongBook, starred',
      sessions: 'id, bankId, status, paperId, updatedAt',
      media: 'hash',
      sourceFiles: 'id, bankId, importedAt',
    });
    this.version(3).stores({
      banks: 'id, updatedAt',
      chapters: 'id, bankId, parentId',
      questions: 'id, bankId, chapterId, parentId, sourceFileId, type, *tags, updatedAt',
      papers: 'id, bankId',
      attempts: 'id, questionId, bankId, sessionId, createdAt',
      stats: 'questionId, bankId, inWrongBook, starred',
      sessions: 'id, bankId, status, paperId, updatedAt',
      media: 'hash',
      sourceFiles: 'id, bankId, importedAt',
      tombstones: 'id, entity, deletedAt',
    });
  }
}

export const db = new QuizDB();
