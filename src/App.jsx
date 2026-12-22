import { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { supabase } from './lib/supabase';

const DEFAULT_AIRCRAFTS = ['1호기', '2호기'];
const STATUS_OPTIONS = [
  '작업착수전',
  '대기',
  '진행중',
  'Hold',
  'Card close 대기',
  'Close',
];
const DEFAULT_ZONES = ['Center Tank', 'Pressure Deck', 'Wheel Well'];

// 초기 기본 담당자 명단 (화면의 [담당자 관리]에서 추가/삭제 가능)
const DEFAULT_ASSIGNEES = ['김철수', '이영희', '박민수', '정지훈', '현장작업자'];

const HOLD_REASON_OPTIONS = [
  '자재/패스너 대기',
  '엔지니어링(NRC/EO)',
  '장비/툴링',
  '인력/작업순서',
  '기타',
];

const DELAY_TAG_OPTIONS = [
  '없음',
  '자재/패스너 대기',
  '엔지니어링(NRC/EO)',
  '장비/툴링',
  '인력/작업순서',
  '기타',
];

const STORAGE_AIRCRAFT_KEY = 'p2f_sec44_aircraft_list_v1';
const STORAGE_BACKUP_KEY = 'p2f_sec44_aircraft_backups_v1';
const STORAGE_DELETED_TRASH_KEY = 'p2f_sec44_deleted_trash_v1';
const STORAGE_ASSIGNEES_KEY = 'p2f_sec44_assignees_v1';
const STORAGE_ZONES_KEY = 'p2f_sec44_zones_v1';
const STORAGE_COMPACT_MODE_KEY = 'p2f_sec44_compact_mode_v1';
const STORAGE_SUBCHECKLIST_PARENTS_KEY = 'p2f_sec44_subchecklist_parents_v1';
const STORAGE_WAIT_DATES_KEY = 'p2f_sec44_wait_dates_map_v1';
const GANTT_CHANNEL_NAME = 'p2f_sec44_gantt_sync_v1';
const MAX_LOCAL_BACKUPS = 5;
const MAX_TRASH_ITEMS = 10;

const EMPTY_NEW_CARD = {
  card_no: '',
  description: '',
  zone: 'Center Tank',
  sta: '',
  bl: '',
  assignee: '',
};

const EMPTY_CHILD = {
  card_no: '',
  description: '',
  zone: 'Center Tank',
  sta: '',
  bl: '',
  assignee: '',
};

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function normalizeYmd(val) {
  if (!val) return '';
  const raw = String(val).trim();
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function isSameCalendarDay(val, targetYmd) {
  if (!val || !targetYmd) return false;
  const raw = String(val).trim();
  if (raw.startsWith(targetYmd)) return true;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return false;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}` === targetYmd;
}

function shortDate(val) {
  if (!val) return '';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val).slice(0, 10);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}.${dd}`;
}

function checkedDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}.${mm}.${dd} ${hh}:${min}`;
}
function toCompletedAtIsoFromYmd(ymd, existingIso = '') {
  const cleanYmd = normalizeYmd(ymd);
  if (!cleanYmd) return null;

  if (existingIso) {
    const prev = new Date(existingIso);
    if (!Number.isNaN(prev.getTime())) {
      const [y, m, d] = cleanYmd.split('-').map(Number);
      const next = new Date(
        y,
        m - 1,
        d,
        prev.getHours(),
        prev.getMinutes(),
        prev.getSeconds()
      );
      return next.toISOString();
    }
  }

  const [y, m, d] = cleanYmd.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0).toISOString();
}

function calcProgressPct(doneCount, totalCount, status) {
  if (totalCount > 0) return Math.round((doneCount / totalCount) * 100);
  if (status === 'Close' || status === 'Card close 대기') return 100;
  if (status === '진행중') return 30;
  return 0;
}

// PT, HFEC, NDT, NDI 키워드 자동 감지
function hasNdtKeyword(text = '') {
  const upper = String(text).toUpperCase();
  return /\b(PT|HFEC|NDT|NDI)\b/.test(upper);
}

function isCdfCard(card) {
  if (!card) return false;
  const wbs = String(card.wbs || '').trim().toUpperCase();
  const no = String(card.card_no || '').trim().toUpperCase();
  return wbs === 'CDF' || wbs.startsWith('CDF:') || no.startsWith('CDF');
}

function getCdfBadgeLabel(card) {
  if (!card) return 'CDF';
  const wbs = String(card.wbs || '').trim();
  if (wbs.toUpperCase().startsWith('CDF:')) {
    return wbs.slice(4).trim() || card.card_no;
  }
  return card.card_no || 'CDF';
}

function parseChecklistTitle(rawTitle = '') {
  const raw = String(rawTitle || '').trim();
  const match = raw.match(/^\[?Opr\.?\s*([0-9A-Za-z-]+)\]?\s*(.*)$/i);
  if (match) {
    return {
      oprNo: match[1],
      body: (match[2] || '').trim() || raw,
    };
  }
  return { oprNo: '', body: raw };
}

function getChecklistHighlightStyle(text = '') {
  const upper = String(text || '').toUpperCase();
  if (/\b(NDT|NDI|PT|HFEC)\b/.test(upper)) {
    return {
      rowClass: 'border-amber-200/90 bg-amber-50/45 hover:bg-amber-50/80',
      badgeText: '검사',
      badgeClass: 'bg-amber-100 text-amber-800 border border-amber-200',
    };
  }
  if (/\b(HI-LOK|RIVET|BOLT|TORQUE)\b/.test(upper)) {
    return {
      rowClass: 'border-sky-200/80 bg-sky-50/35 hover:bg-sky-50/70',
      badgeText: '체결',
      badgeClass: 'bg-sky-100 text-sky-800 border border-sky-200',
    };
  }
  if (/\b(TRIM|TRIMMING|PRIME|SEAL|FAY)\b/.test(upper)) {
    return {
      rowClass: 'border-emerald-200/80 bg-emerald-50/35 hover:bg-emerald-50/70',
      badgeText: '가공/표면',
      badgeClass: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
    };
  }
  return {
    rowClass: 'border-slate-200/90 bg-white hover:bg-slate-50',
    badgeText: '',
    badgeClass: '',
  };
}

function hasCardNdt(card, checklistsMap, childCards = []) {
  if (!card) return false;
  if (hasNdtKeyword(card.description)) return true;
  const ownItems = checklistsMap?.[card.id] || [];
  if (ownItems.some((it) => hasNdtKeyword(it.title) || hasNdtKeyword(it.caution))) {
    return true;
  }
  if (childCards.length > 0) {
    return childCards.some((kid) => hasCardNdt(kid, checklistsMap));
  }
  return false;
}

function getWorkStageLabel(doneCount, totalCount, status) {
  const pct = calcProgressPct(doneCount, totalCount, status);
  if (status === 'Close') {
    return totalCount > 0
      ? `완료(Close · 100% · ${doneCount}/${totalCount})`
      : '완료(Close · 100%)';
  }
  if (status === 'Card close 대기') {
    return totalCount > 0
      ? `작업 완료 · Card close 대기 (${pct}% · ${doneCount}/${totalCount})`
      : '작업 완료 · Card close 대기 (100%)';
  }
  if (status === 'Hold') return `보류(Hold · ${pct}%)`;
  if (status === '대기') {
    return totalCount > 0 ? `대기 (${pct}% · ${doneCount}/${totalCount})` : '대기 (0%)';
  }
  if (status === '작업착수전') {
    return totalCount > 0
      ? `작업착수전 (${pct}% · ${doneCount}/${totalCount})`
      : '작업착수전 (0%)';
  }
  if (totalCount === 0) return `${status} (${pct}%)`;
  if (pct === 0) return `초기 착수 (${pct}% · ${doneCount}/${totalCount})`;
  if (pct < 40) return `초기 분해/점검 (${pct}% · ${doneCount}/${totalCount})`;
  if (pct < 80) return `조립/체결 진행중 (${pct}% · ${doneCount}/${totalCount})`;
  if (pct < 100) return `마무리/검사 직전 (${pct}% · ${doneCount}/${totalCount})`;
  return `작업 완료 · Card close 대기 (100% · ${doneCount}/${totalCount})`;
}

function extractWaitDates(card, localWaitMap = {}) {
  const hasLocalEntry =
    Boolean(card?.id) &&
    Object.prototype.hasOwnProperty.call(localWaitMap || {}, card.id);

  if (hasLocalEntry) {
    return Array.from(
      new Set((localWaitMap[card.id] || []).map(normalizeYmd).filter(Boolean))
    ).sort();
  }

  const set = new Set();
  const addDate = (d) => {
    const ymd = normalizeYmd(d);
    if (ymd) set.add(ymd);
  };

  if (Array.isArray(card?.wait_dates)) {
    card.wait_dates.forEach(addDate);
  }
  if (Array.isArray(card?.status_history)) {
    for (const h of card.status_history) {
      if (h?.status === '대기') {
        addDate(h.date);
        addDate(h.start);
        if (Array.isArray(h.dates)) {
          h.dates.forEach(addDate);
        }
      }
    }
  }

  return Array.from(set).sort();
}


function hasActiveHoldRecord(card) {
  if (!card) return false;
  if (card.status === 'Hold') return true;
  if (card.delay_start || card.hold_start || card.delay_end) return true;
  if (card.delay_tag && card.delay_tag !== '없음') return true;
  return false;
}

function getStatusDateSummary(card, waitDates = []) {
  const parts = [];
  if (card.actual_start) parts.push(`착수 ${shortDate(card.actual_start)}`);
  if (waitDates.length > 0) {
    const shown = waitDates.slice(0, 3).map(shortDate).join(',');
    const extra = waitDates.length > 3 ? ` 외 ${waitDates.length - 3}` : '';
    parts.push(`대기 ${waitDates.length}일(${shown}${extra})`);
  }
  if (card.status === 'Hold' && (card.delay_start || card.hold_start)) {
    parts.push(`Hold ${shortDate(card.delay_start || card.hold_start)}~`);
  } else if (hasActiveHoldRecord(card)) {
    parts.push(
      `지연 ${shortDate(card.delay_start || card.hold_start || card.delay_end)}${
        card.delay_end && card.delay_end !== (card.delay_start || card.hold_start)
          ? `~${shortDate(card.delay_end)}`
          : ''
      }`
    );
  }
  if (card.close_date) parts.push(`종료 ${shortDate(card.close_date)}`);
  return parts.join(' · ');
}

function getDelayPeriodSummary(delayStart, delayEnd, cardStatus) {
  if (!delayStart && !delayEnd) return '미입력 / 초기화됨';
  const s = delayStart || delayEnd;
  const isHoldNow = cardStatus === 'Hold';
  const e = isHoldNow ? todayStr() : delayEnd || todayStr();
  const dayMs = 24 * 60 * 60 * 1000;
  const sTs = new Date(`${s}T00:00:00`).getTime();
  const eTs = new Date(`${e}T00:00:00`).getTime();
  if (Number.isNaN(sTs) || Number.isNaN(eTs)) return '날짜 확인 필요';
  if (eTs < sTs) return '종료일이 시작일보다 빠름';
  const days = Math.round((eTs - sTs) / dayMs) + 1;
  return `${days}일 (${isHoldNow || !delayEnd ? 'Hold 진행중' : '종료'})`;
}

function getStatusBadgeStyle(status) {
  switch (status) {
    case '작업착수전':
      return 'border-slate-200 bg-slate-100 text-slate-600';
    case '대기':
      return 'border-amber-200 bg-amber-50 text-amber-800';
    case '진행중':
      return 'border-blue-200 bg-blue-50 text-blue-800';
    case 'Hold':
      return 'border-rose-300 bg-rose-100 text-rose-900';
    case 'Card close 대기':
      return 'border-violet-300 bg-violet-100 text-violet-900';
    case 'Close':
      return 'border-emerald-200 bg-emerald-100 text-emerald-800';
    default:
      return 'border-slate-300 bg-white text-slate-700';
  }
}

function getCardStart(c) {
  return c.actual_start || c.delay_start || c.hold_start || c.close_date || '';
}

function getCardEnd(c) {
  return c.close_date || c.delay_end || c.delay_start || c.hold_start || c.actual_start || '';
}

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 무시
  }
}

function splitBulkLine(line) {
  if (line.includes('\t')) {
    return line.split('\t').map((v) => v.trim());
  }
  if (line.includes('|')) {
    return line.split('|').map((v) => v.trim());
  }
  const matches = line.match(/(".*?"|[^",\s]+)(?=\s*,|\s*$)/g);
  if (matches && matches.length > 1) {
    return matches.map((v) => v.replace(/^"|"$/g, '').trim());
  }
  return line.split(',').map((v) => v.replace(/^"|"$/g, '').trim());
}

// 작업카드 번호 기준 자연 정렬(숫자 자릿수 반영)
function normalizeCardSortKey(cardNo = '') {
  return String(cardNo || '')
    .trim()
    .replace(/^\d{3}-\d{2}-\d{2}-?/i, '')
    .trim();
}

function sortCardsByOrder(a, b) {
  const keyA = normalizeCardSortKey(a?.card_no);
  const keyB = normalizeCardSortKey(b?.card_no);

  const byKey = keyA.localeCompare(keyB, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  if (byKey !== 0) return byKey;

  return String(a?.card_no || '').localeCompare(String(b?.card_no || ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

function collectCardTree(allCards, rootIds) {
  const byParent = new Map();
  for (const c of allCards) {
    if (!c.parent_id) continue;
    if (!byParent.has(c.parent_id)) byParent.set(c.parent_id, []);
    byParent.get(c.parent_id).push(c);
  }

  const collected = new Map();
  const visit = (card) => {
    if (!card || collected.has(card.id)) return;
    collected.set(card.id, card);
    const kids = byParent.get(card.id) || [];
    for (const kid of kids) {
      visit(kid);
    }
  };

  const idSet = new Set(rootIds);
  for (const c of allCards) {
    if (idSet.has(c.id)) visit(c);
  }

  return Array.from(collected.values());
}

function addStatusHistory(card, nextStatus, info = {}) {
  const date = info.date || todayStr();
  const list = Array.isArray(card.status_history) ? [...card.status_history] : [];

  if (list.length > 0) {
    const lastIdx = list.length - 1;
    const last = list[lastIdx];
    const effectiveEnd = !last.end || last.end < date ? date : last.end;
    list[lastIdx] = { ...last, end: effectiveEnd };
  } else if (card.actual_start && card.actual_start < date) {
    list.push({
      status: '진행중',
      start: card.actual_start,
      end: date,
      tag: '없음',
      reason: '',
    });
  }

  if (nextStatus !== 'Close') {
    list.push({
      status: nextStatus,
      start: date,
      end: date,
      date,
      tag: nextStatus === 'Hold' ? info.tag || '기타' : '없음',
      reason: (info.reason || '').trim(),
    });
  }

  return list;
}

function syncLastHoldInHistory(historyList, nextStart, nextEnd, nextTag, nextReason) {
  const list = Array.isArray(historyList) ? [...historyList] : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.status === 'Hold') {
      list[i] = {
        ...list[i],
        ...(nextStart ? { start: nextStart } : {}),
        ...(nextEnd ? { end: nextEnd } : {}),
        ...(nextTag ? { tag: nextTag } : {}),
        ...(typeof nextReason === 'string' ? { reason: nextReason } : {}),
      };
      break;
    }
  }
  return list;
}

function stripHoldFromHistory(historyList) {
  const list = Array.isArray(historyList) ? historyList : [];
  return list.filter((h) => h?.status !== 'Hold');
}

function appendUniqueNoteLine(existingNote, line) {
  if (!line) return existingNote || '';
  const current = String(existingNote || '');
  const lines = current.split('\n').map((l) => l.trim());
  if (lines.includes(line.trim())) return current;
  return current ? `${current}\n${line}` : line;
}

function getClosedBarSegments(card, startRaw, endRaw) {
  const dayMs = 24 * 60 * 60 * 1000;
  const sTs = new Date(`${startRaw}T00:00:00`).getTime();
  const eTs = new Date(`${endRaw}T00:00:00`).getTime();
  if (Number.isNaN(sTs) || Number.isNaN(eTs)) {
    return [{ status: '진행중', widthPct: 100, label: '완료', reason: '' }];
  }

  const safeStart = Math.min(sTs, eTs);
  const safeEnd = Math.max(sTs, eTs);
  const span = Math.max(dayMs, safeEnd - safeStart + dayMs);

  const history = Array.isArray(card.status_history) ? card.status_history : [];
  const delays = history.filter((h) => h.status === 'Hold');

  if (delays.length === 0) {
    return [{ status: '진행중', widthPct: 100, label: '지연 없음', reason: '' }];
  }

  const issueParts = delays.map((d) => {
    const dStart = new Date(`${d.start || startRaw}T00:00:00`).getTime();
    const dEnd = new Date(`${d.end || d.start || endRaw}T00:00:00`).getTime();
    const cStart = Math.max(safeStart, Number.isNaN(dStart) ? safeStart : dStart);
    const cEnd = Math.min(safeEnd, Number.isNaN(dEnd) ? cStart : Math.max(cStart, dEnd));
    const widthPct = Math.max(10, Math.min(40, ((cEnd - cStart + dayMs) / span) * 100));
    return {
      status: d.status,
      widthPct,
      label: `${d.status} (${shortDate(d.start)}${
        d.end && d.end !== d.start ? `~${shortDate(d.end)}` : ''
      })`,
      tag: d.tag || '',
      reason: d.reason || '',
    };
  });

  const sumIssue = issueParts.reduce((acc, p) => acc + p.widthPct, 0);
  const normalizedIssues =
    sumIssue > 75
      ? issueParts.map((p) => ({ ...p, widthPct: (p.widthPct / sumIssue) * 75 }))
      : issueParts;

  const workTotal = Math.max(25, 100 - normalizedIssues.reduce((acc, p) => acc + p.widthPct, 0));
  const eachWork = workTotal / (normalizedIssues.length + 1);

  const result = [];
  normalizedIssues.forEach((item, idx) => {
    result.push({
      status: '진행중',
      widthPct: eachWork,
      label: idx === 0 ? '착수/진행' : '재개',
      reason: '',
    });
    result.push(item);
  });
  result.push({ status: '진행중', widthPct: eachWork, label: '완료', reason: '' });

  return result;
}

function getDelayReasons(card) {
  if (!hasActiveHoldRecord(card)) return [];

  const history = Array.isArray(card.status_history) ? card.status_history : [];
  const items = history
    .filter((h) => h.status === 'Hold')
    .map((h, i) => ({
      id: `${h.status}-${i}`,
      status: h.status,
      start: h.start || card.delay_start || card.hold_start || '',
      end: h.end || card.delay_end || '',
      tag: h.tag || card.delay_tag || '기타',
      reason:
        h.reason ||
        (card.delay_sub && card.delay_sub !== '해당없음' ? card.delay_sub : '사유 미기재'),
    }));

  if (items.length > 0) return items;

  if (card.delay_tag && card.delay_tag !== '없음') {
    return [
      {
        id: 'legacy',
        status: 'Hold',
        start: card.delay_start || card.hold_start || '',
        end: card.delay_end || card.close_date || '',
        tag: card.delay_tag,
        reason:
          card.delay_sub && card.delay_sub !== '해당없음' ? card.delay_sub : '사유 미기재',
      },
    ];
  }
  return [];
}

function buildGanttModel(mainCards, childrenByParent, checklists, isExpanded) {
  const rows = [];
  for (const main of mainCards) {
    const kids = childrenByParent[main.id] || [];
    const expanded = isExpanded(main.id);
    const groupCards = expanded ? [main] : [main, ...kids];

    const starts = groupCards.map(getCardStart).filter(Boolean).sort();
    const ends = groupCards.map(getCardEnd).filter(Boolean).sort();

    const groupItems = [main, ...kids].flatMap((c) => checklists[c.id] || []);
    const doneCount = groupItems.filter((i) => i.is_done).length;
    const pct = calcProgressPct(doneCount, groupItems.length, main.status);

    rows.push({
      card: main,
      isChild: false,
      childCount: kids.length,
      expanded,
      startRaw: starts[0] || '',
      endRaw: ends[ends.length - 1] || '',
      pct,
      status: main.status,
      delays: getDelayReasons(main),
    });

    if (expanded && kids.length > 0) {
      for (const child of kids) {
        const cItems = checklists[child.id] || [];
        const cDone = cItems.filter((i) => i.is_done).length;
        rows.push({
          card: child,
          isChild: true,
          childCount: 0,
          expanded: false,
          startRaw: getCardStart(child),
          endRaw: getCardEnd(child),
          pct: calcProgressPct(cDone, cItems.length, child.status),
          status: child.status,
          delays: getDelayReasons(child),
        });
      }
    }
  }

  const dayMs = 24 * 60 * 60 * 1000;
  const dated = rows.filter((r) => r.startRaw || r.endRaw);

  if (dated.length === 0) {
    return {
      titleRange: '작업일 기록 시 날짜 막대 표시',
      dayHeaders: [],
      items: rows.slice(0, 30).map((r) => ({
        ...r,
        hasDates: false,
        leftPct: 0,
        widthPct: 0,
        dateText: '날짜 미입력',
        segments: [],
      })),
    };
  }

  const allTs = dated.flatMap((r) =>
    [r.startRaw, r.endRaw]
      .filter(Boolean)
      .map((d) => new Date(`${d}T00:00:00`).getTime())
      .filter((t) => !Number.isNaN(t))
  );

  const minTs = Math.min(...allTs);
  const maxTs = Math.max(...allTs);
  const totalSpan = Math.max(dayMs, maxTs - minTs + dayMs);

  const dayCount = Math.min(62, Math.max(7, Math.round((maxTs - minTs) / dayMs) + 1));
  const dayHeaders = Array.from({ length: dayCount }, (_, idx) => {
    const d = new Date(minTs + idx * dayMs);
    return {
      key: `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`,
      dayNum: d.getDate(),
      md: shortDate(d),
    };
  });

  const items = rows.map((r) => {
    if (!r.startRaw && !r.endRaw) {
      return {
        ...r,
        hasDates: false,
        leftPct: 0,
        widthPct: 0,
        dateText: '날짜 미입력',
        segments: [],
      };
    }

    const s = r.startRaw || r.endRaw;
    const e = r.endRaw || r.startRaw;
    const sTs = new Date(`${s}T00:00:00`).getTime();
    const eTs = new Date(`${e}T00:00:00`).getTime();
    const safeStart = Math.min(sTs, eTs);
    const safeEnd = Math.max(sTs, eTs);

    const leftPct = Math.max(0, Math.min(94, ((safeStart - minTs) / totalSpan) * 100));
    const widthPct = Math.max(
      10,
      Math.min(100 - leftPct, ((safeEnd - safeStart + dayMs) / totalSpan) * 100)
    );
    const dateText = s !== e ? `${shortDate(s)} ~ ${shortDate(e)}` : `${shortDate(s)}`;
    const segments = r.status === 'Close' ? getClosedBarSegments(r.card, s, e) : [];

    return {
      ...r,
      hasDates: true,
      leftPct,
      widthPct,
      dateText,
      segments,
    };
  });

  const baseDate = new Date(minTs);
  return {
    titleRange: `${baseDate.getFullYear()}년 ${baseDate.getMonth() + 1}월 (${shortDate(
      new Date(minTs)
    )} ~ ${shortDate(new Date(maxTs))})`,
    dayHeaders,
    items,
  };
}

function AssigneeSelect({ value, onChange, options, className = '', resetKey = '' }) {
  const [isCustom, setIsCustom] = useState(false);
  const hasLegacyOrCustomValue = Boolean(value && !options.includes(value));

  useEffect(() => {
    setIsCustom(false);
  }, [resetKey]);

  if (isCustom) {
    return (
      <div className="flex items-center gap-1">
        <input
          type="text"
          autoFocus
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="임시/예외 담당자 직접 입력"
          className={`min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1 ${className}`}
        />
        <button
          type="button"
          onClick={() => setIsCustom(false)}
          className="shrink-0 rounded border border-slate-300 bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-200"
        >
          목록
        </button>
      </div>
    );
  }

  return (
    <select
      value={value || ''}
      onChange={(e) => {
        const nextVal = e.target.value;
        if (nextVal === '__CUSTOM__') {
          setIsCustom(true);
          onChange('');
        } else {
          onChange(nextVal);
        }
      }}
      className={`w-full rounded border border-slate-300 bg-white px-2 py-1 ${className}`}
    >
      <option value="">담당자 선택 (미지정)</option>
      {hasLegacyOrCustomValue && <option value={value}>{value} (목록 외/기존)</option>}
      {options.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
      <option value="__CUSTOM__">+ 직접 입력...</option>
    </select>
  );
}

function GanttPopoutWindow({ aircraftNo, cards, checklists, zoneOptions }) {
  const [expandedIds, setExpandedIds] = useState({});
  const [pickedId, setPickedId] = useState(null);
  const [cardFilter, setCardFilter] = useState('전체');
  const [statusFilter, setStatusFilter] = useState('전체');
  const [zoneFilter, setZoneFilter] = useState('전체');

  const toggleRow = useCallback((id) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const isExpanded = useCallback((id) => !!expandedIds[id], [expandedIds]);

  const selectableMainCards = useMemo(
    () => cards.filter((c) => !c.parent_id).sort(sortCardsByOrder),
    [cards]
  );

  const { mainCards, childrenByParent } = useMemo(() => {
    const matchesCard = (c) => {
      const okStatus = statusFilter === '전체' || c.status === statusFilter;
      const okZone = zoneFilter === '전체' || c.zone === zoneFilter;
      return okStatus && okZone;
    };

    const rawMains = selectableMainCards.filter((m) =>
      cardFilter === '전체' ? true : m.id === cardFilter
    );

    const map = {};
    for (const c of cards) {
      if (c.parent_id && matchesCard(c)) {
        if (!map[c.parent_id]) map[c.parent_id] = [];
        map[c.parent_id].push(c);
      }
    }
    for (const pid of Object.keys(map)) {
      map[pid].sort(sortCardsByOrder);
    }

    const mains = rawMains.filter(
      (m) => matchesCard(m) || (map[m.id] && map[m.id].length > 0)
    );

    return { mainCards: mains, childrenByParent: map };
  }, [cards, selectableMainCards, cardFilter, statusFilter, zoneFilter]);

  const gantt = useMemo(
    () => buildGanttModel(mainCards, childrenByParent, checklists, isExpanded),
    [mainCards, childrenByParent, checklists, isExpanded]
  );

  const pickedRow = useMemo(
    () => gantt.items.find((it) => it.card.id === pickedId) || null,
    [gantt.items, pickedId]
  );

  const hasActiveFilter =
    cardFilter !== '전체' || statusFilter !== '전체' || zoneFilter !== '전체';

  return (
    <div className="min-h-screen bg-[#191919] text-[#e6e6e4]">
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-[#2f2f2f] bg-[#202020] px-4 py-3">
        <div>
          <div className="text-[11px] font-bold text-sky-400">
            B777 P2F SEC 44–45 · GANTT WINDOW
          </div>
          <h1 className="text-base font-bold text-white">
            {aircraftNo} 타임라인 간트차트{' '}
            <span className="ml-2 text-xs font-normal text-neutral-400">
              {gantt.titleRange} · 표시 {mainCards.length}건
            </span>
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={cardFilter}
            onChange={(e) => setCardFilter(e.target.value)}
            className="max-w-[260px] rounded-lg border border-sky-500/60 bg-[#2a2a2a] px-2.5 py-1.5 font-semibold text-sky-200"
          >
            <option value="전체">작업카드: 전체 ({selectableMainCards.length}개)</option>
            {selectableMainCards.map((mc) => (
              <option key={mc.id} value={mc.id}>
                {mc.card_no} — {mc.description}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-[#3d3d3d] bg-[#2a2a2a] px-2.5 py-1.5 font-semibold text-white"
          >
            <option value="전체">상태: 전체</option>
            {STATUS_OPTIONS.map((st) => (
              <option key={st} value={st}>
                상태: {st}
              </option>
            ))}
          </select>

          <select
            value={zoneFilter}
            onChange={(e) => setZoneFilter(e.target.value)}
            className="rounded-lg border border-[#3d3d3d] bg-[#2a2a2a] px-2.5 py-1.5 font-semibold text-white"
          >
            {zoneOptions.map((z) => (
              <option key={z} value={z}>
                Zone: {z}
              </option>
            ))}
          </select>

          {hasActiveFilter && (
            <button
              type="button"
              onClick={() => {
                setCardFilter('전체');
                setStatusFilter('전체');
                setZoneFilter('전체');
              }}
              className="rounded-lg border border-[#444] bg-[#333] px-2.5 py-1.5 font-semibold text-neutral-200 hover:bg-[#3f3f3f]"
            >
              필터 초기화
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 p-4">
        <div className="overflow-x-auto rounded-xl border border-[#2f2f2f] bg-[#1e1e1e]">
          <div className="min-w-[820px]">
            <div className="grid grid-cols-12 border-b border-[#2f2f2f] bg-[#252525] px-3 py-2 text-[11px] font-semibold text-neutral-400">
              <div className="col-span-4">작업카드</div>
              <div className="col-span-2">날짜</div>
              <div className="col-span-6 flex justify-between gap-1 overflow-x-auto">
                {gantt.dayHeaders.map((h) => (
                  <span key={h.key} className="w-5 shrink-0 text-center" title={h.md}>
                    {h.dayNum}
                  </span>
                ))}
              </div>
            </div>

            <div className="divide-y divide-[#292929]">
              {gantt.items.length === 0 ? (
                <div className="p-8 text-center text-xs text-neutral-400">
                  선택한 조건에 맞는 작업카드가 없습니다.
                </div>
              ) : (
                gantt.items.map((row) => {
                  const {
                    card,
                    isChild,
                    childCount,
                    expanded,
                    hasDates,
                    leftPct,
                    widthPct,
                    dateText,
                    pct,
                    status,
                    segments,
                  } = row;
                  const showSegmented = status === 'Close' && segments.length > 0;

                  return (
                    <div
                      key={card.id}
                      onClick={() => setPickedId(card.id)}
                      className={`grid cursor-pointer grid-cols-12 items-center gap-2 px-3 py-2 text-xs ${
                        pickedId === card.id ? 'bg-[#2a3342]' : 'hover:bg-[#262626]'
                      }`}
                    >
                      <div className={`col-span-4 min-w-0 ${isChild ? 'pl-5' : ''}`}>
                        <div className="flex items-center gap-1.5">
                          {!isChild && childCount > 0 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleRow(card.id);
                              }}
                              className="rounded border border-[#3d3d3d] bg-[#2c2c2c] px-1.5 py-0.5 text-[10px] font-bold text-neutral-200"
                            >
                              {expanded ? '▼' : '▶'} {childCount}
                            </button>
                          )}
                          {isChild && <span className="text-sky-400">└</span>}
                          <span className="truncate font-bold text-white">{card.card_no}</span>
                          {isCdfCard(card) && (
                            <span className="rounded bg-rose-900/80 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                              CDF
                            </span>
                          )}
                          <span className="rounded bg-[#2f2f2f] px-1.5 py-0.5 text-[10px] font-bold text-sky-300">
                            {pct}%
                          </span>
                        </div>
                        <div className="truncate text-[11px] text-neutral-400">
                          {card.description}
                        </div>
                      </div>

                      <div className="col-span-2 text-[11px]">
                        <div className="font-bold text-sky-200">{dateText}</div>
                        <div className="text-[10px] text-neutral-400">
                          {status} · {card.zone || '-'}
                        </div>
                      </div>

                      <div className="col-span-6">
                        <div className="relative h-6 w-full overflow-hidden rounded-md bg-[#2b2b2b]">
                          {hasDates ? (
                            <div
                              style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                              className="absolute top-0.5 flex h-5 overflow-hidden rounded"
                            >
                              {showSegmented ? (
                                segments.map((seg, idx) => {
                                  const bg =
                                    seg.status === 'Hold'
                                      ? 'bg-amber-500 text-neutral-950'
                                      : 'bg-emerald-600 text-white';
                                  return (
                                    <div
                                      key={`${card.id}-seg-${idx}`}
                                      style={{ width: `${seg.widthPct}%` }}
                                      title={`${seg.label}${seg.reason ? ` · ${seg.reason}` : ''}`}
                                      className={`flex h-full items-center justify-center truncate px-1 text-[10px] font-bold ${bg}`}
                                    >
                                      {idx === 0 ? `${dateText} · ${pct}%` : seg.status}
                                    </div>
                                  );
                                })
                              ) : (
                                <div
                                  className={`flex h-full w-full items-center justify-between px-2 text-[10px] font-bold text-white ${
                                    status === 'Card close 대기' ? 'bg-violet-600' : 'bg-sky-600'
                                  }`}
                                >
                                  <span className="truncate">{dateText}</span>
                                  <span className="ml-1 shrink-0">{pct}%</span>
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="flex h-full items-center px-2 text-[10px] text-neutral-500">
                              날짜 미입력
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {pickedRow && (
          <section className="rounded-xl border border-[#2f2f2f] bg-[#202020] p-4 text-xs">
            <div className="font-bold text-white">
              [{pickedRow.card.card_no}] {pickedRow.card.description} ({pickedRow.dateText})
            </div>
            {pickedRow.status === 'Close' ? (
              <div className="mt-2 space-y-1.5">
                <div className="font-bold text-amber-300">완료 후 지연 원인 요약</div>
                {pickedRow.delays.length === 0 ? (
                  <p className="text-neutral-400">지연/보류 사유 기록이 없습니다.</p>
                ) : (
                  pickedRow.delays.map((d) => (
                    <div
                      key={d.id}
                      className="rounded-lg border border-[#333] bg-[#181818] px-3 py-2 text-neutral-200"
                    >
                      <span className="font-bold text-amber-400">
                        [{d.status} · {d.tag}]
                      </span>{' '}
                      {d.reason}
                    </div>
                  ))
                )}
              </div>
            ) : (
              <p className="mt-1.5 text-neutral-400">
                Close 완료 후 Hold 구간 색 분절 및 지연 원인이 표시됩니다.
              </p>
            )}
          </section>
        )}
      </main>
    </div>
  );
}

export default function App() {
  const params = useMemo(
    () => new URLSearchParams(typeof window !== 'undefined' ? window.location.search : ''),
    []
  );
  const isGanttWindow = params.get('view') === 'gantt';
  const paramAircraft = params.get('aircraft');

  const [aircraftList, setAircraftList] = useState(() => {
    const list = loadJson(STORAGE_AIRCRAFT_KEY, DEFAULT_AIRCRAFTS);
    return Array.isArray(list) && list.length > 0 ? list : DEFAULT_AIRCRAFTS;
  });

  const [savedZones, setSavedZones] = useState(() => {
    const list = loadJson(STORAGE_ZONES_KEY, null);
    return Array.isArray(list) && list.length > 0 ? list : DEFAULT_ZONES;
  });
  const [showZoneModal, setShowZoneModal] = useState(false);
  const [newZoneInput, setNewZoneInput] = useState('');

  const [savedAssignees, setSavedAssignees] = useState(() => {
    const list = loadJson(STORAGE_ASSIGNEES_KEY, null);
    return Array.isArray(list) ? list : DEFAULT_ASSIGNEES;
  });
  const [showAssigneeModal, setShowAssigneeModal] = useState(false);
  const [newAssigneeInput, setNewAssigneeInput] = useState('');

  const [backups, setBackups] = useState(() => {
    const list = loadJson(STORAGE_BACKUP_KEY, []);
    return Array.isArray(list) ? list : [];
  });

  const [deletedTrash, setDeletedTrash] = useState(() => {
    const list = loadJson(STORAGE_DELETED_TRASH_KEY, []);
    return Array.isArray(list) ? list : [];
  });
  const [showTrashModal, setShowTrashModal] = useState(false);
  const [restoringId, setRestoringId] = useState(null);

  const [activeAircraft, setActiveAircraft] = useState(() => {
    if (paramAircraft) return paramAircraft;
    const list = loadJson(STORAGE_AIRCRAFT_KEY, DEFAULT_AIRCRAFTS);
    return Array.isArray(list) && list.length > 0 ? list[0] : '1호기';
  });
  const [newAircraftName, setNewAircraftName] = useState('');

  const [showAircraftMenu, setShowAircraftMenu] = useState(false);
  const [showRenameAircraftBox, setShowRenameAircraftBox] = useState(false);
  const [renameAircraftInput, setRenameAircraftInput] = useState('');
  const [renamingAircraft, setRenamingAircraft] = useState(false);

  const [cards, setCards] = useState([]);
  const [checklists, setChecklists] = useState({});
  const [localWaitDatesMap, setLocalWaitDatesMap] = useState(() =>
    loadJson(STORAGE_WAIT_DATES_KEY, {})
  );
  const [subChecklistParentMap, setSubChecklistParentMap] = useState(() =>
    loadJson(STORAGE_SUBCHECKLIST_PARENTS_KEY, {})
  );
  const [expandedChecklistParentIds, setExpandedChecklistParentIds] = useState({});
  const [addingSubItemParentId, setAddingSubItemParentId] = useState(null);
  const [subItemTitleInput, setSubItemTitleInput] = useState('');
  const [subItemCautionInput, setSubItemCautionInput] = useState('');

  const [mobileChecklistOpenMap, setMobileChecklistOpenMap] = useState({});

  const [inlineConfirmState, setInlineConfirmState] = useState({
    itemId: null,
    mode: 'complete',
    card: null,
    item: null,
  });
  const [togglingChecklist, setTogglingChecklist] = useState(false);

  const [selectedCardIds, setSelectedCardIds] = useState([]);

  const [isCompactView, setIsCompactView] = useState(() =>
    loadJson(STORAGE_COMPACT_MODE_KEY, true)
  );
  const [onlyNdtFilter, setOnlyNdtFilter] = useState(false);

  const [showCopyAircraftModal, setShowCopyAircraftModal] = useState(false);
  const [targetCopyAircraft, setTargetCopyAircraft] = useState('');
  const [copyingToAircraft, setCopyingToAircraft] = useState(false);

  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [openMainMenuCardId, setOpenMainMenuCardId] = useState(null);
  const [openSubMenuCardId, setOpenSubMenuCardId] = useState(null);

  const [showNewCardForm, setShowNewCardForm] = useState(false);
  const [newCardForm, setNewCardForm] = useState(EMPTY_NEW_CARD);
  const [creatingCard, setCreatingCard] = useState(false);

  const [showCdfModal, setShowCdfModal] = useState(false);
  const [cdfParentId, setCdfParentId] = useState('');
  const [cdfNoInput, setCdfNoInput] = useState('');
  const [cdfDescInput, setCdfDescInput] = useState('');
  const [cdfAssigneeInput, setCdfAssigneeInput] = useState('');
  const [creatingCdf, setCreatingCdf] = useState(false);

  const [expandedParentIds, setExpandedParentIds] = useState({});
  const [expandedChildIds, setExpandedChildIds] = useState({});

  const [openDetailCardId, setOpenDetailCardId] = useState(null);
  const [mobileSheetCardId, setMobileSheetCardId] = useState(null);

  const [addingChildParentId, setAddingChildParentId] = useState(null);
  const [inlineChildForm, setInlineChildForm] = useState(EMPTY_CHILD);

  const [addingItemCardId, setAddingItemCardId] = useState(null);
  const [inlineItemTitle, setInlineItemTitle] = useState('');
  const [inlineItemCaution, setInlineItemCaution] = useState('');

  const [zoneFilter, setZoneFilter] = useState('전체');
  const [statusFilter, setStatusFilter] = useState('전체');
  const [searchQuery, setSearchQuery] = useState('');

  const [showQuickBulkModal, setShowQuickBulkModal] = useState(false);
  const [quickBulkText, setQuickBulkText] = useState('');
  const [quickBulkSubmitting, setQuickBulkSubmitting] = useState(false);

  const [statusConfirmModal, setStatusConfirmModal] = useState({
    open: false,
    card: null,
    nextStatus: '',
    date: todayStr(),
    waitDates: [],
    newWaitDateInput: todayStr(),
    tag: HOLD_REASON_OPTIONS[0],
    reason: '',
    unclosedItems: [],
    uncheckedChecklistItems: [],
    cdfNumbers: [],
  });

  const [deleteModal, setDeleteModal] = useState({
    open: false,
    kind: 'multi_card',
    card: null,
    item: null,
    selectedCards: [],
    childCount: 0,
    checklistCount: 0,
    secondStepConfirmed: false,
  });
  const [deletingTarget, setDeletingTarget] = useState(false);

  const [editForm, setEditForm] = useState({
    card_no: '',
    description: '',
    assignee: '',
    zone: 'Center Tank',
    sta: '',
    bl: '',
    actual_start: '',
    close_date: '',
    wait_dates: [],
    new_wait_date: todayStr(),
    delay_tag: '없음',
    delay_sub: '해당없음',
    delay_start: '',
    delay_end: '',
    next_ac_improve: false,
    note: '',
  });

  const [loading, setLoading] = useState(true);
  const [deletingAircraft, setDeletingAircraft] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  const getCardWaitDates = useCallback(
    (card) => extractWaitDates(card, localWaitDatesMap),
    [localWaitDatesMap]
  );

  const persistLocalWaitDates = useCallback((cardId, dates) => {
    const cleanSorted = Array.from(
      new Set((dates || []).map(normalizeYmd).filter(Boolean))
    ).sort();
    setLocalWaitDatesMap((prev) => {
      const next = { ...prev };
      if (cleanSorted.length > 0) {
        next[cardId] = cleanSorted;
      } else {
        delete next[cardId];
      }
      saveJson(STORAGE_WAIT_DATES_KEY, next);
      return next;
    });
    return cleanSorted;
  }, []);

  const resolveItemParentId = useCallback(
    (item) => item?.parent_item_id || subChecklistParentMap[item?.id] || null,
    [subChecklistParentMap]
  );

  const getCardEffectiveItems = useCallback(
    (cardId) => {
      const raw = checklists[cardId] || [];
      return raw.map((it) => ({
        ...it,
        parent_item_id: it.parent_item_id || subChecklistParentMap[it.id] || null,
      }));
    },
    [checklists, subChecklistParentMap]
  );

  const isMobileChecklistOpen = useCallback(
    (cardId) => mobileChecklistOpenMap[cardId] !== false,
    [mobileChecklistOpenMap]
  );

  const toggleMobileChecklistOpen = useCallback((cardId) => {
    setMobileChecklistOpenMap((prev) => ({
      ...prev,
      [cardId]: prev[cardId] === false ? true : false,
    }));
  }, []);

  const toggleCompactView = () => {
    setIsCompactView((prev) => {
      const next = !prev;
      saveJson(STORAGE_COMPACT_MODE_KEY, next);
      return next;
    });
  };

  const handleCollapseAll = () => {
    setExpandedParentIds({});
    setExpandedChildIds({});
    setExpandedChecklistParentIds({});
    setInlineConfirmState({ itemId: null, mode: 'complete', card: null, item: null });
    setOpenDetailCardId(null);
    setMobileSheetCardId(null);
    setAddingChildParentId(null);
    setAddingItemCardId(null);
    setAddingSubItemParentId(null);
  };

  useEffect(() => {
    const hasOpenMenu =
      showAircraftMenu ||
      showToolsMenu ||
      openMainMenuCardId !== null ||
      openSubMenuCardId !== null;
    if (!hasOpenMenu) return undefined;

    const handleDocClick = (e) => {
      if (e.target.closest('[data-dropdown-root="true"]')) return;
      setShowAircraftMenu(false);
      setShowRenameAircraftBox(false);
      setShowToolsMenu(false);
      setOpenMainMenuCardId(null);
      setOpenSubMenuCardId(null);
    };

    document.addEventListener('mousedown', handleDocClick);
    return () => document.removeEventListener('mousedown', handleDocClick);
  }, [showAircraftMenu, showToolsMenu, openMainMenuCardId, openSubMenuCardId]);

  const cardZoneOptions = useMemo(() => {
    const fromCards = cards.map((c) => c.zone).filter(Boolean);
    return Array.from(new Set([...savedZones, ...fromCards]));
  }, [savedZones, cards]);

  const filterZoneOptions = useMemo(
    () => ['전체', ...cardZoneOptions],
    [cardZoneOptions]
  );

  const handleAddZone = (e) => {
    e.preventDefault();
    const zoneName = newZoneInput.trim();
    if (!zoneName) return;
    if (cardZoneOptions.includes(zoneName)) {
      setErrorMsg(`'${zoneName}' 구역은 이미 목록에 있습니다.`);
      return;
    }
    const next = [...savedZones, zoneName];
    setSavedZones(next);
    saveJson(STORAGE_ZONES_KEY, next);
    setNewCardForm((prev) => ({ ...prev, zone: zoneName }));
    setInlineChildForm((prev) => ({ ...prev, zone: zoneName }));
    setEditForm((prev) => ({ ...prev, zone: zoneName }));
    setNewZoneInput('');
    setErrorMsg('');
    setNoticeMsg(`구역 '${zoneName}'이(가) 추가되었습니다.`);
  };

  const assigneeOptions = useMemo(
    () => [...savedAssignees].sort((a, b) => a.localeCompare(b, 'ko')),
    [savedAssignees]
  );

  const handleAddAssignee = (e) => {
    e.preventDefault();
    const name = newAssigneeInput.trim();
    if (!name) return;
    if (savedAssignees.includes(name)) {
      setErrorMsg(`'${name}' 담당자는 이미 목록에 있습니다.`);
      return;
    }
    const next = [...savedAssignees, name];
    setSavedAssignees(next);
    saveJson(STORAGE_ASSIGNEES_KEY, next);
    setNewAssigneeInput('');
    setErrorMsg('');
    setNoticeMsg(`담당자 '${name}'이(가) 목록에 추가되었습니다.`);
  };

  const handleDeleteAssignee = (targetName) => {
    const next = savedAssignees.filter((name) => name !== targetName);
    setSavedAssignees(next);
    saveJson(STORAGE_ASSIGNEES_KEY, next);
    setNoticeMsg(
      `'${targetName}' 담당자가 목록에서 삭제되었습니다. (기존 카드의 담당자 이력은 그대로 유지됩니다)`
    );
  };

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return undefined;
    const channel = new BroadcastChannel(GANTT_CHANNEL_NAME);

    if (isGanttWindow) {
      channel.onmessage = (e) => {
        const msg = e.data;
        if (!msg || msg.aircraftNo !== activeAircraft) return;
        if (Array.isArray(msg.cards)) setCards(msg.cards);
        if (msg.checklists) setChecklists(msg.checklists);
      };
      channel.postMessage({ type: 'REQUEST_SYNC', aircraftNo: activeAircraft });
    } else {
      channel.onmessage = (e) => {
        const msg = e.data;
        if (msg?.type === 'REQUEST_SYNC' && msg.aircraftNo === activeAircraft) {
          channel.postMessage({
            type: 'SYNC_DATA',
            aircraftNo: activeAircraft,
            cards,
            checklists,
          });
        }
      };
      channel.postMessage({
        type: 'SYNC_DATA',
        aircraftNo: activeAircraft,
        cards,
        checklists,
      });
    }

    return () => channel.close();
  }, [isGanttWindow, activeAircraft, cards, checklists]);

  const openGanttPopup = () => {
    const url = `${window.location.pathname}?view=gantt&aircraft=${encodeURIComponent(
      activeAircraft
    )}`;
    const win = window.open(
      url,
      `gantt_${activeAircraft}`,
      'width=1280,height=800,menubar=no,toolbar=no,location=no,status=no'
    );
    if (!win) {
      setErrorMsg('브라우저에서 팝업 차단이 되어 있을 수 있습니다. 팝업 허용 후 다시 눌러주세요.');
    }
  };

  const handleExportDailyReportExcel = () => {
    const datePrefix = todayStr();
    const fileName = `${datePrefix}_${activeAircraft}_일일업무보고서.xlsx`;

    const cardById = new Map(cards.map((c) => [c.id, c]));
    const todayActivityRows = [];
    const holdCdfRows = [];

    let todayDoneCheckCount = 0;
    let todayStartedCardCount = 0;
    let todayClosedCardCount = 0;
    let todayCloseWaitCardCount = 0;

    for (const c of cards) {
      const items = getCardEffectiveItems(c.id);
      const doneCount = items.filter((it) => it.is_done).length;
      const pct = calcProgressPct(doneCount, items.length, c.status);
      const parentCard = c.parent_id ? cardById.get(c.parent_id) : null;
      const cardTypeLabel = isCdfCard(c)
        ? 'CDF'
        : parentCard && isCdfCard(parentCard)
        ? 'R카드'
        : c.parent_id
        ? '하위'
        : '마스터';

      const todayCheckedItems = items.filter(
        (it) => it.is_done && isSameCalendarDay(it.completed_at, datePrefix)
      );
      todayDoneCheckCount += todayCheckedItems.length;

      const isStartedToday = isSameCalendarDay(c.actual_start, datePrefix);
      const isClosedToday = isSameCalendarDay(c.close_date, datePrefix);
      const isHoldToday =
        c.status === 'Hold' && isSameCalendarDay(c.delay_start || c.hold_start, datePrefix);
      const isUpdatedToday = isSameCalendarDay(c.updated_at, datePrefix);

      if (isStartedToday) todayStartedCardCount += 1;
      if (isClosedToday) todayClosedCardCount += 1;
      if (c.status === 'Card close 대기' && isUpdatedToday) todayCloseWaitCardCount += 1;

      if (todayCheckedItems.length > 0) {
        for (const it of todayCheckedItems) {
          const { oprNo, body } = parseChecklistTitle(it.title);
          const worker = it.completed_by || c.assignee || '';
          const isNdt = hasNdtKeyword(`${it.title} ${it.caution || ''} ${c.description}`);
          const noteParts = [`완료일: ${shortDate(it.completed_at)}`];
          if (it.parent_item_id) noteParts.push('하위 체크리스트');
          if (isNdt) noteParts.push('⚠️ NDT 대상');
          if (it.caution) noteParts.push(`주의: ${it.caution}`);
          if (c.note) noteParts.push(c.note.replace(/\n+/g, ' / '));

          todayActivityRows.push({
            보고일: datePrefix,
            호기: activeAircraft,
            구분: cardTypeLabel,
            카드번호: c.card_no,
            상위카드: parentCard ? parentCard.card_no : '-',
            Zone: c.zone || '',
            'STA / BL': [c.sta, c.bl].filter(Boolean).join(' / '),
            공정: oprNo ? `Opr ${oprNo} ${body}` : it.title,
            현재상태: c.status,
            '공정률(%)': pct,
            담당자: worker,
            '당일 실적 / 변동 내용': `${it.title} 완료`,
            '익일 계획 / 후속조치':
              c.status === 'Hold'
                ? `Hold 해제 대기 (${c.delay_tag || '기타'})`
                : c.status === 'Card close 대기'
                ? 'Card close 서류 정리 및 종결 확인'
                : '후속 공정 진행',
            비고: noteParts.join(' | '),
          });
        }
      } else if (isStartedToday || isClosedToday || isHoldToday || isUpdatedToday) {
        const isNdt = hasNdtKeyword(c.description);
        const changeSummary = isClosedToday
          ? '작업카드 Close 완료'
          : isHoldToday
          ? `Hold 전환 (${c.delay_tag || '기타'})`
          : c.status === 'Card close 대기'
          ? '작업 완료 · Card close 대기 전환'
          : isStartedToday
          ? `작업 착수 — ${c.description}`
          : `상태/내용 갱신 (${c.status}) — ${c.description}`;

        todayActivityRows.push({
          보고일: datePrefix,
          호기: activeAircraft,
          구분: cardTypeLabel,
          카드번호: c.card_no,
          상위카드: parentCard ? parentCard.card_no : '-',
          Zone: c.zone || '',
          'STA / BL': [c.sta, c.bl].filter(Boolean).join(' / '),
          공정: '-',
          현재상태: c.status,
          '공정률(%)': pct,
          담당자: c.assignee || '',
          '당일 실적 / 변동 내용': changeSummary,
          '익일 계획 / 후속조치':
            c.status === 'Hold'
              ? `Hold 해제 대기 (${c.delay_tag || '기타'})`
              : c.status === 'Card close 대기'
              ? 'Op. 970 및 Card close 서류 마감'
              : '후속 작업 진행',
          비고: [isNdt ? '⚠️ NDT 대상' : '', c.note ? c.note.replace(/\n+/g, ' / ') : '']
            .filter(Boolean)
            .join(' | '),
        });
      }

      const delays = getDelayReasons(c);
      if (isCdfCard(c) || c.status === 'Hold' || delays.length > 0) {
        const startVal = c.delay_start || c.hold_start || c.actual_start || datePrefix;
        const endVal = c.status === 'Hold' ? '' : c.delay_end || c.close_date || '';
        const elapsedDays = (() => {
          const dayMs = 24 * 60 * 60 * 1000;
          const sTs = new Date(`${startVal}T00:00:00`).getTime();
          const eTs = new Date(`${endVal || datePrefix}T00:00:00`).getTime();
          if (Number.isNaN(sTs) || Number.isNaN(eTs) || eTs < sTs) return '';
          return Math.round((eTs - sTs) / dayMs) + 1;
        })();

        holdCdfRows.push({
          구분: isCdfCard(c) ? 'CDF' : 'Hold',
          'CDF / 이슈번호': isCdfCard(c) ? getCdfBadgeLabel(c) : c.card_no,
          호기: activeAircraft,
          '원본 카드번호': parentCard ? parentCard.card_no : c.card_no,
          발생일: startVal,
          '종결/해제일': endVal,
          '경과일(일)': elapsedDays,
          '원인 분류':
            c.delay_tag && c.delay_tag !== '없음'
              ? c.delay_tag
              : isCdfCard(c)
              ? '엔지니어링(NRC/EO)'
              : '기타',
          담당자: c.assignee || '',
          '추적 상태': c.status,
          '조치 내역 / 비고':
            delays.map((d) => `[${d.tag}] ${d.reason}`).join(' / ') ||
            c.description ||
            '',
        });
      }
    }

    const totalCards = cards.length;
    const preStartCount = cards.filter((c) => c.status === '작업착수전').length;
    const waitingCount = cards.filter((c) => c.status === '대기').length;
    const inProgressCount = cards.filter((c) => c.status === '진행중').length;
    const holdCount = cards.filter((c) => c.status === 'Hold').length;
    const closeWaitCount = cards.filter((c) => c.status === 'Card close 대기').length;
    const closedCount = cards.filter((c) => c.status === 'Close').length;

    const summaryRows = [
      { 구분: '기본정보', 항목: '보고일자', 값: datePrefix },
      { 구분: '기본정보', 항목: '대상 호기', 값: activeAircraft },
      { 구분: '전체현황', 항목: '전체 작업카드 (마스터·하위·CDF 포함)', 값: totalCards },
      { 구분: '전체현황', 항목: '작업착수전 카드', 값: preStartCount },
      { 구분: '전체현황', 항목: '대기 카드', 값: waitingCount },
      { 구분: '전체현황', 항목: '진행중 카드', 값: inProgressCount },
      { 구분: '전체현황', 항목: 'Hold (보류) 카드', 값: holdCount },
      { 구분: '전체현황', 항목: 'Card close 대기 카드', 값: closeWaitCount },
      { 구분: '전체현황', 항목: 'Close (종결) 카드', 값: closedCount },
      { 구분: '당일실적', 항목: '당일 체크 완료 공정 수', 값: todayDoneCheckCount },
      { 구분: '당일실적', 항목: '당일 신규 착수 카드 수', 값: todayStartedCardCount },
      { 구분: '당일실적', 항목: '당일 Card close 대기 전환', 값: todayCloseWaitCardCount },
      { 구분: '당일실적', 항목: '당일 Close 종결 카드 수', 값: todayClosedCardCount },
      { 구분: '이슈추적', 항목: 'Hold / CDF 추적 대상 건수', 값: holdCdfRows.length },
    ];

    const wb = XLSX.utils.book_new();

    const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
    wsSummary['!cols'] = [{ wch: 14 }, { wch: 32 }, { wch: 18 }];
    XLSX.utils.book_append_sheet(wb, wsSummary, '일일요약');

    const wsToday = XLSX.utils.json_to_sheet(
      todayActivityRows.length > 0
        ? todayActivityRows
        : [
            {
              보고일: datePrefix,
              호기: activeAircraft,
              구분: '-',
              카드번호: '-',
              상위카드: '-',
              Zone: '',
              'STA / BL': '',
              공정: '-',
              현재상태: '-',
              '공정률(%)': 0,
              담당자: '',
              '당일 실적 / 변동 내용': '당일 기록된 신규 체크/상태 변동 내역 없음',
              '익일 계획 / 후속조치': '',
              비고: '',
            },
          ]
    );
    wsToday['!cols'] = [
      { wch: 12 },
      { wch: 8 },
      { wch: 8 },
      { wch: 22 },
      { wch: 22 },
      { wch: 14 },
      { wch: 14 },
      { wch: 24 },
      { wch: 14 },
      { wch: 10 },
      { wch: 11 },
      { wch: 34 },
      { wch: 28 },
      { wch: 24 },
    ];
    XLSX.utils.book_append_sheet(wb, wsToday, '당일_실적_변동');

    const wsHold = XLSX.utils.json_to_sheet(
      holdCdfRows.length > 0
        ? holdCdfRows
        : [
            {
              구분: '',
              'CDF / 이슈번호': '',
              호기: activeAircraft,
              '원본 카드번호': '',
              발생일: '',
              '종결/해제일': '',
              '경과일(일)': '',
              '원인 분류': '',
              담당자: '',
              '추적 상태': '',
              '조치 내역 / 비고': '미결 Hold / CDF 없음',
            },
          ]
    );
    wsHold['!cols'] = [
      { wch: 8 },
      { wch: 16 },
      { wch: 8 },
      { wch: 24 },
      { wch: 12 },
      { wch: 12 },
      { wch: 10 },
      { wch: 20 },
      { wch: 12 },
      { wch: 14 },
      { wch: 34 },
    ];
    XLSX.utils.book_append_sheet(wb, wsHold, 'Hold_CDF_추적');

    XLSX.writeFile(wb, fileName);
    setNoticeMsg(
      `'${fileName}' 저장 완료 (당일 실적/변동 ${todayActivityRows.length}건 · Hold/CDF ${holdCdfRows.length}건)`
    );
  };

  const toggleExpandParent = useCallback((id) => {
    setExpandedParentIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const isParentExpanded = useCallback(
    (id) => !!expandedParentIds[id],
    [expandedParentIds]
  );

  const toggleExpandChild = useCallback((id) => {
    setExpandedChildIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const isChildExpanded = useCallback(
    (id) => !!expandedChildIds[id],
    [expandedChildIds]
  );

  const handleToggleDetailDrawer = (cardId) => {
    setOpenDetailCardId((prev) => (prev === cardId ? null : cardId));
  };

  const toggleSelectCard = useCallback((cardId) => {
    setSelectedCardIds((prev) =>
      prev.includes(cardId) ? prev.filter((id) => id !== cardId) : [...prev, cardId]
    );
  }, []);

  const openCopyToAircraftModal = () => {
    if (selectedCardIds.length === 0) return;
    const otherAircrafts = aircraftList.filter((ac) => ac !== activeAircraft);
    if (otherAircrafts.length === 0) {
      setErrorMsg('넘길 대상 호기가 없습니다. 상단 호기 관리에서 먼저 호기를 추가해 주세요.');
      return;
    }
    setTargetCopyAircraft(otherAircrafts[0]);
    setErrorMsg('');
    setShowCopyAircraftModal(true);
  };

  const writeLog = useCallback(
    async ({ cardId = null, cardNo, actionType, detail, actor = '현장작업자' }) => {
      const { error } = await supabase.from('activity_logs').insert([
        {
          aircraft_no: activeAircraft,
          card_id: cardId,
          card_no: cardNo,
          action_type: actionType,
          detail,
          actor,
        },
      ]);
      if (error) {
        console.warn('activity_logs 기록 실패:', error.message);
      }
    },
    [activeAircraft]
  );

  const syncParentMainCardAutoStatus = async (
    parentId,
    nextChecklistsMap,
    nextCardsList,
    nowIso
  ) => {
    const parentCard = nextCardsList.find((c) => c.id === parentId);
    if (!parentCard) return '';

    const kids = nextCardsList.filter((c) => c.parent_id === parentId);
    const groupCards = [parentCard, ...kids];
    const allGroupItems = groupCards.flatMap((c) => nextChecklistsMap[c.id] || []);
    const allItemsDone =
      allGroupItems.length > 0 && allGroupItems.every((it) => Boolean(it.is_done));
    const allKidsFinished =
      kids.length === 0 ||
      kids.every((k) => k.status === 'Card close 대기' || k.status === 'Close');

    const isGroupWorkCompleted =
      allGroupItems.length > 0 ? allItemsDone : kids.length > 0 && allKidsFinished;

    const today = todayStr();

    if (
      isGroupWorkCompleted &&
      (parentCard.status === '작업착수전' ||
        parentCard.status === '대기' ||
        parentCard.status === '진행중')
    ) {
      const nextHistory = addStatusHistory(parentCard, 'Card close 대기', {
        date: today,
        reason: '하위 포함 전체 작업 완료 → Card close 대기 자동 전환',
      });
      const payload = {
        status: 'Card close 대기',
        actual_start: parentCard.actual_start || today,
        status_history: nextHistory,
        updated_at: nowIso,
      };
      const { error } = await supabase
        .from('job_cards')
        .update(payload)
        .eq('id', parentCard.id);

      if (!error) {
        setCards((prev) =>
          prev.map((c) => (c.id === parentCard.id ? { ...c, ...payload } : c))
        );
        await writeLog({
          cardId: parentCard.id,
          cardNo: parentCard.card_no,
          actionType: 'STATUS',
          detail: `전체 공정 100% 완료 → 메인 카드 'Card close 대기' 자동 전환`,
          actor: parentCard.assignee || '현장작업자',
        });
        return ` · 상위 메인 카드 [${parentCard.card_no}]도 'Card close 대기'로 자동 전환되었습니다!`;
      }
    } else if (!isGroupWorkCompleted && parentCard.status === 'Card close 대기') {
      const nextHistory = addStatusHistory(parentCard, '진행중', {
        date: today,
        reason: '하위 또는 세부 체크리스트 미완료 발생',
      });
      const payload = {
        status: '진행중',
        status_history: nextHistory,
        updated_at: nowIso,
      };
      const { error } = await supabase
        .from('job_cards')
        .update(payload)
        .eq('id', parentCard.id);

      if (!error) {
        setCards((prev) =>
          prev.map((c) => (c.id === parentCard.id ? { ...c, ...payload } : c))
        );
        return ` · 상위 메인 카드 [${parentCard.card_no}]가 '진행중'으로 되돌아갔습니다.`;
      }
    }

    return '';
  };

  const handleCopySelectedCardsToAircraft = async (e) => {
    e.preventDefault();
    if (copyingToAircraft || selectedCardIds.length === 0 || !targetCopyAircraft) return;

    setCopyingToAircraft(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const cardsToCopy = collectCardTree(cards, selectedCardIds);
      const targetIdSet = new Set(cardsToCopy.map((c) => c.id));

      const { data: destExisting, error: destErr } = await supabase
        .from('job_cards')
        .select('id, card_no, parent_id, sort_order')
        .eq('aircraft_no', targetCopyAircraft);

      if (destErr) throw destErr;

      let nextMainOrder = Math.max(
        0,
        ...(destExisting || [])
          .filter((c) => !c.parent_id)
          .map((c) => Number(c.sort_order) || 0)
      );

      const oldToNewId = new Map();
      const orderedToCopy = [...cardsToCopy].sort(sortCardsByOrder);
      const pendingChildren = [];

      for (const c of orderedToCopy) {
        const isRootInSelection = !c.parent_id || !targetIdSet.has(c.parent_id);
        if (isRootInSelection && !c.parent_id) {
          nextMainOrder += 1;
          const { data: insertedP, error: pErr } = await supabase
            .from('job_cards')
            .insert([
              {
                aircraft_no: targetCopyAircraft,
                parent_id: null,
                wbs: String(nextMainOrder),
                zone: c.zone || 'Center Tank',
                sta: c.sta || '',
                bl: c.bl || '',
                assignee: '',
                card_no: c.card_no,
                description: c.description,
                status: '작업착수전',
                delay_tag: '없음',
                delay_sub: '해당없음',
                delay_start: null,
                delay_end: null,
                hold_start: null,
                next_ac_improve: !!c.next_ac_improve,
                actual_start: null,
                close_date: null,
                note: `[${activeAircraft}에서 복사됨]`,
                status_history: [],
                sort_order: nextMainOrder,
              },
            ])
            .select()
            .single();

          if (pErr) throw pErr;
          oldToNewId.set(c.id, insertedP.id);
        } else {
          pendingChildren.push(c);
        }
      }

      let remaining = [...pendingChildren];
      let guard = 0;
      while (remaining.length > 0 && guard < 10) {
        guard += 1;
        const nextRemaining = [];
        for (const ch of remaining) {
          const parentInBatch = ch.parent_id && targetIdSet.has(ch.parent_id);
          const mappedParentId = parentInBatch ? oldToNewId.get(ch.parent_id) : null;

          if (parentInBatch && !mappedParentId) {
            nextRemaining.push(ch);
            continue;
          }

          let nextOrder = Number(ch.sort_order) || 1;
          if (!parentInBatch) {
            nextMainOrder += 1;
            nextOrder = nextMainOrder;
          }

          const { data: insertedC, error: cErr } = await supabase
            .from('job_cards')
            .insert([
              {
                aircraft_no: targetCopyAircraft,
                parent_id: mappedParentId,
                wbs: parentInBatch ? ch.wbs || null : String(nextOrder),
                zone: ch.zone || 'Center Tank',
                sta: ch.sta || '',
                bl: ch.bl || '',
                assignee: '',
                card_no: ch.card_no,
                description: ch.description,
                status: '작업착수전',
                delay_tag: '없음',
                delay_sub: '해당없음',
                delay_start: null,
                delay_end: null,
                hold_start: null,
                next_ac_improve: !!ch.next_ac_improve,
                actual_start: null,
                close_date: null,
                note: `[${activeAircraft}에서 복사됨]`,
                status_history: [],
                sort_order: nextOrder,
              },
            ])
            .select()
            .single();

          if (cErr) throw cErr;
          oldToNewId.set(ch.id, insertedC.id);
        }
        remaining = nextRemaining;
      }

      const itemPayloads = [];
      for (const c of cardsToCopy) {
        const newCardId = oldToNewId.get(c.id);
        if (!newCardId) continue;
        for (const it of checklists[c.id] || []) {
          itemPayloads.push({
            card_id: newCardId,
            title: it.title,
            caution: it.caution || null,
            is_done: false,
            completed_by: '',
            completed_at: null,
            sort_order: it.sort_order || 1,
          });
        }
      }

      if (itemPayloads.length > 0) {
        const { error: itemErr } = await supabase
          .from('card_checklist_items')
          .insert(itemPayloads);
        if (itemErr) throw itemErr;
      }

      await writeLog({
        cardNo: 'COPY-AC',
        actionType: 'STATUS',
        detail: `${activeAircraft} → ${targetCopyAircraft} 카드 ${cardsToCopy.length}건 복사 (상태/일정/체크 초기화)`,
      });

      setShowCopyAircraftModal(false);
      setSelectedCardIds([]);
      setNoticeMsg(
        `${activeAircraft}에서 선택한 카드 ${cardsToCopy.length}건을 '${targetCopyAircraft}'로 넘겼습니다.`
      );
    } catch (err) {
      console.error('타 호기 복사 오류:', err);
      setErrorMsg(err.message || '다른 호기로 카드를 넘기는 중 오류가 발생했습니다.');
    } finally {
      setCopyingToAircraft(false);
    }
  };

  const pushDeletedSnapshot = (entry) => {
    setDeletedTrash((prev) => {
      const next = [entry, ...prev].slice(0, MAX_TRASH_ITEMS);
      saveJson(STORAGE_DELETED_TRASH_KEY, next);
      return next;
    });
  };

  const openSelectedCardsDeleteModal = () => {
    if (selectedCardIds.length === 0) return;
    const selectedSet = new Set(selectedCardIds);
    const chosenCards = cards.filter((c) => selectedSet.has(c.id));
    if (chosenCards.length === 0) return;

    const expandedIdSet = new Set(selectedSet);
    let extraChildCount = 0;
    for (const c of chosenCards) {
      if (!c.parent_id) {
        const kids = cards.filter((k) => k.parent_id === c.id);
        for (const k of kids) {
          if (!expandedIdSet.has(k.id)) {
            expandedIdSet.add(k.id);
            extraChildCount += 1;
          }
        }
      }
    }

    const totalChecklistCount = Array.from(expandedIdSet).reduce(
      (sum, id) => sum + (checklists[id]?.length || 0),
      0
    );

    setErrorMsg('');
    setNoticeMsg('');
    setDeleteModal({
      open: true,
      kind: 'multi_card',
      card: null,
      item: null,
      selectedCards: chosenCards,
      childCount: extraChildCount,
      checklistCount: totalChecklistCount,
      secondStepConfirmed: false,
    });
  };

  const openDeleteChecklistModal = (targetCard, targetItem) => {
    setErrorMsg('');
    setNoticeMsg('');
    setDeleteModal({
      open: true,
      kind: 'checklist',
      card: targetCard,
      item: targetItem,
      selectedCards: [],
      childCount: 0,
      checklistCount: 1,
      secondStepConfirmed: false,
    });
  };

  const closeDeleteModal = () => {
    if (deletingTarget) return;
    setDeleteModal({
      open: false,
      kind: 'multi_card',
      card: null,
      item: null,
      selectedCards: [],
      childCount: 0,
      checklistCount: 0,
      secondStepConfirmed: false,
    });
  };

  const loadAircraftWorkspace = useCallback(async (aircraftNo) => {
    setLoading(true);
    setErrorMsg('');
    setExpandedParentIds({});
    setExpandedChildIds({});
    setExpandedChecklistParentIds({});
    setInlineConfirmState({ itemId: null, mode: 'complete', card: null, item: null });

    try {
      const { data: allAircraftRows } = await supabase.from('job_cards').select('aircraft_no');

      if (allAircraftRows && allAircraftRows.length > 0) {
        const dbAircrafts = allAircraftRows.map((r) => r.aircraft_no);
        setAircraftList((prev) => {
          const base = prev.length > 0 ? prev : DEFAULT_AIRCRAFTS;
          const merged = Array.from(new Set([...base, ...dbAircrafts].filter(Boolean)));
          saveJson(STORAGE_AIRCRAFT_KEY, merged);
          return merged;
        });
      }

      const { data: cardRows, error: cardError } = await supabase
        .from('job_cards')
        .select('*')
        .eq('aircraft_no', aircraftNo)
        .order('sort_order', { ascending: true })
        .order('card_no', { ascending: true });

      if (cardError) throw cardError;

      const currentCards = cardRows || [];
      setCards(currentCards);

      const cardIds = currentCards.map((c) => c.id);
      if (cardIds.length > 0) {
        const { data: itemRows, error: itemError } = await supabase
          .from('card_checklist_items')
          .select('*')
          .in('card_id', cardIds)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true });

        if (itemError) throw itemError;

        const grouped = {};
        const dbParentMap = {};
        for (const item of itemRows || []) {
          if (!grouped[item.card_id]) grouped[item.card_id] = [];
          grouped[item.card_id].push(item);
          if (item.parent_item_id) {
            dbParentMap[item.id] = item.parent_item_id;
          }
        }
        setChecklists(grouped);
        if (Object.keys(dbParentMap).length > 0) {
          setSubChecklistParentMap((prev) => {
            const merged = { ...prev, ...dbParentMap };
            saveJson(STORAGE_SUBCHECKLIST_PARENTS_KEY, merged);
            return merged;
          });
        }
      } else {
        setChecklists({});
      }
    } catch (err) {
      console.error('워크스페이스 로드 오류:', err);
      setErrorMsg(err.message || '데이터를 불러오는 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleConfirmDelete = async (e) => {
    e.preventDefault();
    if (deletingTarget) return;

    if (!deleteModal.secondStepConfirmed) {
      setDeleteModal((prev) => ({ ...prev, secondStepConfirmed: true }));
      return;
    }

    setDeletingTarget(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      if (deleteModal.kind === 'multi_card' && Array.isArray(deleteModal.selectedCards)) {
        const chosenCards = deleteModal.selectedCards;
        if (chosenCards.length === 0) return;

        const allToDelete = collectCardTree(
          cards,
          chosenCards.map((c) => c.id)
        );
        const idsToDelete = allToDelete.map((c) => c.id);
        const childOnlyToDelete = allToDelete.filter((c) => !!c.parent_id);
        const mainOnlyToDelete = allToDelete.filter((c) => !c.parent_id);

        const snapshotItems = [];
        for (const id of idsToDelete) {
          for (const it of checklists[id] || []) {
            snapshotItems.push(it);
          }
        }

        const parentCardNoMap = {};
        for (const c of allToDelete) {
          if (c.parent_id) {
            const pRec = cards.find((p) => p.id === c.parent_id);
            if (pRec?.card_no) {
              parentCardNoMap[c.id] = pRec.card_no;
            }
          }
        }

        const { error: itemDelErr } = await supabase
          .from('card_checklist_items')
          .delete()
          .in('card_id', idsToDelete);
        if (itemDelErr) throw itemDelErr;

        if (childOnlyToDelete.length > 0) {
          const { error: chErr } = await supabase
            .from('job_cards')
            .delete()
            .in(
              'id',
              childOnlyToDelete.map((c) => c.id)
            )
            .eq('aircraft_no', activeAircraft);
          if (chErr) throw chErr;
        }

        if (mainOnlyToDelete.length > 0) {
          const { error: mnErr } = await supabase
            .from('job_cards')
            .delete()
            .in(
              'id',
              mainOnlyToDelete.map((c) => c.id)
            )
            .eq('aircraft_no', activeAircraft);
          if (mnErr) throw mnErr;
        }

        pushDeletedSnapshot({
          id: `trash_multi_${Date.now()}`,
          deleted_at: new Date().toISOString(),
          aircraft_no: activeAircraft,
          kind: 'multi_cards',
          label: `선택 카드 ${chosenCards.length}개 삭제 (총 ${allToDelete.length}개 카드 · 세부항목 ${snapshotItems.length}건)`,
          cards: allToDelete,
          parent_card_no_map: parentCardNoMap,
          checklist_items: snapshotItems,
        });

        const removedSet = new Set(idsToDelete);
        setCards((prev) => prev.filter((c) => !removedSet.has(c.id)));
        setSelectedCardIds((prev) => prev.filter((id) => !removedSet.has(id)));
        setChecklists((prev) => {
          const next = { ...prev };
          for (const id of idsToDelete) {
            delete next[id];
          }
          return next;
        });

        if (removedSet.has(openDetailCardId)) {
          setOpenDetailCardId(null);
        }
        if (removedSet.has(mobileSheetCardId)) {
          setMobileSheetCardId(null);
        }

        await writeLog({
          cardNo: chosenCards[0]?.card_no || 'MULTI-DEL',
          actionType: 'STATUS',
          detail: `${activeAircraft} 선택 카드 ${chosenCards.length}개 삭제 (총 ${allToDelete.length}건)`,
        });

        setNoticeMsg(
          `선택한 카드 ${chosenCards.length}개가 삭제되었습니다. (보기/도구 > 삭제 복구에서 되돌릴 수 있습니다)`
        );
        closeDeleteModal();
        return;
      }

      if (deleteModal.kind === 'checklist' && deleteModal.card && deleteModal.item) {
        const targetCard = deleteModal.card;
        const targetItem = deleteModal.item;

        const { error: itemErr } = await supabase
          .from('card_checklist_items')
          .delete()
          .eq('id', targetItem.id);
        if (itemErr) throw itemErr;

        pushDeletedSnapshot({
          id: `trash_${Date.now()}`,
          deleted_at: new Date().toISOString(),
          aircraft_no: activeAircraft,
          kind: 'checklist',
          label: `[${targetCard.card_no}] 세부항목: ${targetItem.title}`,
          card_no: targetCard.card_no,
          card_id: targetCard.id,
          item: targetItem,
        });

        setChecklists((prev) => ({
          ...prev,
          [targetCard.id]: (prev[targetCard.id] || []).filter((i) => i.id !== targetItem.id),
        }));

        await writeLog({
          cardId: targetCard.id,
          cardNo: targetCard.card_no,
          actionType: 'CHECKLIST',
          detail: `세부항목 삭제: ${targetItem.title}`,
          actor: targetCard.assignee || '현장작업자',
        });

        setNoticeMsg(
          `[${targetCard.card_no}] 세부항목 '${targetItem.title}'이 삭제되었습니다. (보기/도구 > 삭제 복구에서 되돌릴 수 있습니다)`
        );
        closeDeleteModal();
      }
    } catch (err) {
      console.error('삭제 처리 오류:', err);
      setErrorMsg(err.message || '삭제 중 오류가 발생했습니다.');
    } finally {
      setDeletingTarget(false);
    }
  };

  const handleRestoreTrashEntry = async (entry) => {
    if (!entry || restoringId) return;
    setRestoringId(entry.id);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const targetAc = entry.aircraft_no || activeAircraft;
      const { data: latestAcCards } = await supabase
        .from('job_cards')
        .select('id, card_no, parent_id')
        .eq('aircraft_no', targetAc);
      const currentAcCards = latestAcCards || cards;

      if (entry.kind === 'multi_cards') {
        const oldCards = Array.isArray(entry.cards) ? entry.cards : [];
        const oldItems = Array.isArray(entry.checklist_items) ? entry.checklist_items : [];
        const parentNoMap = entry.parent_card_no_map || {};

        const oldToNewCardId = new Map();
        const oldParents = oldCards.filter((c) => !c.parent_id);
        const oldChildren = oldCards.filter((c) => !!c.parent_id);

        for (const p of oldParents) {
          const { id: oldId, created_at: _c, updated_at: _u, ...payload } = p;
          const { data: insertedP, error: pErr } = await supabase
            .from('job_cards')
            .insert([{ ...payload, aircraft_no: targetAc, parent_id: null }])
            .select()
            .single();
          if (pErr) throw pErr;
          oldToNewCardId.set(oldId, insertedP.id);
        }

        for (const ch of oldChildren) {
          const {
            id: oldId,
            created_at: _c,
            updated_at: _u,
            parent_id: oldParentId,
            ...payload
          } = ch;

          const savedParentNo = parentNoMap[oldId] || '';
          const existingParentInAc =
            currentAcCards.find((c) => c.id === oldParentId) ||
            (savedParentNo
              ? currentAcCards.find(
                  (c) =>
                    !c.parent_id &&
                    String(c.card_no || '').trim().toUpperCase() ===
                      String(savedParentNo).trim().toUpperCase()
                )
              : null);

          const resolvedParentId =
            oldToNewCardId.get(oldParentId) || existingParentInAc?.id || null;

          const { data: insertedC, error: cErr } = await supabase
            .from('job_cards')
            .insert([{ ...payload, aircraft_no: targetAc, parent_id: resolvedParentId }])
            .select()
            .single();
          if (cErr) throw cErr;
          oldToNewCardId.set(oldId, insertedC.id);
        }

        const itemPayloads = [];
        for (const it of oldItems) {
          const newCardId = oldToNewCardId.get(it.card_id);
          if (!newCardId) continue;
          const { id: _itId, created_at: _itCreated, ...restItem } = it;
          itemPayloads.push({
            ...restItem,
            card_id: newCardId,
          });
        }

        if (itemPayloads.length > 0) {
          const { error: itErr } = await supabase
            .from('card_checklist_items')
            .insert(itemPayloads);
          if (itErr) throw itErr;
        }

        await writeLog({
          cardNo: 'RESTORE-MULTI',
          actionType: 'STATUS',
          detail: `${targetAc} 선택 삭제 카드 복구 (${oldCards.length}건)`,
        });
      } else if (entry.kind === 'checklist') {
        const targetCard =
          currentAcCards.find((c) => c.id === entry.card_id) ||
          currentAcCards.find(
            (c) =>
              String(c.card_no || '').trim().toUpperCase() ===
              String(entry.card_no || '').trim().toUpperCase()
          );

        if (!targetCard) {
          throw new Error(
            `대상 카드 [${entry.card_no}]가 현재 존재하지 않습니다. 상위/하위 카드를 먼저 복구해 주세요.`
          );
        }

        const { id: _oldId, created_at: _oldCreated, ...itemPayload } = entry.item;
        const { error: insErr } = await supabase.from('card_checklist_items').insert([
          {
            ...itemPayload,
            card_id: targetCard.id,
          },
        ]);
        if (insErr) throw insErr;

        await writeLog({
          cardId: targetCard.id,
          cardNo: targetCard.card_no,
          actionType: 'CHECKLIST',
          detail: `세부항목 복구: ${entry.item.title}`,
        });
      }

      setDeletedTrash((prev) => {
        const next = prev.filter((t) => t.id !== entry.id);
        saveJson(STORAGE_DELETED_TRASH_KEY, next);
        return next;
      });

      await loadAircraftWorkspace(activeAircraft);
      setNoticeMsg(`복구 완료: ${entry.label}`);
    } catch (err) {
      console.error('복구 오류:', err);
      setErrorMsg(err.message || '삭제 항목 복구 중 오류가 발생했습니다.');
    } finally {
      setRestoringId(null);
    }
  };

  const handleAddAircraft = (e) => {
    e.preventDefault();
    const name = newAircraftName.trim();
    if (!name) return;
    const next = Array.from(new Set([...aircraftList, name]));
    setAircraftList(next);
    saveJson(STORAGE_AIRCRAFT_KEY, next);
    setActiveAircraft(name);
    setNewAircraftName('');
    setShowAircraftMenu(false);
    setNoticeMsg(`'${name}' 작업창이 추가되었습니다.`);
  };

  const handleRenameAircraft = async (e) => {
    e.preventDefault();
    if (renamingAircraft) return;

    const nextName = renameAircraftInput.trim();
    if (!nextName) {
      setErrorMsg('변경할 호기 이름을 입력해 주세요.');
      return;
    }
    if (nextName === activeAircraft) {
      setShowRenameAircraftBox(false);
      return;
    }
    if (aircraftList.includes(nextName)) {
      setErrorMsg(`'${nextName}' 호기창이 이미 존재합니다.`);
      return;
    }

    setRenamingAircraft(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const prevName = activeAircraft;

      const { error: cardRenameErr } = await supabase
        .from('job_cards')
        .update({ aircraft_no: nextName, updated_at: new Date().toISOString() })
        .eq('aircraft_no', prevName);
      if (cardRenameErr) throw cardRenameErr;

      try {
        await supabase
          .from('activity_logs')
          .update({ aircraft_no: nextName })
          .eq('aircraft_no', prevName);
      } catch {
        // 무시
      }

      const updatedList = aircraftList.map((ac) => (ac === prevName ? nextName : ac));
      setAircraftList(updatedList);
      saveJson(STORAGE_AIRCRAFT_KEY, updatedList);

      setBackups((prev) => {
        const nextBackups = prev.map((b) =>
          b.aircraft_no === prevName ? { ...b, aircraft_no: nextName } : b
        );
        saveJson(STORAGE_BACKUP_KEY, nextBackups);
        return nextBackups;
      });

      setDeletedTrash((prev) => {
        const nextTrash = prev.map((t) =>
          t.aircraft_no === prevName ? { ...t, aircraft_no: nextName } : t
        );
        saveJson(STORAGE_DELETED_TRASH_KEY, nextTrash);
        return nextTrash;
      });

      setActiveAircraft(nextName);
      setRenameAircraftInput('');
      setShowRenameAircraftBox(false);
      setShowAircraftMenu(false);
      setNoticeMsg(`'${prevName}' 호기창 이름이 '${nextName}'(으)로 변경되었습니다.`);
    } catch (err) {
      console.error('호기 이름 변경 오류:', err);
      setErrorMsg(err.message || '호기 이름 변경 중 오류가 발생했습니다.');
    } finally {
      setRenamingAircraft(false);
    }
  };

  const handleDeleteAircraft = async (target) => {
    if (aircraftList.length <= 1) return;
    if (!window.confirm(`'${target}' 작업창을 삭제하시겠습니까? 삭제 직전 백업이 자동 저장됩니다.`))
      return;

    setDeletingAircraft(true);
    setErrorMsg('');
    try {
      const { data: targetCards, error: cardErr } = await supabase
        .from('job_cards')
        .select('*')
        .eq('aircraft_no', target);
      if (cardErr) throw cardErr;

      const cardIds = (targetCards || []).map((c) => c.id);
      let targetItems = [];
      if (cardIds.length > 0) {
        const { data: itemRows } = await supabase
          .from('card_checklist_items')
          .select('*')
          .in('card_id', cardIds);
        targetItems = itemRows || [];
      }

      const snapshot = {
        id: `${Date.now()}`,
        aircraft_no: target,
        saved_at: new Date().toISOString(),
        card_count: (targetCards || []).length,
        data: { cards: targetCards || [], checklist_items: targetItems },
      };
      const nextBackups = [snapshot, ...backups].slice(0, MAX_LOCAL_BACKUPS);
      setBackups(nextBackups);
      saveJson(STORAGE_BACKUP_KEY, nextBackups);

      await supabase.from('job_cards').delete().eq('aircraft_no', target);

      try {
        await supabase.from('activity_logs').delete().eq('aircraft_no', target);
      } catch {
        // 무시
      }

      const remaining = aircraftList.filter((ac) => ac !== target);
      const finalList = remaining.length > 0 ? remaining : [target];
      setAircraftList(finalList);
      saveJson(STORAGE_AIRCRAFT_KEY, finalList);

      if (activeAircraft === target) {
        setActiveAircraft(finalList[0]);
      }
      setShowAircraftMenu(false);
      setShowRenameAircraftBox(false);
      setNoticeMsg(`'${target}' 작업창이 삭제되었습니다.`);
    } catch (err) {
      console.error('작업창 삭제 오류:', err);
      setErrorMsg(err.message || '삭제 중 오류가 발생했습니다.');
    } finally {
      setDeletingAircraft(false);
    }
  };

  useEffect(() => {
    setZoneFilter('전체');
    setStatusFilter('전체');
    setOnlyNdtFilter(false);
    setSearchQuery('');
    setSelectedCardIds([]);
    setShowCopyAircraftModal(false);
    setShowAircraftMenu(false);
    setShowRenameAircraftBox(false);
    setOpenDetailCardId(null);
    setMobileSheetCardId(null);
    setShowNewCardForm(false);
    setShowCdfModal(false);
    setShowToolsMenu(false);
    setOpenMainMenuCardId(null);
    setOpenSubMenuCardId(null);
    setAddingChildParentId(null);
    setAddingItemCardId(null);
    setAddingSubItemParentId(null);
    loadAircraftWorkspace(activeAircraft);
  }, [activeAircraft, loadAircraftWorkspace]);

  const activeDetailCard = useMemo(
    () => cards.find((c) => c.id === (openDetailCardId || mobileSheetCardId)) || null,
    [cards, openDetailCardId, mobileSheetCardId]
  );

  useEffect(() => {
    if (!activeDetailCard) return;
    setEditForm({
      card_no: activeDetailCard.card_no || '',
      description: activeDetailCard.description || '',
      assignee: activeDetailCard.assignee || '',
      zone: activeDetailCard.zone || savedZones[0] || 'Center Tank',
      sta: activeDetailCard.sta || '',
      bl: activeDetailCard.bl || '',
      actual_start: activeDetailCard.actual_start || '',
      close_date: activeDetailCard.close_date || '',
      wait_dates: extractWaitDates(activeDetailCard, localWaitDatesMap),
      new_wait_date: todayStr(),
      delay_tag: activeDetailCard.delay_tag || '없음',
      delay_sub: activeDetailCard.delay_sub || '해당없음',
      delay_start: activeDetailCard.delay_start || activeDetailCard.hold_start || '',
      delay_end: activeDetailCard.delay_end || '',
      next_ac_improve: !!activeDetailCard.next_ac_improve,
      note: activeDetailCard.note || '',
    });
  }, [
    activeDetailCard,
    localWaitDatesMap,
    savedZones,
  ]);

  const { mainCards, childrenByParent } = useMemo(() => {
    const mains = cards.filter((c) => !c.parent_id).sort(sortCardsByOrder);
    const byParent = {};
    for (const c of cards) {
      if (c.parent_id) {
        if (!byParent[c.parent_id]) byParent[c.parent_id] = [];
        byParent[c.parent_id].push(c);
      }
    }
    for (const pid of Object.keys(byParent)) {
      byParent[pid].sort(sortCardsByOrder);
    }
    return { mainCards: mains, childrenByParent: byParent };
  }, [cards]);

  const summaryStats = useMemo(() => {
    let preStart = 0;
    let waiting = 0;
    let inProgress = 0;
    let hold = 0;
    let closeWait = 0;
    let closed = 0;
    let ndtCount = 0;

    for (const main of mainCards) {
      const kids = childrenByParent[main.id] || [];
      const group = [main, ...kids];
      if (main.status === '작업착수전') preStart += 1;
      if (main.status === '대기') waiting += 1;
      if (main.status === '진행중') inProgress += 1;
      if (main.status === 'Hold' || kids.some((k) => k.status === 'Hold')) hold += 1;
      if (
        main.status === 'Card close 대기' ||
        kids.some((k) => k.status === 'Card close 대기')
      ) {
        closeWait += 1;
      }
      if (main.status === 'Close') closed += 1;
      if (group.some((c) => hasCardNdt(c, checklists))) ndtCount += 1;
    }

    return {
      totalMain: mainCards.length,
      preStart,
      waiting,
      inProgress,
      hold,
      closeWait,
      closed,
      ndtCount,
    };
  }, [mainCards, childrenByParent, checklists]);

  const getLinkedCdfCards = useCallback(
    (card) => {
      if (!card) return [];
      const kids = childrenByParent[card.id] || [];
      return kids.filter((k) => isCdfCard(k));
    },
    [childrenByParent]
  );

  const getUnclosedDescendants = useCallback(
    (card) => {
      if (!card) return [];
      const directKids = childrenByParent[card.id] || [];
      const result = [];
      for (const kid of directKids) {
        if (kid.status !== 'Close') {
          result.push(kid);
        }
        const grandKids = childrenByParent[kid.id] || [];
        for (const gk of grandKids) {
          if (gk.status !== 'Close') {
            result.push(gk);
          }
        }
      }
      return result;
    },
    [childrenByParent]
  );

  const openCdfCreationModal = (preselectedParentId = '') => {
    const fallbackParent = preselectedParentId || mainCards[0]?.id || '';
    setCdfParentId(fallbackParent);
    setCdfNoInput('');
    setCdfDescInput('');
    setCdfAssigneeInput('');
    setErrorMsg('');
    setShowCdfModal(true);
  };

  const handleCreateCdfCard = async (e) => {
    e.preventDefault();
    if (creatingCdf) return;
    if (!cdfParentId) {
      setErrorMsg('연계할 원본 카드를 선택해 주세요.');
      return;
    }
    const cleanCdfNo = cdfNoInput.trim();
    const cleanDesc = cdfDescInput.trim();
    if (!cleanCdfNo || !cleanDesc) {
      setErrorMsg('CDF 번호와 작업/이슈 내용을 입력해 주세요.');
      return;
    }

    const parentCard = cards.find((c) => c.id === cdfParentId);
    if (!parentCard) {
      setErrorMsg('선택한 원본 카드를 찾을 수 없습니다.');
      return;
    }

    setCreatingCdf(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const siblings = cards.filter((c) => c.parent_id === parentCard.id);
      const nextOrder = Math.max(0, ...siblings.map((c) => Number(c.sort_order) || 0)) + 1;
      const cleanAssignee = cdfAssigneeInput.trim();

      const { data: inserted, error } = await supabase
        .from('job_cards')
        .insert([
          {
            aircraft_no: activeAircraft,
            parent_id: parentCard.id,
            wbs: `CDF:${cleanCdfNo}`,
            zone: parentCard.zone || cardZoneOptions[0] || 'Center Tank',
            sta: parentCard.sta || '',
            bl: parentCard.bl || '',
            assignee: cleanAssignee,
            card_no: cleanCdfNo,
            description: cleanDesc,
            status: '진행중',
            delay_tag: '없음',
            delay_sub: '해당없음',
            next_ac_improve: false,
            actual_start: todayStr(),
            status_history: [
              {
                status: '진행중',
                start: todayStr(),
                end: todayStr(),
                tag: '없음',
                reason: `${cleanCdfNo} 발행 (진행 가능)`,
              },
            ],
            sort_order: nextOrder,
          },
        ])
        .select()
        .single();

      if (error) throw error;

      setCards((prev) => [...prev, inserted]);
      setExpandedParentIds((prev) => ({ ...prev, [parentCard.id]: true }));
      setShowCdfModal(false);

      await writeLog({
        cardId: inserted.id,
        cardNo: inserted.card_no,
        actionType: 'STATUS',
        detail: `CDF 생성 (${cleanCdfNo}) — 연계 원본: ${parentCard.card_no}`,
        actor: cleanAssignee || '현장작업자',
      });

      setNoticeMsg(
        `[${parentCard.card_no}] 카드에 CDF '${cleanCdfNo}'가 표기되고 하위 CDF 카드가 생성되었습니다.`
      );
    } catch (err) {
      console.error('CDF 카드 생성 오류:', err);
      setErrorMsg(err.message || 'CDF 카드 생성 중 오류가 발생했습니다.');
    } finally {
      setCreatingCdf(false);
    }
  };

  const handleCreateNewCard = async (e) => {
    e.preventDefault();
    if (creatingCard) return;
    const cardNo = newCardForm.card_no.trim();
    const desc = newCardForm.description.trim();
    if (!cardNo || !desc) {
      setErrorMsg('카드번호와 작업 내용을 입력해 주세요.');
      return;
    }

    setCreatingCard(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const nextOrder = Math.max(0, ...mainCards.map((c) => Number(c.sort_order) || 0)) + 1;
      const cleanAssignee = newCardForm.assignee.trim();
      const { data: inserted, error } = await supabase
        .from('job_cards')
        .insert([
          {
            aircraft_no: activeAircraft,
            parent_id: null,
            wbs: String(nextOrder),
            zone: newCardForm.zone,
            sta: newCardForm.sta.trim(),
            bl: newCardForm.bl.trim(),
            assignee: cleanAssignee,
            card_no: cardNo,
            description: desc,
            status: '작업착수전',
            delay_tag: '없음',
            delay_sub: '해당없음',
            next_ac_improve: false,
            status_history: [],
            sort_order: nextOrder,
          },
        ])
        .select()
        .single();

      if (error) throw error;

      setCards((prev) => [...prev, inserted]);
      setNewCardForm(EMPTY_NEW_CARD);
      setShowNewCardForm(false);

      await writeLog({
        cardId: inserted.id,
        cardNo: inserted.card_no,
        actionType: 'STATUS',
        detail: `${activeAircraft} 새 작업카드 등록 (${inserted.card_no})`,
        actor: inserted.assignee || '현장작업자',
      });

      setNoticeMsg(`[${inserted.card_no}] 새 작업카드가 ${activeAircraft}에 등록되었습니다.`);
    } catch (err) {
      console.error('새 작업카드 등록 오류:', err);
      setErrorMsg(err.message || '새 작업카드 등록 중 오류가 발생했습니다.');
    } finally {
      setCreatingCard(false);
    }
  };

  const handleResetHoldFields = async (targetCard) => {
    if (!targetCard) return;
    setErrorMsg('');
    setNoticeMsg('');

    const cleanedHistory = stripHoldFromHistory(targetCard.status_history);
    const nextStatus = targetCard.status === 'Hold' ? '진행중' : targetCard.status;
    const payload = {
      status: nextStatus,
      delay_tag: '없음',
      delay_sub: '해당없음',
      delay_start: null,
      delay_end: null,
      hold_start: null,
      status_history: cleanedHistory,
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase
      .from('job_cards')
      .update(payload)
      .eq('id', targetCard.id)
      .eq('aircraft_no', activeAircraft);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    setCards((prev) =>
      prev.map((c) => (c.id === targetCard.id ? { ...c, ...payload } : c))
    );
    setEditForm((prev) => ({
      ...prev,
      delay_tag: '없음',
      delay_sub: '해당없음',
      delay_start: '',
      delay_end: '',
    }));

    await writeLog({
      cardId: targetCard.id,
      cardNo: targetCard.card_no,
      actionType: 'HOLD',
      detail: `Hold 기록/날짜 초기화 (상태: ${nextStatus})`,
      actor: targetCard.assignee || '현장작업자',
    });

    setNoticeMsg(`[${targetCard.card_no}] Hold 날짜 및 사유가 초기화되었습니다.`);
  };

  const handleSaveCardDetails = async (e, targetCard) => {
    e.preventDefault();
    if (!targetCard) return;
    setErrorMsg('');
    setNoticeMsg('');

    const nextCardNo = editForm.card_no.trim();
    const nextDescription = editForm.description.trim();
    if (!nextCardNo || !nextDescription) {
      setErrorMsg('카드번호(제목)와 작업 내용(서브제목)은 비워둘 수 없습니다.');
      return;
    }

    const duplicateCard = cards.find(
      (c) =>
        c.id !== targetCard.id &&
        String(c.card_no || '').trim().toUpperCase() === nextCardNo.toUpperCase()
    );
    if (duplicateCard) {
      const proceed = window.confirm(
        `현재 ${activeAircraft}에 동일한 카드번호 '${nextCardNo}'가 이미 존재합니다. 그래도 저장하시겠습니까?`
      );
      if (!proceed) return;
    }

    const cleanAssignee = editForm.assignee.trim();
    const nextDelayStart = editForm.delay_start ? normalizeYmd(editForm.delay_start) : null;
    const nextDelayEnd = editForm.delay_end ? normalizeYmd(editForm.delay_end) : null;
    const hasDelayDates = Boolean(nextDelayStart || nextDelayEnd);

    const finalDelayTag = hasDelayDates
      ? editForm.delay_tag === '없음'
        ? HOLD_REASON_OPTIONS[0]
        : editForm.delay_tag
      : '없음';
    const finalDelaySub = hasDelayDates
      ? (editForm.delay_sub || '').trim() || '해당없음'
      : '해당없음';

        const nextHistory = hasDelayDates
      ? syncLastHoldInHistory(
          targetCard.status_history,
          nextDelayStart,
          nextDelayEnd,
          finalDelayTag,
          finalDelaySub === '해당없음' ? '' : finalDelaySub
        )
      : stripHoldFromHistory(targetCard.status_history);

    const sortedWaitDates = persistLocalWaitDates(targetCard.id, editForm.wait_dates);

        const waitDateSet = new Set(sortedWaitDates);
    const cleanedWaitHistory = (Array.isArray(nextHistory) ? nextHistory : []).filter((h) => {
      if (h?.status !== '대기') return true;
      if (Array.isArray(h.dates)) {
        const filtered = h.dates.map(normalizeYmd).filter((d) => waitDateSet.has(d));
        h.dates = filtered;
        return filtered.length > 0;
      }
      const d = normalizeYmd(h.date || h.start);
      return d ? waitDateSet.has(d) : false;
    });

    const payload = {
      card_no: nextCardNo,
      description: nextDescription,
      assignee: cleanAssignee,
      zone: editForm.zone,
      sta: editForm.sta.trim(),
      bl: editForm.bl.trim(),
      delay_tag: finalDelayTag,
      delay_sub: finalDelaySub,
      delay_start: nextDelayStart,
      delay_end: nextDelayEnd,
      hold_start: null,
      status_history: cleanedWaitHistory,
      next_ac_improve: !!editForm.next_ac_improve,
      actual_start: editForm.actual_start ? normalizeYmd(editForm.actual_start) : null,
      close_date: editForm.close_date ? normalizeYmd(editForm.close_date) : null,
      note: editForm.note,
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase
      .from('job_cards')
      .update(payload)
      .eq('id', targetCard.id)
      .eq('aircraft_no', activeAircraft);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    setCards((prev) =>
      prev.map((c) =>
        c.id === targetCard.id ? { ...c, ...payload, wait_dates: sortedWaitDates } : c
      )
    );
    setEditForm((prev) => ({
      ...prev,
      delay_tag: finalDelayTag,
      delay_sub: finalDelaySub,
      delay_start: nextDelayStart || '',
      delay_end: nextDelayEnd || '',
      wait_dates: sortedWaitDates,
    }));

    await writeLog({
      cardId: targetCard.id,
      cardNo: nextCardNo,
      actionType: finalDelayTag !== '없음' ? 'HOLD' : 'NOTE',
      detail: `상세 저장 (담당:${payload.assignee || '-'}, 착수:${
        payload.actual_start || '-'
      }, 대기 ${sortedWaitDates.length}일, 지연:${finalDelayTag})`,
      actor: payload.assignee || '현장작업자',
    });

    setNoticeMsg(`[${nextCardNo}] 상세 정보 및 일정이 저장되었습니다.`);
  };

  const handleQuickBulkSubmit = async (e) => {
    e.preventDefault();
    if (quickBulkSubmitting) return;

    const lines = quickBulkText
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);

    if (lines.length === 0) {
      setErrorMsg('일괄 등록할 내용을 붙여넣어 주세요.');
      return;
    }

    const rows =
      lines[0].includes('카드번호') || lines[0].toLowerCase().includes('card_no')
        ? lines.slice(1)
        : lines;

    if (rows.length === 0) {
      setErrorMsg('입력된 데이터 행이 없습니다.');
      return;
    }

    if (
      !window.confirm(
        `[${activeAircraft}] 총 ${rows.length}개 행을 일괄 등록/업데이트하시겠습니까?`
      )
    ) {
      return;
    }

    setQuickBulkSubmitting(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const cardMap = new Map();
      for (const c of cards) {
        cardMap.set(String(c.card_no || '').trim().toUpperCase(), c);
      }

      const fallbackZone = cardZoneOptions[0] || 'Center Tank';
      const parsedRows = rows.map((line) => {
        const cols = splitBulkLine(line);
        const card_no = (cols[0] || '').trim();
        const card_type = (cols[1] || '마스터').trim();
        const parent_card_no = (cols[2] || '').trim();
        const zoneRaw = (cols[3] || fallbackZone).trim();
        const zone = cardZoneOptions.includes(zoneRaw) ? zoneRaw : fallbackZone;
        const sta = (cols[4] || '').trim();
        const bl = (cols[5] || '').trim();
        const opr = (cols[6] || '').trim();
        const content = cols.slice(7).join(' | ').trim();

        return { card_no, card_type, parent_card_no, zone, sta, bl, opr, content };
      });

      const descByCardKey = new Map();
      for (const r of parsedRows) {
        if (r.card_no && !r.opr && r.content) {
          descByCardKey.set(r.card_no.toUpperCase(), r.content);
        }
      }

      let mainOrderSeq = Math.max(
        0,
        ...Array.from(cardMap.values())
          .filter((c) => !c.parent_id)
          .map((c) => Number(c.sort_order) || 0)
      );
      let createdCardsCount = 0;
      let updatedCardsCount = 0;

      for (const r of parsedRows) {
        if (!r.card_no || r.card_type === '하위') continue;
        const key = r.card_no.toUpperCase();
        const existing = cardMap.get(key);
        const customDesc = descByCardKey.get(key) || '';

        if (!existing) {
          mainOrderSeq += 1;
          const { data: created, error } = await supabase
            .from('job_cards')
            .insert([
              {
                aircraft_no: activeAircraft,
                parent_id: null,
                wbs: String(mainOrderSeq),
                zone: r.zone,
                sta: r.sta,
                bl: r.bl,
                assignee: '',
                card_no: r.card_no,
                description:
                  customDesc ||
                  (r.card_type === '별도'
                    ? `${r.card_no} (별도 작업카드)`
                    : `${r.card_no} 작업카드`),
                status: '작업착수전',
                delay_tag: '없음',
                delay_sub: '해당없음',
                next_ac_improve: false,
                status_history: [],
                sort_order: mainOrderSeq,
              },
            ])
            .select()
            .single();

          if (error) throw error;
          cardMap.set(key, created);
          createdCardsCount += 1;
        } else {
          const patch = {};
          if (!existing.sta && r.sta) patch.sta = r.sta;
          if (!existing.bl && r.bl) patch.bl = r.bl;
          if (!existing.zone && r.zone) patch.zone = r.zone;
          if (customDesc && existing.description !== customDesc) {
            patch.description = customDesc;
          }

          if (Object.keys(patch).length > 0) {
            const { data: updated, error: updErr } = await supabase
              .from('job_cards')
              .update({ ...patch, updated_at: new Date().toISOString() })
              .eq('id', existing.id)
              .eq('aircraft_no', activeAircraft)
              .select()
              .single();
            if (updErr) throw updErr;
            cardMap.set(key, updated);
            updatedCardsCount += 1;
          }
        }
      }

      for (const r of parsedRows) {
        if (!r.card_no || r.card_type !== '하위') continue;
        const key = r.card_no.toUpperCase();
        const parentCard = r.parent_card_no
          ? cardMap.get(r.parent_card_no.toUpperCase())
          : null;
        const existingChild = cardMap.get(key);
        const customDesc = descByCardKey.get(key) || '';

        if (!existingChild) {
          const siblings = Array.from(cardMap.values()).filter(
            (c) => c.parent_id === (parentCard?.id || null)
          );
          const nextChildOrder =
            Math.max(0, ...siblings.map((c) => Number(c.sort_order) || 0)) + 1;

          const { data: createdChild, error } = await supabase
            .from('job_cards')
            .insert([
              {
                aircraft_no: activeAircraft,
                parent_id: parentCard ? parentCard.id : null,
                wbs: parentCard?.wbs ? `${parentCard.wbs}.${nextChildOrder}` : null,
                zone: r.zone || parentCard?.zone || fallbackZone,
                sta: r.sta || parentCard?.sta || '',
                bl: r.bl || parentCard?.bl || '',
                assignee: '',
                card_no: r.card_no,
                description: customDesc || `${r.card_no} 하위 작업카드`,
                status: '작업착수전',
                sort_order: nextChildOrder,
              },
            ])
            .select()
            .single();

          if (error) throw error;
          cardMap.set(key, createdChild);
          createdCardsCount += 1;
        } else {
          const patch = {};
          if (!existingChild.parent_id && parentCard) patch.parent_id = parentCard.id;
          if (!existingChild.sta && r.sta) patch.sta = r.sta;
          if (!existingChild.bl && r.bl) patch.bl = r.bl;
          if (customDesc && existingChild.description !== customDesc) {
            patch.description = customDesc;
          }

          if (Object.keys(patch).length > 0) {
            const { data: updatedChild, error: updErr } = await supabase
              .from('job_cards')
              .update({ ...patch, updated_at: new Date().toISOString() })
              .eq('id', existingChild.id)
              .eq('aircraft_no', activeAircraft)
              .select()
              .single();
            if (updErr) throw updErr;
            cardMap.set(key, updatedChild);
            updatedCardsCount += 1;
          }
        }
      }

      const targetCardIds = Array.from(
        new Set(
          parsedRows
            .filter((r) => r.card_no && r.opr && r.content)
            .map((r) => cardMap.get(r.card_no.toUpperCase())?.id)
            .filter(Boolean)
        )
      );

      const dbCountByCardId = {};
      const existingTitlesByCardId = {};

      if (targetCardIds.length > 0) {
        const { data: existingItems, error: existErr } = await supabase
          .from('card_checklist_items')
          .select('card_id, title')
          .in('card_id', targetCardIds);
        if (existErr) throw existErr;

        for (const row of existingItems || []) {
          dbCountByCardId[row.card_id] = (dbCountByCardId[row.card_id] || 0) + 1;
          if (!existingTitlesByCardId[row.card_id]) {
            existingTitlesByCardId[row.card_id] = new Set();
          }
          existingTitlesByCardId[row.card_id].add(String(row.title || '').trim());
        }
      }

      const checklistPayloads = [];
      const orderByCard = {};

      for (const r of parsedRows) {
        if (!r.card_no || !r.opr || !r.content) continue;
        const targetCard = cardMap.get(r.card_no.toUpperCase());
        if (!targetCard) continue;

        const formattedTitle = `[Opr. ${r.opr}] ${r.content}`;
        const titleSet = existingTitlesByCardId[targetCard.id] || new Set();
        if (titleSet.has(formattedTitle)) continue;

        titleSet.add(formattedTitle);
        existingTitlesByCardId[targetCard.id] = titleSet;

        const baseLen = dbCountByCardId[targetCard.id] || 0;
        orderByCard[targetCard.id] = (orderByCard[targetCard.id] || baseLen) + 1;

        checklistPayloads.push({
          card_id: targetCard.id,
          title: formattedTitle,
          is_done: false,
          sort_order: orderByCard[targetCard.id],
        });
      }

      if (checklistPayloads.length > 0) {
        const { error: itemErr } = await supabase
          .from('card_checklist_items')
          .insert(checklistPayloads);
        if (itemErr) throw itemErr;
      }

      await writeLog({
        cardNo: 'BULK-QUICK',
        actionType: 'STATUS',
        detail: `${activeAircraft} 일괄등록 (카드+${createdCardsCount}, 갱신 ${updatedCardsCount}, 공정+${checklistPayloads.length})`,
      });

      setQuickBulkText('');
      setShowQuickBulkModal(false);
      await loadAircraftWorkspace(activeAircraft);

      setNoticeMsg(
        `[${activeAircraft}] 반영 완료: 카드 ${createdCardsCount}개 생성, ${updatedCardsCount}개 보완, 공정 ${checklistPayloads.length}건 추가`
      );
    } catch (err) {
      console.error('일괄등록 오류 상세:', err);
      setErrorMsg(err.message || '일괄등록 중 오류가 발생했습니다.');
    } finally {
      setQuickBulkSubmitting(false);
    }
  };

  const applyStatusUpdate = async (card, nextStatus, reasonMeta = {}) => {
    setErrorMsg('');
    setNoticeMsg('');

    const actionDate = normalizeYmd(reasonMeta.date) || todayStr();
    const isHoldNext = nextStatus === 'Hold';
    const isWaitingNext = nextStatus === '대기';
    const isPreStartNext = nextStatus === '작업착수전';
    const wasHold = card.status === 'Hold';
    const existingDelayStart = card.delay_start || card.hold_start || null;

    const existingWaits = getCardWaitDates(card);
    const nextWaitDates = isWaitingNext
      ? Array.from(
          new Set(
            [
              ...(Array.isArray(reasonMeta.waitDates) ? reasonMeta.waitDates : existingWaits),
              actionDate,
            ]
              .map(normalizeYmd)
              .filter(Boolean)
          )
        ).sort()
      : existingWaits;

    const nextHistory = addStatusHistory(
      card,
      nextStatus,
      isHoldNext
        ? { ...reasonMeta, date: actionDate }
        : { ...reasonMeta, date: actionDate, tag: '없음', reason: reasonMeta.reason || '' }
    );

    let nextDelayStart = existingDelayStart;
    let nextDelayEnd = card.delay_end || null;
    let nextHoldStart = card.hold_start || null;
    let nextDelayTag = card.delay_tag || '없음';
    let nextDelaySub = card.delay_sub || '해당없음';
    let nextActualStart = card.actual_start || null;
    let nextCloseDate = card.close_date || null;

    if (isHoldNext) {
      nextDelayStart = actionDate;
      nextDelayEnd = null;
      nextHoldStart = null;
      nextDelayTag = reasonMeta.tag || HOLD_REASON_OPTIONS[0];
      nextDelaySub = (reasonMeta.reason || '').trim() || '해당없음';
    } else if (isPreStartNext) {
      nextActualStart = null;
      nextCloseDate = null;
      nextDelayStart = null;
      nextDelayEnd = null;
      nextHoldStart = null;
      nextDelayTag = '없음';
      nextDelaySub = '해당없음';
    } else if (isWaitingNext) {
      nextDelayStart = null;
      nextDelayEnd = null;
      nextHoldStart = null;
      nextDelayTag = '없음';
      nextDelaySub = '해당없음';
    } else if (nextStatus === '진행중' || nextStatus === 'Card close 대기') {
      if (!nextActualStart) {
        nextActualStart = actionDate;
      }
      if (wasHold) {
        if (!nextDelayStart) nextDelayStart = actionDate;
        nextDelayEnd = actionDate;
      }
    } else if (nextStatus === 'Close') {
      if (!nextActualStart) {
        nextActualStart = actionDate;
      }
      nextCloseDate = actionDate;
      if (wasHold && nextDelayStart && !nextDelayEnd) {
        nextDelayEnd = actionDate;
      }
    }

    const reasonText = (reasonMeta.reason || '').trim();
    const noteLine = isHoldNext
      ? `[Hold · ${nextDelayTag}] ${reasonText || '사유 미기재'} (${actionDate})`
      : isWaitingNext
      ? `[대기일 등록] ${actionDate} (누적 ${nextWaitDates.length}일)`
      : wasHold
      ? `[Hold 해제 → ${nextStatus}] 전환일 ${actionDate}`
      : '';

    const fullUpdates = {
      status: nextStatus,
      updated_at: new Date().toISOString(),
      status_history: isPreStartNext ? stripHoldFromHistory(nextHistory) : nextHistory,
      delay_start: nextDelayStart,
      delay_end: nextDelayEnd,
      hold_start: nextHoldStart,
      delay_tag: nextDelayTag,
      delay_sub: nextDelaySub,
      actual_start: nextActualStart,
      close_date: nextCloseDate,
      ...(noteLine ? { note: appendUniqueNoteLine(card.note, noteLine) } : {}),
    };

    const { data: updatedRows, error } = await supabase
      .from('job_cards')
      .update(fullUpdates)
      .eq('id', card.id)
      .select();

    if (error) {
      setErrorMsg(
        `상태/날짜 DB 저장 오류 (${error.message}) — job_cards 테이블 컬럼을 확인해 주세요.`
      );
      return;
    }

    persistLocalWaitDates(card.id, nextWaitDates);

    const savedRow = {
      ...card,
      ...fullUpdates,
      ...(updatedRows?.[0] || {}),
      status: nextStatus,
      wait_dates: nextWaitDates,
    };
    const updatedList = cards.map((c) => (c.id === card.id ? savedRow : c));
    setCards(updatedList);

    let parentSyncNotice = '';
    if (card.parent_id) {
      parentSyncNotice = await syncParentMainCardAutoStatus(
        card.parent_id,
        checklists,
        updatedList,
        new Date().toISOString()
      );
    }

    await writeLog({
      cardId: card.id,
      cardNo: card.card_no,
      actionType: isHoldNext ? 'HOLD' : 'STATUS',
      detail: `상태: ${card.status} → ${nextStatus}${
        isWaitingNext ? ` (대기일 ${actionDate}, 누적 ${nextWaitDates.length}일)` : ''
      }${reasonText ? ` (${reasonText})` : ''} (${actionDate})`,
      actor: card.assignee || '현장작업자',
    });

    setNoticeMsg(
      `[${card.card_no}] '${card.status}' → '${nextStatus}' 변경 완료 (${actionDate})${
        isWaitingNext ? ` · 대기일 ${nextWaitDates.join(', ')}` : ''
      }${parentSyncNotice}`
    );
  };

  const handleStatusChange = (card, nextStatus) => {
    if (!card || !nextStatus || card.status === nextStatus) return;

    const unclosed = nextStatus === 'Close' ? getUnclosedDescendants(card) : [];
    const linkedCdfs = nextStatus === 'Close' ? getLinkedCdfCards(card) : [];
    const cdfNums = linkedCdfs.map((c) => getCdfBadgeLabel(c)).filter(Boolean);
    const ownItems = getCardEffectiveItems(card.id);
    const uncheckedOwnItems =
      nextStatus === 'Close' ? ownItems.filter((it) => !it.is_done) : [];

    const existingWaits = getCardWaitDates(card);
    const defaultDate = todayStr();
    const initialWaits =
      nextStatus === '대기'
        ? Array.from(new Set([...existingWaits, defaultDate])).sort()
        : existingWaits;

    setStatusConfirmModal({
      open: true,
      card,
      nextStatus,
      date: defaultDate,
      waitDates: initialWaits,
      newWaitDateInput: defaultDate,
      tag:
        card.delay_tag && card.delay_tag !== '없음'
          ? card.delay_tag
          : HOLD_REASON_OPTIONS[0],
      reason: '',
      unclosedItems: unclosed,
      uncheckedChecklistItems: uncheckedOwnItems,
      cdfNumbers: cdfNums,
    });
  };

  const handleConfirmStatusChangeModal = async (e) => {
    e.preventDefault();
    if (!statusConfirmModal.card || !statusConfirmModal.nextStatus) return;
    const { card, nextStatus, date, waitDates, tag, reason } = statusConfirmModal;
    setStatusConfirmModal((prev) => ({ ...prev, open: false, card: null }));
    await applyStatusUpdate(card, nextStatus, { date, waitDates, tag, reason });
  };

  const handleToggleInlineChildForm = (parentCard, suggestedCardNo = '') => {
    setErrorMsg('');
    setAddingItemCardId(null);
    setAddingSubItemParentId(null);
    if (!suggestedCardNo && addingChildParentId === parentCard.id) {
      setAddingChildParentId(null);
      return;
    }
    const existingCount = cards.filter((c) => c.parent_id === parentCard.id).length;
    const defaultNo =
      suggestedCardNo ||
      (isCdfCard(parentCard)
        ? `${String(parentCard.card_no).replace(/^CDF[-:]?\s*/i, '')}-R0${existingCount + 1}`
        : `${parentCard.card_no}${existingCount + 1}`);
    setAddingChildParentId(parentCard.id);
    setExpandedParentIds((prev) => ({ ...prev, [parentCard.id]: true }));
    setInlineChildForm({
      ...EMPTY_CHILD,
      card_no: defaultNo,
      zone: parentCard.zone || cardZoneOptions[0] || 'Center Tank',
      sta: parentCard.sta || '',
      bl: parentCard.bl || '',
    });
  };

  const handleToggleInlineItemForm = (targetCard) => {
    setErrorMsg('');
    setAddingChildParentId(null);
    setAddingSubItemParentId(null);
    if (addingItemCardId === targetCard.id) {
      setAddingItemCardId(null);
      return;
    }
    setAddingItemCardId(targetCard.id);
    setInlineItemTitle('');
    setInlineItemCaution('');
    if (targetCard.parent_id) {
      setExpandedParentIds((prev) => ({ ...prev, [targetCard.parent_id]: true }));
      setExpandedChildIds((prev) => ({ ...prev, [targetCard.id]: true }));
    } else {
      setExpandedParentIds((prev) => ({ ...prev, [targetCard.id]: true }));
    }
  };

  const handleToggleSubChecklistForm = (targetCard, parentItem) => {
    setErrorMsg('');
    setAddingChildParentId(null);
    setAddingItemCardId(null);
    if (addingSubItemParentId === parentItem.id) {
      setAddingSubItemParentId(null);
      return;
    }
    setAddingSubItemParentId(parentItem.id);
    setSubItemTitleInput('');
    setSubItemCautionInput('');
    setExpandedChecklistParentIds((prev) => ({ ...prev, [parentItem.id]: true }));
    if (targetCard.parent_id) {
      setExpandedParentIds((prev) => ({ ...prev, [targetCard.parent_id]: true }));
      setExpandedChildIds((prev) => ({ ...prev, [targetCard.id]: true }));
    } else {
      setExpandedParentIds((prev) => ({ ...prev, [targetCard.id]: true }));
    }
  };

  const handleCreateInlineChildCard = async (e, parentCard) => {
    e.preventDefault();
    if (!inlineChildForm.card_no.trim() || !inlineChildForm.description.trim()) {
      setErrorMsg('하위 카드 번호와 작업 내용을 입력하세요.');
      return;
    }

    setErrorMsg('');
    const siblings = cards.filter((c) => c.parent_id === parentCard.id);
    const nextOrder = Math.max(0, ...siblings.map((c) => Number(c.sort_order) || 0)) + 1;
    const cleanAssignee = inlineChildForm.assignee.trim();
    const cleanNo = inlineChildForm.card_no.trim();

    const { data: inserted, error } = await supabase
      .from('job_cards')
      .insert([
        {
          aircraft_no: activeAircraft,
          parent_id: parentCard.id,
          wbs: isCdfCard(parentCard)
            ? `R:${parentCard.card_no}`
            : parentCard.wbs
            ? `${parentCard.wbs}.${nextOrder}`
            : null,
          zone: inlineChildForm.zone,
          sta: inlineChildForm.sta.trim(),
          bl: inlineChildForm.bl.trim(),
          assignee: cleanAssignee,
          card_no: cleanNo,
          description: inlineChildForm.description.trim(),
          status: '작업착수전',
          sort_order: nextOrder,
        },
      ])
      .select()
      .single();

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    setCards((prev) => [...prev, inserted]);

    await writeLog({
      cardId: inserted.id,
      cardNo: inserted.card_no,
      actionType: 'STATUS',
      detail: isCdfCard(parentCard)
        ? `CDF(${parentCard.card_no}) 연계 하위 R카드 생성: ${inserted.card_no}`
        : `하위 카드 생성 (상위: ${parentCard.card_no})`,
      actor: cleanAssignee || '현장작업자',
    });

    setAddingChildParentId(null);
    setInlineChildForm(EMPTY_CHILD);
    setExpandedParentIds((prev) => ({ ...prev, [parentCard.id]: true }));
    setNoticeMsg(`[${parentCard.card_no}] 하위에 '${inserted.card_no}' 카드가 추가되었습니다.`);
  };

  const appendChecklistItemToState = (cardId, insertedItem, parentItemId = null) => {
    const normalized = {
      ...insertedItem,
      parent_item_id: insertedItem.parent_item_id || parentItemId || null,
    };
    setChecklists((prev) => ({
      ...prev,
      [cardId]: [...(prev[cardId] || []), normalized],
    }));
    if (parentItemId && normalized.id) {
      setSubChecklistParentMap((prev) => {
        const next = { ...prev, [normalized.id]: parentItemId };
        saveJson(STORAGE_SUBCHECKLIST_PARENTS_KEY, next);
        return next;
      });
    }
  };

  const insertChecklistItemRecord = async ({
    targetCard,
    title,
    caution = '',
    parentItemId = null,
  }) => {
    const currentItems = checklists[targetCard.id] || [];
    const basePayload = {
      card_id: targetCard.id,
      title,
      is_done: false,
      sort_order: currentItems.length + 1,
    };

    const payloadWithMeta = {
      ...basePayload,
      ...(caution ? { caution } : {}),
      ...(parentItemId ? { parent_item_id: parentItemId } : {}),
    };

    const { data, error } = await supabase
      .from('card_checklist_items')
      .insert([payloadWithMeta])
      .select()
      .single();

    if (!error && data) {
      return {
        ...data,
        ...(caution ? { caution: data.caution || caution } : {}),
        ...(parentItemId ? { parent_item_id: data.parent_item_id || parentItemId } : {}),
      };
    }

    const fallbackPayload = caution ? { ...basePayload, caution } : basePayload;
    const { data: fallbackData, error: fallbackErr } = await supabase
      .from('card_checklist_items')
      .insert([fallbackPayload])
      .select()
      .single();

    if (fallbackErr) {
      const { data: minData, error: minErr } = await supabase
        .from('card_checklist_items')
        .insert([basePayload])
        .select()
        .single();
      if (minErr) throw minErr;
      return {
        ...minData,
        ...(caution ? { caution } : {}),
        ...(parentItemId ? { parent_item_id: parentItemId } : {}),
      };
    }

    return {
      ...fallbackData,
      ...(parentItemId ? { parent_item_id: parentItemId } : {}),
    };
  };

  const handleCreateInlineChecklistItem = async (e, targetCard) => {
    e.preventDefault();
    const title = inlineItemTitle.trim();
    const caution = inlineItemCaution.trim();
    if (!title) {
      setErrorMsg('세부 작업 항목 내용을 입력하세요.');
      return;
    }

    setErrorMsg('');
    try {
      const insertedRow = await insertChecklistItemRecord({
        targetCard,
        title,
        caution,
        parentItemId: null,
      });

      if (insertedRow) {
        appendChecklistItemToState(targetCard.id, insertedRow, null);
      }

      await writeLog({
        cardId: targetCard.id,
        cardNo: targetCard.card_no,
        actionType: 'CHECKLIST',
        detail: `세부항목 추가: ${title}${caution ? ` (주의: ${caution})` : ''}`,
        actor: targetCard.assignee || '현장작업자',
      });

      setInlineItemTitle('');
      setInlineItemCaution('');
      if (targetCard.parent_id) {
        setExpandedParentIds((prev) => ({ ...prev, [targetCard.parent_id]: true }));
        setExpandedChildIds((prev) => ({ ...prev, [targetCard.id]: true }));
      } else {
        setExpandedParentIds((prev) => ({ ...prev, [targetCard.id]: true }));
      }
      setNoticeMsg(`[${targetCard.card_no}] 세부항목 '${title}'이 추가되었습니다.`);
    } catch (err) {
      setErrorMsg(err.message || '세부항목 추가 중 오류가 발생했습니다.');
    }
  };

  const handleCreateSubChecklistItem = async (e, targetCard, parentItem) => {
    e.preventDefault();
    const title = subItemTitleInput.trim();
    const caution = subItemCautionInput.trim();
    if (!title) {
      setErrorMsg('하위 체크리스트 위치/작업 내용을 입력하세요.');
      return;
    }

    setErrorMsg('');
    try {
      const insertedRow = await insertChecklistItemRecord({
        targetCard,
        title,
        caution,
        parentItemId: parentItem.id,
      });

      if (insertedRow) {
        appendChecklistItemToState(targetCard.id, insertedRow, parentItem.id);
      }

      await writeLog({
        cardId: targetCard.id,
        cardNo: targetCard.card_no,
        actionType: 'CHECKLIST',
        detail: `하위 체크리스트 추가 (${parentItem.title} → ${title})`,
        actor: targetCard.assignee || '현장작업자',
      });

      setSubItemTitleInput('');
      setSubItemCautionInput('');
      setAddingSubItemParentId(null);
      setExpandedChecklistParentIds((prev) => ({ ...prev, [parentItem.id]: true }));
      setNoticeMsg(`'${parentItem.title}' 아래에 하위 항목 '${title}'이 추가되었습니다.`);
    } catch (err) {
      setErrorMsg(err.message || '하위 체크리스트 추가 중 오류가 발생했습니다.');
    }
  };

  const handleChangeChecklistWorker = async (card, item, rawWorker) => {
    const cleanWorker = String(rawWorker || '').trim();
    const { error } = await supabase
      .from('card_checklist_items')
      .update({ completed_by: cleanWorker })
      .eq('id', item.id);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    setChecklists((prev) => ({
      ...prev,
      [card.id]: (prev[card.id] || []).map((i) =>
        i.id === item.id ? { ...i, completed_by: cleanWorker } : i
      ),
    }));

    setNoticeMsg(
      `[${card.card_no}] '${item.title}' 담당자: ${cleanWorker || '미지정'}`
    );
  };
  const handleChangeChecklistCompletedAt = async (card, item, nextYmd) => {
    const nextIso = toCompletedAtIsoFromYmd(nextYmd, item.completed_at);
    if (!nextIso) return;

    const { error } = await supabase
      .from('card_checklist_items')
      .update({ completed_at: nextIso })
      .eq('id', item.id);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    setChecklists((prev) => ({
      ...prev,
      [card.id]: (prev[card.id] || []).map((i) =>
        i.id === item.id ? { ...i, completed_at: nextIso } : i
      ),
    }));

    await writeLog({
      cardId: card.id,
      cardNo: card.card_no,
      actionType: 'CHECKLIST',
      detail: `완료일 수정: ${item.title} → ${normalizeYmd(nextYmd)}`,
      actor: item.completed_by || card.assignee || '현장작업자',
    });

    setNoticeMsg(
      `[${card.card_no}] '${item.title}' 완료일이 ${normalizeYmd(nextYmd)}로 변경되었습니다.`
    );
  };

  const handleRequestToggleChecklistItem = (card, item) => {
    setErrorMsg('');
    setInlineConfirmState((prev) => {
      if (prev.itemId === item.id) {
        return { itemId: null, mode: 'complete', card: null, item: null };
      }
      return {
        itemId: item.id,
        mode: item.is_done ? 'uncheck' : 'complete',
        card,
        item,
      };
    });
  };

  const executeToggleChecklistItem = async (card, item, forceComplete = null) => {
    const nextDone = typeof forceComplete === 'boolean' ? forceComplete : !item.is_done;
    const nowIso = new Date().toISOString();
    const assignedWorker = String(item.completed_by || '').trim();
    const itemUpdates = {
      is_done: nextDone,
      completed_by: nextDone ? assignedWorker || card.assignee || '' : assignedWorker,
      completed_at: nextDone ? nowIso : null,
    };

    const { error } = await supabase
      .from('card_checklist_items')
      .update(itemUpdates)
      .eq('id', item.id);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    const currentItems = getCardEffectiveItems(card.id);
    const nextItems = currentItems.map((i) => (i.id === item.id ? { ...i, ...itemUpdates } : i));
    const nextChecklistsMap = {
      ...checklists,
      [card.id]: nextItems,
    };
    setChecklists(nextChecklistsMap);

    const nextDoneCount = nextItems.filter((i) => i.is_done).length;
    const allItemsDone = nextItems.length > 0 && nextDoneCount === nextItems.length;
    const pct = calcProgressPct(nextDoneCount, nextItems.length, card.status);

    let autoStatusNotice = '';
    let nextCardsList = [...cards];

    if (!card.parent_id) {
      autoStatusNotice += await syncParentMainCardAutoStatus(
        card.id,
        nextChecklistsMap,
        nextCardsList,
        nowIso
      );
    } else {
      if (
        allItemsDone &&
        (card.status === '작업착수전' ||
          card.status === '대기' ||
          card.status === '진행중')
      ) {
        const today = todayStr();
        const nextHistory = addStatusHistory(card, 'Card close 대기', {
          date: today,
          reason: '세부 체크리스트 100% 완료 자동 전환',
        });
        const statusPayload = {
          status: 'Card close 대기',
          actual_start: card.actual_start || today,
          status_history: nextHistory,
          updated_at: nowIso,
        };
        const { error: stErr } = await supabase
          .from('job_cards')
          .update(statusPayload)
          .eq('id', card.id);

        if (!stErr) {
          nextCardsList = nextCardsList.map((c) =>
            c.id === card.id ? { ...c, ...statusPayload } : c
          );
          setCards(nextCardsList);
          await writeLog({
            cardId: card.id,
            cardNo: card.card_no,
            actionType: 'STATUS',
            detail: `세부 체크리스트 100% 완료 → 'Card close 대기' 자동 전환`,
            actor: itemUpdates.completed_by || card.assignee || '현장작업자',
          });
          autoStatusNotice += ` · '${card.card_no}' → 'Card close 대기' 자동 전환`;
        }
      } else if (!allItemsDone && card.status === 'Card close 대기') {
        const today = todayStr();
        const nextHistory = addStatusHistory(card, '진행중', {
          date: today,
          reason: '세부 체크리스트 미완료 항목 발생',
        });
        const statusPayload = {
          status: '진행중',
          status_history: nextHistory,
          updated_at: nowIso,
        };
        const { error: stErr } = await supabase
          .from('job_cards')
          .update(statusPayload)
          .eq('id', card.id);

        if (!stErr) {
          nextCardsList = nextCardsList.map((c) =>
            c.id === card.id ? { ...c, ...statusPayload } : c
          );
          setCards(nextCardsList);
          autoStatusNotice += ` · '${card.card_no}' → '진행중' 복귀`;
        }
      }

      autoStatusNotice += await syncParentMainCardAutoStatus(
        card.parent_id,
        nextChecklistsMap,
        nextCardsList,
        nowIso
      );
    }

    await writeLog({
      cardId: card.id,
      cardNo: card.card_no,
      actionType: 'CHECKLIST',
      detail: `체크 ${nextDone ? '완료' : '취소'}: ${item.title} (${pct}%)${
        nextDone ? ` [완료일: ${checkedDateTime(nowIso)}]` : ' [완료일 삭제]'
      }`,
      actor: itemUpdates.completed_by || card.assignee || '현장작업자',
    });

    setNoticeMsg(
      `[${card.card_no}] '${item.title}' ${
        nextDone
          ? `완료 처리됨 · 완료일: ${checkedDateTime(nowIso)} (${pct}%)`
          : `완료 취소됨 · 완료일 삭제됨 (${pct}%)`
      }${autoStatusNotice}`
    );
  };

  const handleConfirmInlineChecklistToggle = async (e) => {
    e.preventDefault();
    if (togglingChecklist || !inlineConfirmState.card || !inlineConfirmState.item) return;
    setTogglingChecklist(true);
    try {
      const { card, item, mode } = inlineConfirmState;
      setInlineConfirmState({ itemId: null, mode: 'complete', card: null, item: null });
      await executeToggleChecklistItem(card, item, mode === 'complete');
    } finally {
      setTogglingChecklist(false);
    }
  };

  const renderInlineConfirmBox = (targetCard, item) => {
    if (inlineConfirmState.itemId !== item.id) return null;
    const isCompleting = inlineConfirmState.mode === 'complete';
    const { oprNo, body } = parseChecklistTitle(item.title);
    const allItems = getCardEffectiveItems(targetCard.id);
    const subItems = allItems.filter((i) => resolveItemParentId(i) === item.id);
    const uncheckedSubs = subItems.filter((i) => !i.is_done);

    return (
      <form
        onSubmit={handleConfirmInlineChecklistToggle}
        onClick={(e) => e.stopPropagation()}
        className={`mt-1 space-y-2 rounded-lg border p-2.5 text-xs shadow-sm ${
          isCompleting
            ? 'border-emerald-300 bg-emerald-50/90 text-slate-900'
            : 'border-amber-300 bg-amber-50/95 text-slate-900'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            className={`font-extrabold ${
              isCompleting ? 'text-emerald-900' : 'text-amber-950'
            }`}
          >
            {isCompleting ? '이 작업 끝난 거 맞습니까?' : '이 작업 완료를 취소하겠습니까?'}
          </span>
          <span
            className={`rounded px-2 py-0.5 text-[10px] font-bold ${
              isCompleting
                ? 'bg-emerald-200/80 text-emerald-900'
                : 'bg-amber-200/90 text-amber-950'
            }`}
          >
            {isCompleting ? `완료일 ${todayStr()} 자동 기록` : '완료일 삭제'}
          </span>
        </div>

        <div className="rounded border border-white/80 bg-white/85 px-2.5 py-1.5 text-[11px] text-slate-800">
          <div className="font-bold text-slate-900">
            {oprNo ? `[Opr ${oprNo}] ${body}` : item.title}
          </div>
          {item.caution && (
            <div className="mt-0.5 font-semibold text-rose-700">⚠️ 주의: {item.caution}</div>
          )}
          {!isCompleting && item.completed_at && (
            <div className="mt-0.5 text-amber-800">
              기록된 완료일: <strong>{checkedDateTime(item.completed_at)}</strong> → 취소 시 삭제됨
            </div>
          )}
          {isCompleting && uncheckedSubs.length > 0 && (
            <div className="mt-0.5 font-semibold text-amber-800">
              미완료 하위 체크리스트 {uncheckedSubs.length}건 있음
            </div>
          )}
        </div>

        <div className="flex justify-end gap-1.5">
          <button
            type="button"
            disabled={togglingChecklist}
            onClick={() =>
              setInlineConfirmState({ itemId: null, mode: 'complete', card: null, item: null })
            }
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
          >
            취소
          </button>
          <button
            type="submit"
            disabled={togglingChecklist}
            className={`rounded-md px-3 py-1 text-[11px] font-bold text-white disabled:opacity-50 ${
              isCompleting
                ? 'bg-emerald-600 hover:bg-emerald-700'
                : 'bg-amber-600 hover:bg-amber-700'
            }`}
          >
            {togglingChecklist
              ? '저장 중...'
              : isCompleting
              ? '확인 · 완료 처리'
              : '확인 · 완료 취소'}
          </button>
        </div>
      </form>
    );
  };

  const renderChecklistRow = (targetCard, item, depth = 0) => {
    const { oprNo, body } = parseChecklistTitle(item.title);
    const highlight = getChecklistHighlightStyle(`${item.title} ${item.caution || ''}`);
    const isNdtItem = hasNdtKeyword(item.title) || hasNdtKeyword(item.caution);
    const isDone = !!item.is_done;
    const worker = String(item.completed_by || '').trim();
    const hasCustomWorker = Boolean(worker && !assigneeOptions.includes(worker));

    const allCardItems = getCardEffectiveItems(targetCard.id);
    const subItems = allCardItems.filter((i) => resolveItemParentId(i) === item.id);
    const subDoneCount = subItems.filter((i) => i.is_done).length;
    const isSubExpanded = !!expandedChecklistParentIds[item.id];
    const isAddingSubHere = addingSubItemParentId === item.id;

    return (
      <div key={item.id} className="space-y-1">
        <div
          className={`group flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors ${
            depth > 0 ? 'ml-4 border-dashed border-indigo-200 bg-indigo-50/35' : ''
          } ${isDone ? 'border-slate-200 bg-slate-50/90' : highlight.rowClass}`}
        >
          <div className="flex min-w-[180px] flex-1 items-start gap-2">
            {depth === 0 && (subItems.length > 0 || isAddingSubHere) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setExpandedChecklistParentIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
                }}
                className="mt-0.5 shrink-0 rounded border border-indigo-300 bg-white px-1.5 py-0.5 text-[10px] font-bold text-indigo-800 hover:bg-indigo-50"
                title="하위 체크리스트 펼치기/접기"
              >
                {isSubExpanded ? '▼' : '▶'} {subDoneCount}/{subItems.length}
              </button>
            )}

            <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                checked={isDone}
                onChange={() => handleRequestToggleChecklistItem(targetCard, item)}
                className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-slate-300"
              />

              <div className="min-w-0 flex-1 leading-snug">
                <div className="flex flex-wrap items-center gap-1.5">
                  {depth > 0 && (
                    <span className="inline-flex shrink-0 items-center rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                      └ 위치/하위
                    </span>
                  )}

                  {oprNo && (
                    <span className="inline-flex shrink-0 items-center rounded bg-slate-200/90 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                      Opr {oprNo}
                    </span>
                  )}

                  {highlight.badgeText && (
                    <span
                      className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-semibold ${highlight.badgeClass}`}
                    >
                      {highlight.badgeText}
                    </span>
                  )}

                  {isNdtItem && (
                    <span className="inline-flex shrink-0 items-center rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                      ⚠️ NDT
                    </span>
                  )}

                  <span
                    className={`break-words ${
                      isDone ? 'text-slate-400 line-through' : 'font-medium text-slate-800'
                    }`}
                  >
                    {body}
                  </span>

                  {depth === 0 && subItems.length > 0 && (
                    <span className="rounded bg-indigo-100/90 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                      하위 {subDoneCount}/{subItems.length}
                    </span>
                  )}

                  {item.caution && (
                    <span
                      title={item.caution}
                      className="max-w-[260px] truncate rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800"
                    >
                      ⚠️ {item.caution}
                    </span>
                  )}
                </div>
              </div>
            </label>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {depth === 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleToggleSubChecklistForm(targetCard, item);
                }}
                className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100"
                title="위치/작업별 하위 체크리스트 추가"
              >
                + 하위
              </button>
            )}

            <select
              value={worker}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '__CUSTOM__') {
                  const typed = window.prompt('이 항목 담당자 이름을 입력하세요:', worker);
                  if (typed !== null) {
                    handleChangeChecklistWorker(targetCard, item, typed);
                  }
                } else {
                  handleChangeChecklistWorker(targetCard, item, val);
                }
              }}
              title="항목별 담당자 선택"
              className={`max-w-[96px] rounded border px-1.5 py-0.5 text-[11px] font-semibold ${
                worker
                  ? 'border-blue-200 bg-blue-50/90 text-blue-800'
                  : 'border-slate-200 bg-white text-slate-500'
              }`}
            >
              <option value="">담당자</option>
              {hasCustomWorker && <option value={worker}>{worker}</option>}
              {assigneeOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              <option value="__CUSTOM__">+직접입력</option>
            </select>

            {isDone && item.completed_at && (
  <label
    onClick={(e) => e.stopPropagation()}
    title={`완료일시: ${checkedDateTime(item.completed_at)} (클릭해서 날짜 수정)`}
    className="inline-flex cursor-pointer items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 hover:bg-emerald-200"
  >
    <span>완료</span>
    <input
      type="date"
      value={normalizeYmd(item.completed_at)}
      onChange={(e) => handleChangeChecklistCompletedAt(targetCard, item, e.target.value)}
      className="w-[92px] cursor-pointer bg-transparent font-mono text-[10px] font-bold text-emerald-900 focus:outline-none"
    />
  </label>
)}


            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openDeleteChecklistModal(targetCard, item);
              }}
              className="rounded border border-rose-200 bg-rose-50/80 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 opacity-80 transition-opacity hover:bg-rose-100 group-hover:opacity-100"
            >
              삭제
            </button>
          </div>
        </div>

        {renderInlineConfirmBox(targetCard, item)}

        {depth === 0 && isAddingSubHere && (
          <form
            onSubmit={(e) => handleCreateSubChecklistItem(e, targetCard, item)}
            className="ml-4 flex flex-wrap items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/75 p-2 text-xs"
          >
            <span className="font-bold text-indigo-900">└ 하위 추가:</span>
            <input
              type="text"
              autoFocus
              value={subItemTitleInput}
              onChange={(e) => setSubItemTitleInput(e.target.value)}
              placeholder="예: STA 1308 LBL Remove / STA 1340 RBL Install"
              className="min-w-[180px] flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            />
            <input
              type="text"
              value={subItemCautionInput}
              onChange={(e) => setSubItemCautionInput(e.target.value)}
              placeholder="주의사항/위치메모 (선택)"
              className="min-w-[130px] rounded border border-rose-200 bg-white px-2 py-1 text-xs"
            />
            <button
              type="button"
              onClick={() => setAddingSubItemParentId(null)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600"
            >
              취소
            </button>
            <button
              type="submit"
              className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-indigo-700"
            >
              추가
            </button>
          </form>
        )}

        {depth === 0 && isSubExpanded && subItems.length > 0 && (
          <div className="space-y-1">
            {subItems.map((subIt) => renderChecklistRow(targetCard, subIt, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const renderMobileChecklistBlock = (targetCard) => {
    const items = getCardEffectiveItems(targetCard.id);
    if (items.length === 0) return null;

    const topLevelItems = items.filter((i) => !resolveItemParentId(i));
    const doneCount = items.filter((i) => i.is_done).length;
    const isOpen = isMobileChecklistOpen(targetCard.id);

    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="mt-2 space-y-1.5 border-t border-[#2f2f2f] pt-2"
      >
        <button
          type="button"
          onClick={() => toggleMobileChecklistOpen(targetCard.id)}
          className="flex w-full items-center justify-between text-left text-[11px] font-bold text-sky-300"
        >
          <span>
            {isOpen ? '▼' : '▶'} 세부 체크리스트 ({doneCount}/{items.length})
          </span>
          <span className="text-[10px] text-neutral-400">{isOpen ? '접기' : '펼치기'}</span>
        </button>

        {isOpen && (
          <div className="space-y-1.5">
            {topLevelItems.map((item) => {
              const isDone = !!item.is_done;
              const subItems = items.filter((i) => resolveItemParentId(i) === item.id);

              return (
                <div key={item.id} className="space-y-1">
                  <div className="rounded-lg border border-[#323232] bg-[#181818] px-2.5 py-2 text-xs">
                    <label className="flex cursor-pointer items-start gap-2">
                      <input
                        type="checkbox"
                        checked={isDone}
                        onChange={() => handleRequestToggleChecklistItem(targetCard, item)}
                        className="mt-0.5 h-4 w-4 shrink-0 rounded border-neutral-500"
                      />
                      <div className="min-w-0 flex-1">
                        <div
                          className={`leading-snug ${
                            isDone ? 'text-neutral-500 line-through' : 'font-medium text-white'
                          }`}
                        >
                          {item.title}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px]">
                          {isDone && item.completed_at ? (
                            <span className="font-semibold text-emerald-300">
                              완료 {checkedDateTime(item.completed_at)}
                            </span>
                          ) : (
                            <span className="text-neutral-400">미완료</span>
                          )}
                          {item.completed_by && (
                            <span className="text-sky-300">· 담당 {item.completed_by}</span>
                          )}
                          {subItems.length > 0 && (
                            <span className="text-indigo-300">
                              · 하위 {subItems.filter((s) => s.is_done).length}/{subItems.length}
                            </span>
                          )}
                        </div>
                      </div>
                    </label>
                  </div>

                  {renderInlineConfirmBox(targetCard, item)}

                  {subItems.length > 0 && (
                    <div className="ml-3 space-y-1 border-l border-indigo-500/40 pl-2.5">
                      {subItems.map((subIt) => {
                        const subDone = !!subIt.is_done;
                        return (
                          <div key={subIt.id} className="space-y-1">
                            <div className="rounded-lg border border-[#2c2c2c] bg-[#141414] px-2.5 py-1.5 text-[11px]">
                              <label className="flex cursor-pointer items-start gap-2">
                                <input
                                  type="checkbox"
                                  checked={subDone}
                                  onChange={() =>
                                    handleRequestToggleChecklistItem(targetCard, subIt)
                                  }
                                  className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-neutral-500"
                                />
                                <div className="min-w-0 flex-1">
                                  <div
                                    className={
                                      subDone
                                        ? 'text-neutral-500 line-through'
                                        : 'text-neutral-200'
                                    }
                                  >
                                    └ {subIt.title}
                                  </div>
                                  {subDone && subIt.completed_at && (
                                    <div className="mt-0.5 text-[10px] font-semibold text-emerald-300">
                                      완료 {checkedDateTime(subIt.completed_at)}
                                    </div>
                                  )}
                                </div>
                              </label>
                            </div>
                            {renderInlineConfirmBox(targetCard, subIt)}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderInlineDetailPanel = (targetCard) => {
    const items = getCardEffectiveItems(targetCard.id);
    const doneCount = items.filter((i) => i.is_done).length;
    const pct = calcProgressPct(doneCount, items.length, targetCard.status);
    const stageLabel = getWorkStageLabel(doneCount, items.length, targetCard.status);
    const delays = getDelayReasons(targetCard);
    const linkedCdfs = getLinkedCdfCards(targetCard);
    const delayPeriodText = getDelayPeriodSummary(
      editForm.delay_start,
      editForm.delay_end,
      targetCard.status
    );

    const addEditWaitDate = () => {
      const ymd = normalizeYmd(editForm.new_wait_date);
      if (!ymd) return;
      const merged = Array.from(new Set([...(editForm.wait_dates || []), ymd])).sort();
      setEditForm((prev) => ({ ...prev, wait_dates: merged }));
    };

    const removeEditWaitDate = (targetYmd) => {
      setEditForm((prev) => ({
        ...prev,
        wait_dates: (prev.wait_dates || []).filter((d) => d !== targetYmd),
      }));
    };

    return (
      <div className="mt-2.5 space-y-3 rounded-xl border border-blue-200 bg-slate-50/90 p-3 text-xs">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-2">
          <div className="flex items-center gap-2">
            <span className="font-bold text-blue-700">{targetCard.card_no}</span>
            <span className="font-semibold text-slate-800">상세정보</span>
            <span className="rounded bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-blue-700">
              {pct}%
            </span>
          </div>
          <button
            type="button"
            onClick={() => setOpenDetailCardId(null)}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
          >
            접기 ▲
          </button>
        </div>

        <div className="rounded-lg border border-blue-100 bg-white px-3 py-2 text-[11px] font-semibold text-slate-700">
          {stageLabel}
        </div>

        <form onSubmit={(e) => handleSaveCardDetails(e, targetCard)} className="space-y-3">
          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="text-[11px] font-bold text-slate-800">1. 기본 정보 및 착수일</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  카드번호
                </label>
                <input
                  type="text"
                  value={editForm.card_no}
                  onChange={(e) => setEditForm((p) => ({ ...p, card_no: e.target.value }))}
                  className="w-full rounded border border-slate-300 px-2 py-1 font-semibold"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  작업 내용
                </label>
                <input
                  type="text"
                  value={editForm.description}
                  onChange={(e) => setEditForm((p) => ({ ...p, description: e.target.value }))}
                  className="w-full rounded border border-slate-300 px-2 py-1"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-[11px] font-semibold text-slate-600">담당자</label>
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg('');
                      setShowAssigneeModal(true);
                    }}
                    className="text-[10px] font-semibold text-blue-600 underline"
                  >
                    관리
                  </button>
                </div>
                <AssigneeSelect
                  resetKey={`detail-${targetCard.id}`}
                  value={editForm.assignee}
                  onChange={(val) => setEditForm((p) => ({ ...p, assignee: val }))}
                  options={assigneeOptions}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">Zone</label>
                <select
                  value={editForm.zone}
                  onChange={(e) => setEditForm((p) => ({ ...p, zone: e.target.value }))}
                  className="w-full rounded border border-slate-300 px-2 py-1"
                >
                  {cardZoneOptions.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">STA</label>
                <input
                  type="text"
                  value={editForm.sta}
                  onChange={(e) => setEditForm((p) => ({ ...p, sta: e.target.value }))}
                  className="w-full rounded border border-slate-300 px-2 py-1"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">BL</label>
                <input
                  type="text"
                  value={editForm.bl}
                  onChange={(e) => setEditForm((p) => ({ ...p, bl: e.target.value }))}
                  className="w-full rounded border border-slate-300 px-2 py-1"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-2">
              <div>
                <label className="mb-1 block text-[11px] font-bold text-blue-800">
                  착수일 (핵심 기준)
                </label>
                <input
                  type="date"
                  value={editForm.actual_start}
                  onChange={(e) => setEditForm((p) => ({ ...p, actual_start: e.target.value }))}
                  className="w-full rounded border border-blue-300 bg-blue-50/40 px-2 py-1 text-[11px] font-semibold"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  종료일 (Close)
                </label>
                <input
                  type="date"
                  value={editForm.close_date}
                  onChange={(e) => setEditForm((p) => ({ ...p, close_date: e.target.value }))}
                  className="w-full rounded border border-slate-300 px-2 py-1 text-[11px]"
                />
              </div>
            </div>
          </div>

          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3">
            <div className="text-[11px] font-bold text-slate-800">
              2. 대기일 목록 &amp; Hold 관리
            </div>

            <div className="space-y-2 rounded-lg border border-amber-200/80 bg-amber-50/40 p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-amber-900">
                  대기일 목록 (총 {(editForm.wait_dates || []).length}일)
                </span>
                <div className="flex items-center gap-1">
                  <input
                    type="date"
                    value={editForm.new_wait_date}
                    onChange={(e) =>
                      setEditForm((p) => ({ ...p, new_wait_date: e.target.value }))
                    }
                    className="rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={addEditWaitDate}
                    className="rounded bg-amber-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-amber-700"
                  >
                    + 날짜 추가
                  </button>
                </div>
              </div>

              {(editForm.wait_dates || []).length === 0 ? (
                <div className="text-[11px] text-slate-500">등록된 대기일이 없습니다.</div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {(editForm.wait_dates || []).map((ymd) => (
                    <span
                      key={ymd}
                      className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-white px-2.5 py-0.5 text-[11px] font-bold text-amber-900"
                    >
                      {ymd}
                      <button
                        type="button"
                        onClick={() => removeEditWaitDate(ymd)}
                        className="text-amber-700 hover:text-rose-600"
                        title="대기일 삭제"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2 rounded-lg border border-rose-200/80 bg-rose-50/35 p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-rose-900">
                  Hold 기간 · 사유 ({delayPeriodText})
                </span>
                <button
                  type="button"
                  onClick={() => handleResetHoldFields(targetCard)}
                  className="rounded border border-rose-300 bg-white px-2 py-0.5 text-[11px] font-bold text-rose-700 hover:bg-rose-100"
                >
                  Hold 초기화
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    지연사유
                  </label>
                  <select
                    value={editForm.delay_tag}
                    onChange={(e) => setEditForm((p) => ({ ...p, delay_tag: e.target.value }))}
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  >
                    {DELAY_TAG_OPTIONS.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    지연 세부
                  </label>
                  <input
                    type="text"
                    value={editForm.delay_sub}
                    onChange={(e) => setEditForm((p) => ({ ...p, delay_sub: e.target.value }))}
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    Hold 시작일
                  </label>
                  <input
                    type="date"
                    value={editForm.delay_start}
                    onChange={(e) => setEditForm((p) => ({ ...p, delay_start: e.target.value }))}
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    Hold 종료일
                  </label>
                  <input
                    type="date"
                    value={editForm.delay_end}
                    onChange={(e) => setEditForm((p) => ({ ...p, delay_end: e.target.value }))}
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  />
                </div>
              </div>

              {targetCard.status === 'Close' && delays.length > 0 && (
                <div className="space-y-1 border-t border-rose-200/70 pt-2">
                  <div className="text-[11px] font-bold text-rose-900">완료 후 지연 원인 이력</div>
                  {delays.map((d) => (
                    <div
                      key={d.id}
                      className="rounded bg-white px-2 py-1 text-[11px] text-slate-800"
                    >
                      <span className="font-bold text-rose-700">[{d.tag}]</span> {d.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="text-[11px] font-bold text-slate-800">
              3. 연계 CDF · 차기 호기 개선 · 메모
            </div>

            {linkedCdfs.length > 0 && (
              <div className="rounded-lg border border-rose-200 bg-rose-50/80 px-2.5 py-2 text-[11px] text-rose-900">
                연계 CDF (Op. 970 참고):{' '}
                <strong>{linkedCdfs.map((c) => getCdfBadgeLabel(c)).join(' ; ')}</strong>
              </div>
            )}

            <label className="flex items-center gap-2 font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={!!editForm.next_ac_improve}
                onChange={(e) =>
                  setEditForm((p) => ({ ...p, next_ac_improve: e.target.checked }))
                }
              />
              <span>차기 호기 개선 반영</span>
            </label>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                현장 메모
              </label>
              <textarea
                rows={2}
                value={editForm.note}
                onChange={(e) => setEditForm((p) => ({ ...p, note: e.target.value }))}
                className="w-full rounded border border-slate-300 p-2 text-[11px]"
              />
            </div>

            <button
              type="submit"
              className="w-full rounded-lg bg-blue-600 py-1.5 font-semibold text-white hover:bg-blue-700"
            >
              상세 정보 저장
            </button>
          </div>
        </form>
      </div>
    );
  };

  const filteredMainCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return mainCards.filter((main) => {
      const kids = childrenByParent[main.id] || [];
      const group = [main, ...kids];

      const matchesZone = zoneFilter === '전체' || group.some((c) => c.zone === zoneFilter);
      const matchesStatus = statusFilter === '전체' || group.some((c) => c.status === statusFilter);
      const matchesNdt = !onlyNdtFilter || group.some((c) => hasCardNdt(c, checklists));
      const matchesQuery =
        !q ||
        group.some(
          (c) =>
            c.card_no.toLowerCase().includes(q) ||
            c.description.toLowerCase().includes(q) ||
            (c.sta || '').toLowerCase().includes(q) ||
            (c.bl || '').toLowerCase().includes(q) ||
            (c.assignee || '').toLowerCase().includes(q) ||
            (checklists[c.id] || []).some(
              (it) =>
                (it.title || '').toLowerCase().includes(q) ||
                (it.completed_by || '').toLowerCase().includes(q)
            )
        );

      return matchesZone && matchesStatus && matchesNdt && matchesQuery;
    });
  }, [mainCards, childrenByParent, checklists, zoneFilter, statusFilter, onlyNdtFilter, searchQuery]);

  const visibleSelectableCardIds = useMemo(() => {
    const ids = [];
    for (const main of filteredMainCards) {
      ids.push(main.id);
      for (const kid of childrenByParent[main.id] || []) {
        ids.push(kid.id);
      }
    }
    return ids;
  }, [filteredMainCards, childrenByParent]);

  const allVisibleSelected =
    visibleSelectableCardIds.length > 0 &&
    visibleSelectableCardIds.every((id) => selectedCardIds.includes(id));

  const handleToggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleSelectableCardIds);
      setSelectedCardIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedCardIds((prev) => Array.from(new Set([...prev, ...visibleSelectableCardIds])));
    }
  };

  if (isGanttWindow) {
    return (
      <GanttPopoutWindow
        aircraftNo={activeAircraft}
        cards={cards}
        checklists={checklists}
        zoneOptions={filterZoneOptions}
      />
    );
  }

  const canDeleteActiveAircraft = aircraftList.length > 1;
  const trashForActiveAircraft = deletedTrash.filter(
    (t) => !t.aircraft_no || t.aircraft_no === activeAircraft
  );
  const hasAnyExpanded =
    Object.values(expandedParentIds).some(Boolean) ||
    Object.values(expandedChildIds).some(Boolean) ||
    Object.values(expandedChecklistParentIds).some(Boolean) ||
    inlineConfirmState.itemId !== null ||
    openDetailCardId !== null ||
    mobileSheetCardId !== null;

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      {statusConfirmModal.open && statusConfirmModal.card && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            onSubmit={handleConfirmStatusChangeModal}
            className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  [{statusConfirmModal.card.card_no}] 상태 변경 확인
                </h3>
                <p className="mt-0.5 text-[11px] text-slate-600">
                  <strong>{statusConfirmModal.card.status}</strong> →{' '}
                  <strong className="text-blue-700">{statusConfirmModal.nextStatus}</strong>
                </p>
              </div>
              <span
                className={`rounded border px-2 py-0.5 font-bold ${getStatusBadgeStyle(
                  statusConfirmModal.nextStatus
                )}`}
              >
                {statusConfirmModal.nextStatus}
              </span>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">적용일</label>
              <input
                type="date"
                value={statusConfirmModal.date}
                onChange={(e) => {
                  const nextDate = e.target.value;
                  setStatusConfirmModal((prev) => {
                    const updatedWaits =
                      prev.nextStatus === '대기' && nextDate
                        ? Array.from(new Set([...prev.waitDates, nextDate])).sort()
                        : prev.waitDates;
                    return {
                      ...prev,
                      date: nextDate,
                      waitDates: updatedWaits,
                    };
                  });
                }}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
              />
            </div>

            {statusConfirmModal.nextStatus === '진행중' && (
              <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] text-blue-900">
                {statusConfirmModal.card.actual_start
                  ? `기존 착수일(${statusConfirmModal.card.actual_start})이 유지됩니다.`
                  : `착수일이 ${statusConfirmModal.date}로 기록됩니다.`}
              </div>
            )}

            {statusConfirmModal.nextStatus === '작업착수전' && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-700">
                착수 전 상태로 전환하며 착수일과 Hold 기록이 초기화됩니다.
              </div>
            )}

            {statusConfirmModal.nextStatus === '대기' && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/70 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-amber-950">
                    대기일 등록 (총 {(statusConfirmModal.waitDates || []).length}일)
                  </span>
                  <div className="flex items-center gap-1">
                    <input
                      type="date"
                      value={statusConfirmModal.newWaitDateInput}
                      onChange={(e) =>
                        setStatusConfirmModal((prev) => ({
                          ...prev,
                          newWaitDateInput: e.target.value,
                        }))
                      }
                      className="rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const ymd = normalizeYmd(statusConfirmModal.newWaitDateInput);
                        if (!ymd) return;
                        setStatusConfirmModal((prev) => ({
                          ...prev,
                          waitDates: Array.from(new Set([...prev.waitDates, ymd])).sort(),
                        }));
                      }}
                      className="rounded bg-amber-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-amber-700"
                    >
                      + 추가
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {(statusConfirmModal.waitDates || []).map((ymd) => (
                    <span
                      key={ymd}
                      className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-white px-2.5 py-0.5 text-[11px] font-bold text-amber-900"
                    >
                      {ymd}
                      <button
                        type="button"
                        onClick={() =>
                          setStatusConfirmModal((prev) => ({
                            ...prev,
                            waitDates: prev.waitDates.filter((d) => d !== ymd),
                          }))
                        }
                        className="text-amber-700 hover:text-rose-600"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {statusConfirmModal.nextStatus === 'Hold' && (
              <div className="space-y-2 rounded-lg border border-rose-200 bg-rose-50/70 p-3">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">Hold 사유 구분</label>
                  <select
                    value={statusConfirmModal.tag}
                    onChange={(e) =>
                      setStatusConfirmModal((prev) => ({ ...prev, tag: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                  >
                    {HOLD_REASON_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">간단 사유 (선택)</label>
                  <input
                    type="text"
                    autoFocus
                    value={statusConfirmModal.reason}
                    onChange={(e) =>
                      setStatusConfirmModal((prev) => ({ ...prev, reason: e.target.value }))
                    }
                    placeholder="예: 자재/도면/장비 장애 사유"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
                  />
                </div>
              </div>
            )}

            {statusConfirmModal.nextStatus === 'Close' && (
              <div className="space-y-1.5">
                {statusConfirmModal.cdfNumbers.length > 0 && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-900">
                    Op. 970 CDF 참고: <strong>{statusConfirmModal.cdfNumbers.join(' ; ')}</strong>
                  </div>
                )}
                {statusConfirmModal.uncheckedChecklistItems.length > 0 && (
                  <div className="rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-[11px] text-violet-950">
                    미완료 체크리스트 {statusConfirmModal.uncheckedChecklistItems.length}건 있음
                  </div>
                )}
                {statusConfirmModal.unclosedItems.length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
                    미종결 하위/CDF 카드 {statusConfirmModal.unclosedItems.length}건 있음
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() =>
                  setStatusConfirmModal((prev) => ({ ...prev, open: false, card: null }))
                }
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 font-bold text-slate-700 hover:bg-slate-100"
              >
                취소
              </button>
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-4 py-1.5 font-bold text-white hover:bg-blue-700"
              >
                변경 확정
              </button>
            </div>
          </form>
        </div>
      )}

      {mobileSheetCardId && (() => {
        const targetCard = cards.find((c) => c.id === mobileSheetCardId);
        if (!targetCard) return null;

        const parentCard = targetCard.parent_id
          ? cards.find((c) => c.id === targetCard.parent_id) || null
          : null;
        const items = getCardEffectiveItems(targetCard.id);
        const doneCount = items.filter((i) => i.is_done).length;
        const pct = calcProgressPct(doneCount, items.length, targetCard.status);
        const kids = childrenByParent[targetCard.id] || [];
        const cardIsNdt = hasCardNdt(targetCard, checklists, kids);
        const topLevelItems = items.filter((i) => !resolveItemParentId(i));
        const waitDates = getCardWaitDates(targetCard);

        return (
          <div className="fixed inset-0 z-50 overflow-y-auto bg-[#191919] text-[#e6e6e4] md:hidden">
            <div className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-[#2f2f2f] bg-[#202020] px-3.5 py-3">
              <button
                type="button"
                onClick={() => setMobileSheetCardId(parentCard ? parentCard.id : null)}
                className="max-w-[65%] truncate rounded-lg border border-[#3d3d3d] bg-[#2b2b2b] px-3 py-1.5 text-xs font-bold text-white"
              >
                {parentCard ? `← ${parentCard.card_no}` : '← 목록으로'}
              </button>

              <select
                value={targetCard.status}
                onChange={(e) => handleStatusChange(targetCard, e.target.value)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold ${getStatusBadgeStyle(
                  targetCard.status
                )}`}
              >
                {STATUS_OPTIONS.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-4 p-3.5 text-xs">
              <div className="rounded-xl border border-[#2f2f2f] bg-[#202020] p-3.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-extrabold text-white">{targetCard.card_no}</span>
                  <span className="rounded-full bg-sky-900/70 px-2 py-0.5 text-[11px] font-bold text-sky-200">
                    {pct}%
                  </span>
                  {cardIsNdt && (
                    <span className="rounded border border-amber-400/50 bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                      ⚠️ NDT
                    </span>
                  )}
                </div>
                <div className="mt-1 text-xs text-neutral-300">{targetCard.description}</div>
                <div className="mt-2 text-[11px] text-neutral-400">
                  {targetCard.zone || '-'}
                  {targetCard.sta ? ` · ${targetCard.sta}` : ''}
                  {targetCard.actual_start ? ` · 착수 ${shortDate(targetCard.actual_start)}` : ''}
                  {waitDates.length > 0 ? ` · 대기 ${waitDates.length}일` : ''}
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-[#2f2f2f] bg-[#202020] p-3.5">
                <div className="flex items-center justify-between font-bold text-white">
                  <span>
                    세부 체크리스트 ({doneCount}/{items.length})
                  </span>
                  <span className="text-sky-300">{pct}%</span>
                </div>
                {topLevelItems.length === 0 ? (
                  <p className="text-neutral-400">등록된 세부 체크리스트가 없습니다.</p>
                ) : (
                  <div className="space-y-2">
                    {topLevelItems.map((item) => {
                      const isDone = !!item.is_done;
                      const itemNdt = hasNdtKeyword(item.title) || hasNdtKeyword(item.caution);
                      const worker = String(item.completed_by || '').trim();
                      const subItems = items.filter((i) => resolveItemParentId(i) === item.id);

                      return (
                        <div key={item.id} className="space-y-1">
                          <div className="space-y-1.5 rounded-lg border border-[#323232] bg-[#181818] p-2.5">
                            <label className="flex items-start gap-2.5">
                              <input
                                type="checkbox"
                                checked={isDone}
                                onChange={() => handleRequestToggleChecklistItem(targetCard, item)}
                                className="mt-0.5 h-4 w-4 shrink-0 rounded border-neutral-500"
                              />
                              <span
                                className={`flex-1 leading-snug ${
                                  isDone ? 'text-neutral-500 line-through' : 'text-white'
                                }`}
                              >
                                {itemNdt && (
                                  <span className="mr-1.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                                    ⚠️ NDT
                                  </span>
                                )}
                                {item.title}
                              </span>
                            </label>
                            <div className="flex items-center justify-between pl-6">
                              <span className="text-[11px] text-emerald-300">
                                {isDone && item.completed_at
                                  ? `완료 ${shortDate(item.completed_at)}`
                                  : '미완료'}
                              </span>
                              <select
                                value={worker}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  if (val === '__CUSTOM__') {
                                    const typed = window.prompt('항목 담당자 이름:', worker);
                                    if (typed !== null) {
                                      handleChangeChecklistWorker(targetCard, item, typed);
                                    }
                                  } else {
                                    handleChangeChecklistWorker(targetCard, item, val);
                                  }
                                }}
                                className="rounded border border-[#3d3d3d] bg-[#262626] px-2 py-1 text-[11px] text-sky-200"
                              >
                                <option value="">미지정</option>
                                {assigneeOptions.map((name) => (
                                  <option key={name} value={name}>
                                    {name}
                                  </option>
                                ))}
                                <option value="__CUSTOM__">+ 직접입력</option>
                              </select>
                            </div>

                            {subItems.length > 0 && (
                              <div className="mt-1.5 space-y-1.5 border-l border-indigo-500/50 pl-3">
                                {subItems.map((subIt) => {
                                  const subDone = !!subIt.is_done;
                                  return (
                                    <div key={subIt.id} className="space-y-1">
                                      <div className="rounded border border-[#2c2c2c] bg-[#141414] p-2">
                                        <label className="flex items-start gap-2">
                                          <input
                                            type="checkbox"
                                            checked={subDone}
                                            onChange={() =>
                                              handleRequestToggleChecklistItem(targetCard, subIt)
                                            }
                                            className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-neutral-500"
                                          />
                                          <span
                                            className={`flex-1 text-[11px] ${
                                              subDone
                                                ? 'text-neutral-500 line-through'
                                                : 'text-neutral-200'
                                            }`}
                                          >
                                            └ {subIt.title}
                                          </span>
                                        </label>
                                        {subDone && subIt.completed_at && (
                                          <div className="mt-1 pl-5 text-[10px] text-emerald-300">
                                            완료 {shortDate(subIt.completed_at)}
                                          </div>
                                        )}
                                      </div>
                                      {renderInlineConfirmBox(targetCard, subIt)}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>

                          {renderInlineConfirmBox(targetCard, item)}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {kids.length > 0 && (
                <div className="space-y-1.5 rounded-xl border border-[#2f2f2f] bg-[#202020] p-3.5">
                  <div className="font-bold text-white">하위 / 연계 CDF 카드 ({kids.length}건)</div>
                  {kids.map((kid) => (
                    <button
                      key={kid.id}
                      type="button"
                      onClick={() => setMobileSheetCardId(kid.id)}
                      className="flex w-full items-center justify-between rounded-lg border border-[#323232] bg-[#181818] px-3 py-2 text-left"
                    >
                      <div className="min-w-0 flex-1 pr-2">
                        <div className="truncate font-bold text-white">
                          {isCdfCard(kid) && (
                            <span className="mr-1.5 rounded bg-rose-900/80 px-1.5 py-0.5 text-[10px] text-rose-200">
                              CDF
                            </span>
                          )}
                          {kid.card_no}
                        </div>
                        <div className="truncate text-[11px] text-neutral-400">
                          {kid.description}
                        </div>
                      </div>
                      <span className="shrink-0 text-[11px] font-semibold text-sky-300">
                        {kid.status}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <form
                onSubmit={async (e) => {
                  await handleSaveCardDetails(e, targetCard);
                }}
                className="space-y-2.5 rounded-xl border border-[#2f2f2f] bg-[#202020] p-3.5"
              >
                <div className="font-bold text-white">상세 정보 수정</div>
                <div>
                  <label className="mb-1 block text-[11px] text-neutral-400">작업 내용</label>
                  <input
                    type="text"
                    value={editForm.description}
                    onChange={(e) => setEditForm((p) => ({ ...p, description: e.target.value }))}
                    className="w-full rounded-lg border border-[#3d3d3d] bg-[#181818] px-3 py-2 text-white"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-neutral-400">착수일</label>
                    <input
                      type="date"
                      value={editForm.actual_start}
                      onChange={(e) => setEditForm((p) => ({ ...p, actual_start: e.target.value }))}
                      className="w-full rounded-lg border border-[#3d3d3d] bg-[#181818] px-2.5 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-neutral-400">STA</label>
                    <input
                      type="text"
                      value={editForm.sta}
                      onChange={(e) => setEditForm((p) => ({ ...p, sta: e.target.value }))}
                      className="w-full rounded-lg border border-[#3d3d3d] bg-[#181818] px-2.5 py-2 text-white"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-neutral-400">현장 메모</label>
                  <textarea
                    rows={2}
                    value={editForm.note}
                    onChange={(e) => setEditForm((p) => ({ ...p, note: e.target.value }))}
                    className="w-full rounded-lg border border-[#3d3d3d] bg-[#181818] p-2.5 text-white"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full rounded-xl bg-sky-600 py-2.5 text-xs font-extrabold text-white hover:bg-sky-500"
                >
                  상세 저장
                </button>
              </form>
            </div>
          </div>
        );
      })()}

      {showCopyAircraftModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            onSubmit={handleCopySelectedCardsToAircraft}
            className="w-full max-w-md space-y-3 rounded-2xl border border-sky-200 bg-white p-5 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  선택 카드 ({selectedCardIds.length}개) 다른 호기로 넘기기
                </h3>
                <p className="text-slate-500">
                  현재 <strong>{activeAircraft}</strong>의 선택 카드를 대상 호기에{' '}
                  <strong>작업착수전</strong> 상태로 복사합니다.
                </p>
              </div>
              <button
                type="button"
                disabled={copyingToAircraft}
                onClick={() => setShowCopyAircraftModal(false)}
                className="rounded border border-slate-300 px-2.5 py-1 font-semibold text-slate-600 hover:bg-slate-100"
              >
                닫기
              </button>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">넘길 대상 호기 선택</label>
              <select
                value={targetCopyAircraft}
                onChange={(e) => setTargetCopyAircraft(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold"
              >
                {aircraftList
                  .filter((ac) => ac !== activeAircraft)
                  .map((ac) => (
                    <option key={ac} value={ac}>
                      {ac}
                    </option>
                  ))}
              </select>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
              · 착수일, 종료일, 지연 이력 및 체크 완료 내역은 모두 초기화된 상태로 넘어갑니다.
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={copyingToAircraft}
                onClick={() => setShowCopyAircraftModal(false)}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 font-bold text-slate-700 hover:bg-slate-100"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={copyingToAircraft}
                className="rounded-lg bg-sky-600 px-4 py-1.5 font-bold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                {copyingToAircraft ? '복사 중...' : `${targetCopyAircraft}로 넘기기`}
              </button>
            </div>
          </form>
        </div>
      )}

      {showCdfModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            onSubmit={handleCreateCdfCard}
            className="w-full max-w-md space-y-3 rounded-2xl border border-rose-200 bg-white p-5 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">[{activeAircraft}] CDF 생성</h3>
                <p className="text-slate-500">
                  연계 원본 카드에 <strong>CDF</strong> 표기가 생기고, 그 아래{' '}
                  <strong>하위 CDF 카드</strong>가 생성됩니다. (진행 가능 시 <strong>진행중</strong>{' '}
                  유지)
                </p>
              </div>
              <button
                type="button"
                disabled={creatingCdf}
                onClick={() => setShowCdfModal(false)}
                className="rounded border border-slate-300 px-2.5 py-1 font-semibold text-slate-600 hover:bg-slate-100"
              >
                닫기
              </button>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">연계할 원본 카드</label>
              <select
                value={cdfParentId}
                onChange={(e) => setCdfParentId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                {mainCards.map((mc) => (
                  <option key={mc.id} value={mc.id}>
                    {mc.card_no} — {mc.description}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">CDF 번호</label>
              <input
                type="text"
                autoFocus
                value={cdfNoInput}
                onChange={(e) => setCdfNoInput(e.target.value)}
                placeholder="예: CDF-26045"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">CDF 내용 / 이슈 요약</label>
              <textarea
                rows={2}
                value={cdfDescInput}
                onChange={(e) => setCdfDescInput(e.target.value)}
                placeholder="예: 프레임 간섭 발생에 따른 CDF 발행 및 R01 연계 확인"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">담당자</label>
              <AssigneeSelect
                resetKey={`cdf-${activeAircraft}`}
                value={cdfAssigneeInput}
                onChange={setCdfAssigneeInput}
                options={assigneeOptions}
                className="rounded-lg py-1.5"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={creatingCdf}
                onClick={() => setShowCdfModal(false)}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 font-bold text-slate-700 hover:bg-slate-100"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={creatingCdf}
                className="rounded-lg bg-rose-600 px-4 py-1.5 font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {creatingCdf ? '생성 중...' : 'CDF 하위 카드 생성'}
              </button>
            </div>
          </form>
        </div>
      )}

      {showZoneModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-xs shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">구역(Zone) 추가</h3>
                <p className="text-slate-500">
                  새 구역을 추가하면 카드 등록·상세 편집·필터 드롭다운에 바로 반영됩니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowZoneModal(false)}
                className="rounded border border-slate-300 px-2.5 py-1 font-semibold text-slate-600 hover:bg-slate-100"
              >
                닫기
              </button>
            </div>

            <form onSubmit={handleAddZone} className="flex gap-1.5">
              <input
                type="text"
                autoFocus
                value={newZoneInput}
                onChange={(e) => setNewZoneInput(e.target.value)}
                placeholder="예: Forward Cargo, Wing Box"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
              />
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 font-bold text-white hover:bg-blue-700"
              >
                + 추가
              </button>
            </form>

            <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
              {cardZoneOptions.map((zoneName) => (
                <div
                  key={zoneName}
                  className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                >
                  <span className="font-semibold text-slate-800">{zoneName}</span>
                  <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                    사용 중
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {showAssigneeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-xs shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">담당자 목록 관리</h3>
                <p className="text-slate-500">
                  퇴사자를 삭제해도 기존 카드에 기록된 담당자 이력은 유지됩니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAssigneeModal(false)}
                className="rounded border border-slate-300 px-2.5 py-1 font-semibold text-slate-600 hover:bg-slate-100"
              >
                닫기
              </button>
            </div>

            <form onSubmit={handleAddAssignee} className="flex gap-1.5">
              <input
                type="text"
                autoFocus
                value={newAssigneeInput}
                onChange={(e) => setNewAssigneeInput(e.target.value)}
                placeholder="새 담당자 이름 입력"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
              />
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 font-bold text-white hover:bg-blue-700"
              >
                + 추가
              </button>
            </form>

            {assigneeOptions.length === 0 ? (
              <div className="rounded-xl bg-slate-50 p-4 text-center text-slate-500">
                등록된 담당자가 없습니다. 위 입력칸에서 추가해 주세요.
              </div>
            ) : (
              <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {assigneeOptions.map((name) => (
                  <div
                    key={name}
                    className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                  >
                    <span className="font-semibold text-slate-800">{name}</span>
                    <button
                      type="button"
                      onClick={() => handleDeleteAssignee(name)}
                      className="rounded border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700 hover:bg-red-100"
                    >
                      삭제
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {showTrashModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-2xl space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-xs shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  [{activeAircraft}] 최근 삭제 항목 복구 (최대 {MAX_TRASH_ITEMS}건)
                </h3>
                <p className="text-slate-500">
                  실수로 삭제한 선택 카드(하위·세부항목 포함) 및 세부항목을 다시 되돌립니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowTrashModal(false)}
                className="rounded border border-slate-300 px-2.5 py-1 font-semibold text-slate-600 hover:bg-slate-100"
              >
                닫기
              </button>
            </div>

            {trashForActiveAircraft.length === 0 ? (
              <div className="rounded-xl bg-slate-50 p-6 text-center text-slate-500">
                현재 {activeAircraft}에서 복구할 수 있는 삭제 기록이 없습니다.
              </div>
            ) : (
              <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
                {trashForActiveAircraft.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                          {entry.kind === 'checklist' ? '세부항목' : '선택 카드'}
                        </span>
                        <span className="truncate font-bold text-slate-900">{entry.label}</span>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">
                        삭제 시각: {checkedDateTime(entry.deleted_at)}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={restoringId === entry.id}
                      onClick={() => handleRestoreTrashEntry(entry)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {restoringId === entry.id ? '복구 중...' : '되돌리기(복구)'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {showQuickBulkModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            onSubmit={handleQuickBulkSubmit}
            className="w-full max-w-2xl space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                [{activeAircraft}] 카드 &amp; 공정 일괄등록
              </h3>
              <button
                type="button"
                onClick={() => setShowQuickBulkModal(false)}
                className="rounded border border-slate-300 px-2 py-1 text-slate-600 hover:bg-slate-100"
              >
                닫기
              </button>
            </div>

            <div className="space-y-1 text-slate-500">
              <p>
                열 순서:{' '}
                <code>카드번호 | 구분(마스터/하위/별도) | 상위카드 | Zone | STA | BL | Opr | 내용</code>
              </p>
              <p className="text-[11px] text-indigo-700">
                · <strong>Opr이 비어 있는 행</strong>의 내용은 해당 카드의{' '}
                <strong>서브제목(작업 내용)</strong>으로 저장되며, <strong>Opr 번호가 있는 행</strong>은
                체크리스트 항목으로 등록됩니다.
              </p>
            </div>

            <textarea
              rows={10}
              value={quickBulkText}
              onChange={(e) => setQuickBulkText(e.target.value)}
              placeholder="엑셀이나 탭/파이프(|) 구분 데이터를 그대로 붙여넣으세요."
              className="w-full rounded-xl border border-slate-300 p-3 font-mono text-xs focus:border-indigo-500 focus:outline-none"
            />

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={quickBulkSubmitting}
                onClick={() => setShowQuickBulkModal(false)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-bold text-slate-700 hover:bg-slate-100"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={quickBulkSubmitting}
                className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {quickBulkSubmitting ? '등록 중...' : '일괄 등록 실행'}
              </button>
            </div>
          </form>
        </div>
      )}

      {deleteModal.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-4">
          <form
            onSubmit={handleConfirmDelete}
            className="w-full max-w-md space-y-3 rounded-2xl border border-red-200 bg-white p-5 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-red-700">
                {deleteModal.secondStepConfirmed ? '2차 최종 삭제 확인' : '삭제 전 경고 안내 (1차)'}
              </h3>
              <span className="rounded bg-red-100 px-2 py-0.5 font-bold text-red-800">
                {deleteModal.kind === 'checklist'
                  ? '세부항목'
                  : `선택 카드 ${deleteModal.selectedCards.length}개`}
              </span>
            </div>

            {deleteModal.kind === 'checklist' ? (
              <div className="space-y-1 rounded-xl border border-red-200 bg-red-50 p-3 text-red-900">
                <div className="font-bold">대상 카드: [{deleteModal.card?.card_no}]</div>
                <div className="font-semibold">세부항목: {deleteModal.item?.title}</div>
                <p className="text-[11px] leading-relaxed">
                  선택한 세부항목 1개만 삭제됩니다. (삭제 후{' '}
                  <strong>보기/도구 &gt; 삭제 복구</strong>에서 되돌릴 수 있습니다.)
                </p>
              </div>
            ) : (
              <div className="space-y-1.5 rounded-xl border border-red-200 bg-red-50 p-3 text-red-900">
                <div className="font-bold">
                  선택된 카드 {deleteModal.selectedCards.length}개
                  {deleteModal.childCount > 0
                    ? ` (+ 연결된 하위카드 ${deleteModal.childCount}개)`
                    : ''}
                </div>
                <div className="max-h-28 space-y-0.5 overflow-y-auto rounded bg-white/80 px-2 py-1.5 text-[11px] text-slate-800">
                  {deleteModal.selectedCards.map((c) => (
                    <div key={c.id} className="truncate">
                      · [{c.card_no}] {c.description}
                    </div>
                  ))}
                </div>
                <p className="text-[11px] leading-relaxed">
                  선택한 카드 및 관련 세부항목 <strong>{deleteModal.checklistCount}건</strong>이
                  삭제됩니다. (<strong>보기/도구 &gt; 삭제 복구</strong>에서 되돌릴 수 있습니다.)
                </p>
              </div>
            )}

            {deleteModal.secondStepConfirmed && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 font-semibold text-amber-900">
                2차 확인입니다. 정말 삭제하시겠습니까? (실수 시 보기/도구 &gt; 삭제 복구에서
                되돌릴 수 있습니다)
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={deletingTarget}
                onClick={closeDeleteModal}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={deletingTarget}
                className="rounded-lg bg-red-600 px-4 py-1.5 font-bold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {deletingTarget
                  ? '삭제 중...'
                  : deleteModal.secondStepConfirmed
                  ? '2차 확인 · 삭제 실행'
                  : '경고 확인 · 2차 확인'}
              </button>
            </div>
          </form>
        </div>
      )}

      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-blue-600">B777 P2F SEC 44–45</div>
            <h1 className="text-lg font-bold">
              {activeAircraft} 전용 작업창{' '}
              <span className="text-sm font-normal text-slate-500">({cards.length}건)</span>
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {aircraftList.map((ac) => {
              const isActive = activeAircraft === ac;
              return (
                <button
                  key={ac}
                  type="button"
                  onClick={() => setActiveAircraft(ac)}
                  className={`rounded-lg px-3.5 py-2 text-sm font-bold transition ${
                    isActive
                      ? 'bg-blue-600 text-white shadow'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {ac} 창
                </button>
              );
            })}

            <div data-dropdown-root="true" className="relative">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg('');
                  setShowAircraftMenu((prev) => {
                    const next = !prev;
                    if (!next) setShowRenameAircraftBox(false);
                    return next;
                  });
                }}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100"
              >
                호기 관리 ▾
              </button>

              {showAircraftMenu && (
                <div className="absolute right-0 top-11 z-30 w-72 space-y-2 rounded-xl border border-slate-200 bg-white p-2.5 text-xs shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg('');
                      setRenameAircraftInput(activeAircraft);
                      setShowRenameAircraftBox((prev) => !prev);
                    }}
                    className="w-full rounded-lg px-2.5 py-2 text-left font-semibold text-slate-800 hover:bg-slate-100"
                  >
                    이름 변경 ({activeAircraft})
                  </button>

                  {showRenameAircraftBox && (
                    <form
                      onSubmit={handleRenameAircraft}
                      className="space-y-1.5 rounded-lg border border-blue-200 bg-blue-50/50 p-2"
                    >
                      <input
                        type="text"
                        autoFocus
                        value={renameAircraftInput}
                        onChange={(e) => setRenameAircraftInput(e.target.value)}
                        placeholder="새 호기 이름"
                        className="w-full rounded border border-blue-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                      />
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setShowRenameAircraftBox(false)}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-100"
                        >
                          취소
                        </button>
                        <button
                          type="submit"
                          disabled={renamingAircraft}
                          className="rounded bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          {renamingAircraft ? '변경 중...' : '저장'}
                        </button>
                      </div>
                    </form>
                  )}

                  <form
                    onSubmit={handleAddAircraft}
                    className="flex items-center gap-1.5 border-t border-slate-100 pt-2"
                  >
                    <input
                      type="text"
                      value={newAircraftName}
                      onChange={(e) => setNewAircraftName(e.target.value)}
                      placeholder="새 호기 (예: 3호기)"
                      className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="submit"
                      className="shrink-0 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-900"
                    >
                      + 호기 추가
                    </button>
                  </form>

                  {canDeleteActiveAircraft && (
                    <div className="border-t border-slate-100 pt-1.5">
                      <button
                        type="button"
                        disabled={deletingAircraft}
                        onClick={() => handleDeleteAircraft(activeAircraft)}
                        className="w-full rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-left font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                      >
                        {deletingAircraft ? '삭제 중...' : `${activeAircraft} 삭제`}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-3 p-4">
        {errorMsg && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {errorMsg}
          </div>
        )}

        {noticeMsg && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {noticeMsg}
          </div>
        )}

        <section className="grid grid-cols-2 gap-2 sm:grid-cols-7">
          <button
            type="button"
            onClick={() => {
              setStatusFilter('전체');
              setOnlyNdtFilter(false);
            }}
            className={`rounded-xl border px-3 py-2 text-left transition ${
              statusFilter === '전체' && !onlyNdtFilter
                ? 'border-slate-900 bg-slate-900 text-white shadow-sm'
                : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
            }`}
          >
            <div className="text-[11px] font-semibold opacity-75">전체 카드</div>
            <div className="text-base font-extrabold">{summaryStats.totalMain}건</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter((prev) => (prev === '작업착수전' ? '전체' : '작업착수전'));
              setOnlyNdtFilter(false);
            }}
            className={`rounded-xl border px-3 py-2 text-left transition ${
              statusFilter === '작업착수전'
                ? 'border-slate-700 bg-slate-700 text-white shadow-sm'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <div className="text-[11px] font-semibold opacity-80">작업착수전</div>
            <div className="text-base font-extrabold">{summaryStats.preStart}건</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter((prev) => (prev === '대기' ? '전체' : '대기'));
              setOnlyNdtFilter(false);
            }}
            className={`rounded-xl border px-3 py-2 text-left transition ${
              statusFilter === '대기'
                ? 'border-amber-500 bg-amber-500 text-white shadow-sm'
                : 'border-amber-200 bg-white text-amber-900 hover:bg-amber-50/70'
            }`}
          >
            <div className="text-[11px] font-semibold opacity-80">대기</div>
            <div className="text-base font-extrabold">{summaryStats.waiting}건</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter((prev) => (prev === '진행중' ? '전체' : '진행중'));
              setOnlyNdtFilter(false);
            }}
            className={`rounded-xl border px-3 py-2 text-left transition ${
              statusFilter === '진행중'
                ? 'border-blue-600 bg-blue-600 text-white shadow-sm'
                : 'border-blue-200 bg-white text-blue-900 hover:bg-blue-50/70'
            }`}
          >
            <div className="text-[11px] font-semibold opacity-80">진행중</div>
            <div className="text-base font-extrabold">{summaryStats.inProgress}건</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter((prev) => (prev === 'Hold' ? '전체' : 'Hold'));
              setOnlyNdtFilter(false);
            }}
            className={`rounded-xl border px-3 py-2 text-left transition ${
              statusFilter === 'Hold'
                ? 'border-rose-600 bg-rose-600 text-white shadow-sm'
                : 'border-rose-200 bg-white text-rose-900 hover:bg-rose-50/70'
            }`}
          >
            <div className="text-[11px] font-semibold opacity-80">Hold</div>
            <div className="text-base font-extrabold">{summaryStats.hold}건</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter((prev) =>
                prev === 'Card close 대기' ? '전체' : 'Card close 대기'
              );
              setOnlyNdtFilter(false);
            }}
            className={`rounded-xl border px-3 py-2 text-left transition ${
              statusFilter === 'Card close 대기'
                ? 'border-violet-600 bg-violet-600 text-white shadow-sm'
                : 'border-violet-200 bg-white text-violet-900 hover:bg-violet-50/70'
            }`}
          >
            <div className="text-[11px] font-semibold opacity-80">Close 대기</div>
            <div className="text-base font-extrabold">{summaryStats.closeWait}건</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter((prev) => (prev === 'Close' ? '전체' : 'Close'));
              setOnlyNdtFilter(false);
            }}
            className={`rounded-xl border px-3 py-2 text-left transition ${
              statusFilter === 'Close'
                ? 'border-emerald-600 bg-emerald-600 text-white shadow-sm'
                : 'border-emerald-200 bg-white text-emerald-900 hover:bg-emerald-50/70'
            }`}
          >
            <div className="text-[11px] font-semibold opacity-80">Close</div>
            <div className="text-base font-extrabold">{summaryStats.closed}건</div>
          </button>
        </section>

        <section className="space-y-3 rounded-xl bg-white p-3.5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={toggleCompactView}
                className={`hidden items-center rounded-lg border px-3 py-1.5 text-xs font-bold transition md:inline-flex ${
                  isCompactView
                    ? 'border-slate-800 bg-slate-800 text-white'
                    : 'border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
                }`}
              >
                {isCompactView ? '한눈에 보기 ON' : '상세 카드 보기'}
              </button>

              <button
                type="button"
                onClick={() => setOnlyNdtFilter((prev) => !prev)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                  onlyNdtFilter
                    ? 'border-amber-500 bg-amber-500 text-slate-950'
                    : 'border-amber-200 bg-amber-50/60 text-amber-900 hover:bg-amber-100/70'
                }`}
              >
                ⚠️ NDT ({summaryStats.ndtCount})
              </button>

              {hasAnyExpanded && (
                <button
                  type="button"
                  onClick={handleCollapseAll}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  모두 접기 ▲
                </button>
              )}

              <button
                type="button"
                onClick={handleExportDailyReportExcel}
                className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
              >
                일일보고서 엑셀
              </button>
            </div>

            <div data-dropdown-root="true" className="relative flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg('');
                  setShowNewCardForm((prev) => !prev);
                }}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                {showNewCardForm ? '카드 추가 닫기' : '+ 카드 추가'}
              </button>

              <button
                type="button"
                onClick={() => openCdfCreationModal('')}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
              >
                + CDF 생성
              </button>

              {selectedCardIds.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={openCopyToAircraftModal}
                    className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-100"
                  >
                    다른 호기로 ({selectedCardIds.length})
                  </button>

                  <button
                    type="button"
                    onClick={openSelectedCardsDeleteModal}
                    className="rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                  >
                    선택 삭제 ({selectedCardIds.length})
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setShowToolsMenu((prev) => !prev)}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
              >
                보기/도구 ▾
              </button>

              {showToolsMenu && (
                <div className="absolute right-0 top-9 z-30 w-56 space-y-1 rounded-xl border border-slate-200 bg-white p-1.5 text-xs shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setShowQuickBulkModal(true);
                    }}
                    className="w-full rounded-lg px-3 py-2 text-left font-semibold text-indigo-700 hover:bg-indigo-50"
                  >
                    카드 &amp; 공정 일괄등록
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      openGanttPopup();
                    }}
                    className="w-full rounded-lg px-3 py-2 text-left font-semibold text-sky-700 hover:bg-sky-50"
                  >
                    간트차트 팝업 보기
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setErrorMsg('');
                      setShowZoneModal(true);
                    }}
                    className="w-full rounded-lg px-3 py-2 text-left font-semibold text-slate-800 hover:bg-slate-100"
                  >
                    구역(Zone) 추가 ({cardZoneOptions.length})
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setErrorMsg('');
                      setShowAssigneeModal(true);
                    }}
                    className="w-full rounded-lg px-3 py-2 text-left font-semibold text-slate-800 hover:bg-slate-100"
                  >
                    담당자 관리 ({assigneeOptions.length})
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setShowTrashModal(true);
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left font-semibold text-slate-800 hover:bg-slate-100"
                  >
                    <span>삭제 복구</span>
                    {trashForActiveAircraft.length > 0 && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                        {trashForActiveAircraft.length}
                      </span>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>

          {showNewCardForm && (
            <form
              onSubmit={handleCreateNewCard}
              className="space-y-2.5 rounded-xl border border-blue-200 bg-blue-50/40 p-3 text-xs"
            >
              <div className="flex items-center justify-between">
                <span className="font-bold text-blue-900">
                  [{activeAircraft}] 새 작업카드 등록
                </span>
                <button
                  type="button"
                  onClick={() => setShowNewCardForm(false)}
                  className="text-slate-500 hover:text-slate-800"
                >
                  취소
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-6">
                <input
                  type="text"
                  autoFocus
                  value={newCardForm.card_no}
                  onChange={(e) => setNewCardForm((p) => ({ ...p, card_no: e.target.value }))}
                  placeholder="카드번호 (예: 761-44-01)"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 sm:col-span-2"
                />
                <input
                  type="text"
                  value={newCardForm.description}
                  onChange={(e) =>
                    setNewCardForm((p) => ({ ...p, description: e.target.value }))
                  }
                  placeholder="작업 내용"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 sm:col-span-4"
                />
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <select
                  value={newCardForm.zone}
                  onChange={(e) => setNewCardForm((p) => ({ ...p, zone: e.target.value }))}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5"
                >
                  {cardZoneOptions.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={newCardForm.sta}
                  onChange={(e) => setNewCardForm((p) => ({ ...p, sta: e.target.value }))}
                  placeholder="STA"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                />
                <input
                  type="text"
                  value={newCardForm.bl}
                  onChange={(e) => setNewCardForm((p) => ({ ...p, bl: e.target.value }))}
                  placeholder="BL"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                />
                <AssigneeSelect
                  resetKey={`newcard-${activeAircraft}`}
                  value={newCardForm.assignee}
                  onChange={(val) => setNewCardForm((p) => ({ ...p, assignee: val }))}
                  options={assigneeOptions}
                  className="rounded-lg py-1.5"
                />
                <button
                  type="submit"
                  disabled={creatingCard}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {creatingCard ? '등록 중...' : '등록'}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
            <select
              value={zoneFilter}
              onChange={(e) => setZoneFilter(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {filterZoneOptions.map((z) => (
                <option key={z} value={z}>
                  Zone: {z}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="전체">상태: 전체</option>
              {STATUS_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  상태: {st}
                </option>
              ))}
            </select>

            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="카드번호, STA, 작업, 담당자 검색"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm sm:col-span-2"
            />
          </div>

          {visibleSelectableCardIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-xs">
              <label className="inline-flex cursor-pointer items-center gap-2 font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={handleToggleSelectAllVisible}
                  className="h-3.5 w-3.5 rounded border-slate-300"
                />
                <span>표시된 카드 전체 선택 ({visibleSelectableCardIds.length}개)</span>
              </label>

              {selectedCardIds.length > 0 && (
                <div className="flex items-center gap-2">
                  <span className="font-bold text-blue-700">
                    {selectedCardIds.length}개 선택됨
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedCardIds([])}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                  >
                    선택 해제
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {loading ? (
          <div className="rounded-xl bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
            {activeAircraft} 데이터를 불러오는 중...
          </div>
        ) : filteredMainCards.length === 0 ? (
          <div className="rounded-xl bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
            {activeAircraft}에 표시할 작업카드가 없습니다.
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredMainCards.map((main) => {
              const kids = childrenByParent[main.id] || [];
              const expanded = isParentExpanded(main.id);
              const detailOpenForMain = openDetailCardId === main.id;

              const ownItems = getCardEffectiveItems(main.id);
              const groupCards = [main, ...kids];
              const groupItems = groupCards.flatMap((c) => getCardEffectiveItems(c.id));
              const groupDone = groupItems.filter((i) => i.is_done).length;
              const groupPct = calcProgressPct(groupDone, groupItems.length, main.status);
              const groupStage = getWorkStageLabel(groupDone, groupItems.length, main.status);

              const cardIsNdt = hasCardNdt(main, checklists, kids);
              const linkedCdfs = getLinkedCdfCards(main);
              const cdfLabels = linkedCdfs.map((c) => getCdfBadgeLabel(c)).filter(Boolean);
              const mainWaits = getCardWaitDates(main);
              const mainDateSummary = getStatusDateSummary(main, mainWaits);

              const subHoldCount = kids.filter((k) => k.status === 'Hold').length;
              const subCloseWaitCount = kids.filter(
                (k) => k.status === 'Card close 대기'
              ).length;

              const isCloseWaitMain = main.status === 'Card close 대기';
              const isHoldMain = main.status === 'Hold';
              const isClosedMain = main.status === 'Close';
              const isMainSelected = selectedCardIds.includes(main.id);

              return (
                <article
                  key={main.id}
                  className={`rounded-xl border shadow-sm transition ${
                    isMainSelected
                      ? 'border-blue-500 bg-blue-50/25 ring-2 ring-blue-300'
                      : isCloseWaitMain
                      ? 'border-violet-300 bg-violet-50/35'
                      : isHoldMain
                      ? 'border-rose-300 bg-rose-50/25'
                      : isClosedMain
                      ? 'border-slate-200 bg-slate-50/85'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  <div
                    onClick={() => setMobileSheetCardId(main.id)}
                    className={`cursor-pointer rounded-xl bg-[#202020] text-[#e6e6e4] md:hidden ${
                      isCompactView ? 'p-3' : 'p-3.5'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-extrabold text-white">
                            {main.card_no}
                          </span>
                          <span className="rounded-full bg-sky-900/70 px-2 py-0.5 text-[11px] font-bold text-sky-200">
                            {groupPct}%
                          </span>
                          {cardIsNdt && (
                            <span className="rounded border border-amber-400/50 bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                              ⚠️ NDT
                            </span>
                          )}
                          {cdfLabels.length > 0 && (
                            <span className="rounded border border-rose-400/50 bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                              CDF {cdfLabels.join(', ')}
                            </span>
                          )}
                        </div>
                        <div
                          className={`mt-0.5 text-xs text-neutral-300 ${
                            isCompactView ? 'line-clamp-1' : 'line-clamp-2'
                          }`}
                        >
                          {main.description}
                        </div>
                      </div>
                      <span className="shrink-0 text-xs font-bold text-neutral-400">›</span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-neutral-400">
                      <span className="truncate">
                        {main.status}
                        {subHoldCount > 0 ? ` · 하위Hold ${subHoldCount}` : ''}
                        {subCloseWaitCount > 0 ? ` · 하위Close대기 ${subCloseWaitCount}` : ''}
                        {main.zone ? ` · ${main.zone}` : ''}
                      </span>
                      <span className="shrink-0 font-semibold text-sky-300">
                        {groupDone}/{groupItems.length}
                      </span>
                    </div>

                    {!isCompactView && mainDateSummary && (
                      <div className="mt-1 truncate text-[10px] text-neutral-400">
                        {mainDateSummary}
                      </div>
                    )}

                    {!isCompactView && renderMobileChecklistBlock(main)}
                  </div>

                  <div className={`hidden md:block ${isCompactView ? 'p-3' : 'p-4'}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="checkbox"
                            checked={isMainSelected}
                            onChange={() => toggleSelectCard(main.id)}
                            aria-label={`${main.card_no} 선택`}
                            className="h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300"
                          />

                          {(kids.length > 0 || ownItems.length > 0) && (
                            <button
                              type="button"
                              onClick={() => toggleExpandParent(main.id)}
                              className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                            >
                              {expanded ? '▼' : '▶'}
                              {kids.length > 0 ? ` 하위 ${kids.length}` : ''}
                              {ownItems.length > 0
                                ? ` · 공정 ${ownItems.filter((i) => i.is_done).length}/${
                                    ownItems.length
                                  }`
                                : ''}
                            </button>
                          )}

                          <span className="text-base font-bold text-slate-900">
                            {main.card_no}
                          </span>

                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                              groupPct === 100
                                ? 'bg-emerald-100 text-emerald-800'
                                : groupPct > 0
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {groupPct}%
                          </span>

                          {subHoldCount > 0 && (
                            <span className="rounded border border-rose-300 bg-rose-100 px-1.5 py-0.5 text-[11px] font-bold text-rose-800">
                              하위 Hold {subHoldCount}
                            </span>
                          )}

                          {subCloseWaitCount > 0 && (
                            <span className="rounded border border-violet-300 bg-violet-100 px-1.5 py-0.5 text-[11px] font-bold text-violet-800">
                              하위 Close대기 {subCloseWaitCount}
                            </span>
                          )}

                          {cardIsNdt && (
                            <span className="rounded border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                              ⚠️ NDT
                            </span>
                          )}

                          {cdfLabels.length > 0 && (
                            <span className="rounded border border-rose-300 bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-800">
                              CDF ({cdfLabels.join(' ; ')})
                            </span>
                          )}

                          {main.next_ac_improve && (
                            <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                              차기호기개선
                            </span>
                          )}
                        </div>

                        <p className="mt-1 text-sm font-medium text-slate-800">
                          {main.description}
                        </p>

                        {!isCompactView && (
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span>{main.zone}</span>
                            {main.sta && <span>· STA {main.sta}</span>}
                            {main.bl && <span>· BL {main.bl}</span>}
                            {main.assignee && (
                              <span className="font-semibold text-slate-700">
                                · 담당 {main.assignee}
                              </span>
                            )}
                            {mainDateSummary && (
                              <span className="text-slate-600">· {mainDateSummary}</span>
                            )}
                          </div>
                        )}

                        {!isCompactView && (
                          <div className="mt-1 text-[11px] font-semibold text-slate-600">
                            {groupStage}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          value={main.status}
                          onChange={(e) => handleStatusChange(main, e.target.value)}
                          className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${getStatusBadgeStyle(
                            main.status
                          )}`}
                        >
                          {STATUS_OPTIONS.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={() => handleToggleDetailDrawer(main.id)}
                          className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                            detailOpenForMain
                              ? 'border-blue-600 bg-blue-600 text-white'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {detailOpenForMain ? '상세 닫기' : '상세'}
                        </button>

                        <div data-dropdown-root="true" className="relative">
                          <button
                            type="button"
                            onClick={() =>
                              setOpenMainMenuCardId((prev) => (prev === main.id ? null : main.id))
                            }
                            className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            추가/작업 ▾
                          </button>

                          {openMainMenuCardId === main.id && (
                            <div className="absolute right-0 top-9 z-30 w-44 space-y-1 rounded-xl border border-slate-200 bg-white p-1.5 text-xs shadow-xl">
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMainMenuCardId(null);
                                  handleToggleInlineChildForm(main);
                                }}
                                className="w-full rounded-lg px-2.5 py-1.5 text-left font-semibold text-slate-800 hover:bg-slate-100"
                              >
                                + 하위카드 추가
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMainMenuCardId(null);
                                  openCdfCreationModal(main.id);
                                }}
                                className="w-full rounded-lg px-2.5 py-1.5 text-left font-semibold text-rose-700 hover:bg-rose-50"
                              >
                                + CDF 추가
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMainMenuCardId(null);
                                  handleToggleInlineItemForm(main);
                                }}
                                className="w-full rounded-lg px-2.5 py-1.5 text-left font-semibold text-blue-700 hover:bg-blue-50"
                              >
                                + 항목 추가
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {detailOpenForMain && renderInlineDetailPanel(main)}

                    {addingChildParentId === main.id && (
                      <form
                        onSubmit={(e) => handleCreateInlineChildCard(e, main)}
                        className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs"
                      >
                        <div className="font-semibold text-slate-700">
                          [{main.card_no}] 하위 카드 추가
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-6">
                          <input
                            type="text"
                            autoFocus
                            value={inlineChildForm.card_no}
                            onChange={(e) =>
                              setInlineChildForm((p) => ({ ...p, card_no: e.target.value }))
                            }
                            placeholder="하위 카드 번호"
                            className="rounded border border-slate-300 bg-white px-2.5 py-1.5 sm:col-span-2"
                          />
                          <input
                            type="text"
                            value={inlineChildForm.description}
                            onChange={(e) =>
                              setInlineChildForm((p) => ({ ...p, description: e.target.value }))
                            }
                            placeholder="하위 작업 내용"
                            className="rounded border border-slate-300 bg-white px-2.5 py-1.5 sm:col-span-4"
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                          <select
                            value={inlineChildForm.zone}
                            onChange={(e) =>
                              setInlineChildForm((p) => ({ ...p, zone: e.target.value }))
                            }
                            className="rounded border border-slate-300 bg-white px-2 py-1.5"
                          >
                            {cardZoneOptions.map((z) => (
                              <option key={z} value={z}>
                                {z}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={inlineChildForm.sta}
                            onChange={(e) =>
                              setInlineChildForm((p) => ({ ...p, sta: e.target.value }))
                            }
                            placeholder="STA"
                            className="rounded border border-slate-300 bg-white px-2.5 py-1.5"
                          />
                          <input
                            type="text"
                            value={inlineChildForm.bl}
                            onChange={(e) =>
                              setInlineChildForm((p) => ({ ...p, bl: e.target.value }))
                            }
                            placeholder="BL"
                            className="rounded border border-slate-300 bg-white px-2.5 py-1.5"
                          />
                          <AssigneeSelect
                            resetKey={`child-${main.id}`}
                            value={inlineChildForm.assignee}
                            onChange={(val) =>
                              setInlineChildForm((p) => ({ ...p, assignee: val }))
                            }
                            options={assigneeOptions}
                            className="py-1.5"
                          />
                          <div className="flex gap-1.5">
                            <button
                              type="submit"
                              className="flex-1 rounded bg-slate-800 px-3 py-1.5 font-semibold text-white hover:bg-slate-900"
                            >
                              등록
                            </button>
                            <button
                              type="button"
                              onClick={() => setAddingChildParentId(null)}
                              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-slate-600 hover:bg-slate-100"
                            >
                              취소
                            </button>
                          </div>
                        </div>
                      </form>
                    )}

                    {addingItemCardId === main.id && (
                      <form
                        onSubmit={(e) => handleCreateInlineChecklistItem(e, main)}
                        className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50/60 p-2.5 text-xs"
                      >
                        <span className="font-semibold text-blue-900">
                          [{main.card_no}] 세부항목 추가:
                        </span>
                        <input
                          type="text"
                          autoFocus
                          value={inlineItemTitle}
                          onChange={(e) => setInlineItemTitle(e.target.value)}
                          placeholder="예: Opr 010 · 실런트 도포 및 패스너 체결"
                          className="min-w-[200px] flex-1 rounded border border-slate-300 bg-white px-2.5 py-1.5"
                        />
                        <input
                          type="text"
                          value={inlineItemCaution}
                          onChange={(e) => setInlineItemCaution(e.target.value)}
                          placeholder="주의사항 (선택)"
                          className="min-w-[140px] rounded border border-rose-200 bg-white px-2.5 py-1.5"
                        />
                        <button
                          type="submit"
                          className="rounded bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700"
                        >
                          추가
                        </button>
                        <button
                          type="button"
                          onClick={() => setAddingItemCardId(null)}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-slate-600 hover:bg-slate-100"
                        >
                          닫기
                        </button>
                      </form>
                    )}

                    {expanded && (
                      <div className="mt-3 space-y-2.5 border-t border-slate-100 pt-3">
                        {ownItems.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-xs font-semibold text-slate-600">
                              세부 체크리스트 ({ownItems.filter((i) => i.is_done).length}/
                              {ownItems.length})
                            </div>
                            {ownItems
                              .filter((it) => !resolveItemParentId(it))
                              .map((item) => renderChecklistRow(main, item, 0))}
                          </div>
                        )}

                        {kids.map((child) => {
                          const cItems = getCardEffectiveItems(child.id);
                          const cDone = cItems.filter((i) => i.is_done).length;
                          const cPct = calcProgressPct(cDone, cItems.length, child.status);
                          const cStage = getWorkStageLabel(cDone, cItems.length, child.status);
                          const childExpanded = isChildExpanded(child.id);
                          const detailOpenForChild = openDetailCardId === child.id;
                          const childIsCdf = isCdfCard(child);
                          const childIsNdt = hasCardNdt(child, checklists);
                          const isChildSelected = selectedCardIds.includes(child.id);
                          const childWaits = getCardWaitDates(child);
                          const childDateSummary = getStatusDateSummary(child, childWaits);

                          return (
                            <div
                              key={child.id}
                              className={`rounded-lg border p-3 ${
                                isChildSelected
                                  ? 'border-blue-500 bg-blue-50/40 ring-2 ring-blue-300'
                                  : childIsCdf
                                  ? 'border-rose-200 bg-rose-50/50'
                                  : 'border-slate-200 bg-slate-50/70'
                              }`}
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <input
                                      type="checkbox"
                                      checked={isChildSelected}
                                      onChange={() => toggleSelectCard(child.id)}
                                      aria-label={`${child.card_no} 선택`}
                                      className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-slate-300"
                                    />
                                    <span className="text-xs font-semibold text-slate-400">
                                      └
                                    </span>
                                    {childIsCdf && (
                                      <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                        CDF
                                      </span>
                                    )}
                                    {cItems.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => toggleExpandChild(child.id)}
                                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                                      >
                                        {childExpanded ? '▼' : '▶'} 공정 {cDone}/{cItems.length}
                                      </button>
                                    )}
                                    <span className="text-sm font-bold text-slate-900">
                                      {child.card_no}
                                    </span>
                                    <span
                                      className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                                        cPct === 100
                                          ? 'bg-emerald-100 text-emerald-800'
                                          : cPct > 0
                                          ? 'bg-blue-100 text-blue-800'
                                          : 'bg-slate-200 text-slate-600'
                                      }`}
                                    >
                                      {cPct}%
                                    </span>
                                    {childIsNdt && (
                                      <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                        ⚠️ NDT
                                      </span>
                                    )}
                                  </div>

                                  <p className="mt-1 pl-5 text-xs font-medium text-slate-800">
                                    {child.description}
                                  </p>
                                  <div className="mt-1 flex flex-wrap items-center gap-2 pl-5 text-[11px] text-slate-500">
                                    <span>{child.zone}</span>
                                    {child.sta && <span>· STA {child.sta}</span>}
                                    {child.bl && <span>· BL {child.bl}</span>}
                                    {child.assignee && (
                                      <span className="font-semibold text-slate-700">
                                        · 담당 {child.assignee}
                                      </span>
                                    )}
                                    {childDateSummary && <span>· {childDateSummary}</span>}
                                  </div>
                                  <div className="mt-0.5 pl-5 text-[11px] font-semibold text-slate-600">
                                    {cStage}
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5">
                                  <select
                                    value={child.status}
                                    onChange={(e) => handleStatusChange(child, e.target.value)}
                                    className={`rounded-lg border px-2 py-1 text-xs font-semibold ${getStatusBadgeStyle(
                                      child.status
                                    )}`}
                                  >
                                    {STATUS_OPTIONS.map((st) => (
                                      <option key={st} value={st}>
                                        {st}
                                      </option>
                                    ))}
                                  </select>

                                  <button
                                    type="button"
                                    onClick={() => handleToggleDetailDrawer(child.id)}
                                    className={`rounded-lg border px-2 py-1 text-xs font-semibold ${
                                      detailOpenForChild
                                        ? 'border-blue-600 bg-blue-600 text-white'
                                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                    }`}
                                  >
                                    {detailOpenForChild ? '상세 닫기' : '상세'}
                                  </button>

                                  <div data-dropdown-root="true" className="relative">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setOpenSubMenuCardId((prev) =>
                                          prev === child.id ? null : child.id
                                        )
                                      }
                                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                                    >
                                      추가/작업 ▾
                                    </button>

                                    {openSubMenuCardId === child.id && (
                                      <div className="absolute right-0 top-8 z-30 w-44 space-y-1 rounded-xl border border-slate-200 bg-white p-1.5 text-xs shadow-xl">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenSubMenuCardId(null);
                                            handleToggleInlineItemForm(child);
                                          }}
                                          className="w-full rounded-lg px-2.5 py-1.5 text-left font-semibold text-blue-700 hover:bg-blue-50"
                                        >
                                          + 항목 추가
                                        </button>
                                        {childIsCdf && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setOpenSubMenuCardId(null);
                                              handleToggleInlineChildForm(child);
                                            }}
                                            className="w-full rounded-lg px-2.5 py-1.5 text-left font-semibold text-rose-700 hover:bg-rose-50"
                                          >
                                            + R카드 추가
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </div>

                              {detailOpenForChild && renderInlineDetailPanel(child)}

                              {addingItemCardId === child.id && (
                                <form
                                  onSubmit={(e) => handleCreateInlineChecklistItem(e, child)}
                                  className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50/70 p-2 text-xs"
                                >
                                  <span className="font-semibold text-blue-900">
                                    [{child.card_no}] 세부항목 추가:
                                  </span>
                                  <input
                                    type="text"
                                    autoFocus
                                    value={inlineItemTitle}
                                    onChange={(e) => setInlineItemTitle(e.target.value)}
                                    placeholder="세부 작업 항목 입력"
                                    className="min-w-[180px] flex-1 rounded border border-slate-300 bg-white px-2.5 py-1"
                                  />
                                  <input
                                    type="text"
                                    value={inlineItemCaution}
                                    onChange={(e) => setInlineItemCaution(e.target.value)}
                                    placeholder="주의사항 (선택)"
                                    className="min-w-[130px] rounded border border-rose-200 bg-white px-2.5 py-1"
                                  />
                                  <button
                                    type="submit"
                                    className="rounded bg-blue-600 px-2.5 py-1 font-semibold text-white hover:bg-blue-700"
                                  >
                                    추가
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setAddingItemCardId(null)}
                                    className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-600 hover:bg-slate-100"
                                  >
                                    닫기
                                  </button>
                                </form>
                              )}

                              {childExpanded && cItems.length > 0 && (
                                <div className="mt-2.5 space-y-1.5 border-t border-slate-200 pt-2.5">
                                  {cItems
                                    .filter((it) => !resolveItemParentId(it))
                                    .map((item) => renderChecklistRow(child, item, 0))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
