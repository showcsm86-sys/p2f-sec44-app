import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
const HOLD_REASON_OPTIONS = ['자재 대기', '도면/엔지니어링', '장비/툴', '선행/간섭', '기타'];
const DELAY_TAG_OPTIONS = ['없음', ...HOLD_REASON_OPTIONS];
const DEFAULT_ZONES = ['Center Tank', 'Section 44', 'Section 45', 'Main Deck Cargo', 'Lower Lobe'];
const DEFAULT_ASSIGNEES = ['김반장', '이작업자', '박작업자'];

const MAX_LOCAL_BACKUPS = 10;
const MAX_TRASH_ITEMS = 30;

const STORAGE_AIRCRAFT_KEY = 'p2f_sec44_45_aircrafts_v1';
const STORAGE_ZONES_KEY = 'p2f_sec44_45_zones_v1';
const STORAGE_ASSIGNEES_KEY = 'p2f_sec44_45_assignees_v1';
const STORAGE_WAIT_DATES_KEY = 'p2f_sec44_45_wait_dates_v1';
const STORAGE_SUBCHECKLIST_PARENTS_KEY = 'p2f_sec44_45_subchecklist_parents_v1';
const STORAGE_BACKUP_KEY = 'p2f_sec44_45_backups_v1';
const STORAGE_DELETED_TRASH_KEY = 'p2f_sec44_45_deleted_trash_v1';

const EMPTY_NEW_CARD = {
  card_no: '',
  description: '',
  zone: DEFAULT_ZONES[0],
  sta: '',
  bl: '',
  assignee: '',
};

const EMPTY_CHILD = {
  card_no: '',
  description: '',
  zone: DEFAULT_ZONES[0],
  sta: '',
  bl: '',
  assignee: '',
};

function loadJson(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 무시
  }
}

function todayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeYmd(val) {
  if (!val) return '';
  const str = String(val).trim();
  const match = str.match(/(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const dt = new Date(str);
  if (Number.isNaN(dt.getTime())) return '';
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isSameCalendarDay(val, targetYmd) {
  if (!val || !targetYmd) return false;
  const raw = String(val).trim();
  if (raw.startsWith(targetYmd)) return true;
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return false;
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}` === targetYmd;
}

function shortDate(val) {
  const ymd = normalizeYmd(val);
  if (!ymd) return '';
  return ymd.slice(5);
}

function checkedDateTime(isoStr) {
  if (!isoStr) return '';
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return String(isoStr);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

function sortCardsByOrder(a, b) {
  const oa = Number(a.sort_order) || 0;
  const ob = Number(b.sort_order) || 0;
  if (oa !== ob) return oa - ob;
  return String(a.card_no || '').localeCompare(String(b.card_no || ''));
}

function isCdfCard(card) {
  if (!card) return false;
  const wbs = String(card.wbs || '');
  const no = String(card.card_no || '');
  return wbs.toUpperCase().startsWith('CDF') || /\bCDF\b/i.test(no) || /^CDF[-:]/i.test(no);
}

function getCdfBadgeLabel(card) {
  if (!card) return '';
  const no = String(card.card_no || '').trim();
  return no.replace(/^CDF[-:]?\s*/i, '') || no;
}

function hasNdtKeyword(text) {
  if (!text) return false;
  return /\b(NDT|UT|MT|PT|RT|ET|NDI)\b|비파괴/i.test(String(text));
}

function hasCardNdt(card, checklistsMap, kids = []) {
  if (!card) return false;
  if (
    hasNdtKeyword(card.card_no) ||
    hasNdtKeyword(card.description) ||
    hasNdtKeyword(card.note)
  ) {
    return true;
  }
  const own = checklistsMap?.[card.id] || [];
  if (own.some((it) => hasNdtKeyword(it.title) || hasNdtKeyword(it.caution))) {
    return true;
  }
  return kids.some((k) => hasCardNdt(k, checklistsMap, []));
}

function parseChecklistTitle(rawTitle = '') {
  const str = String(rawTitle || '').trim();
  const match = str.match(/^\[?Opr\.?\s*([A-Za-z0-9-]+)\]?\s*[·:-]?\s*(.*)$/i);
  if (match) {
    return {
      oprNo: match[1],
      body: (match[2] || '').trim() || str,
    };
  }
  return { oprNo: '', body: str };
}

function getChecklistHighlightStyle(text = '') {
  const s = String(text || '');
  if (/실런트|sealant|도포/i.test(s)) {
    return {
      badgeText: '실런트',
      badgeClass: 'bg-sky-100 text-sky-800',
      rowClass: 'border-slate-200 bg-white',
    };
  }
  if (/패스너|fastener|체결|토크|torque/i.test(s)) {
    return {
      badgeText: '패스너/체결',
      badgeClass: 'bg-indigo-100 text-indigo-800',
      rowClass: 'border-slate-200 bg-white',
    };
  }
  return {
    badgeText: '',
    badgeClass: '',
    rowClass: 'border-slate-200 bg-white',
  };
}

function calcProgressPct(doneCount, totalCount, status) {
  if (status === 'Close') return 100;
  if (!totalCount || totalCount <= 0) {
    if (status === 'Card close 대기') return 95;
    if (status === '진행중' || status === 'Hold' || status === '대기') return 30;
    return 0;
  }
  return Math.round((doneCount / totalCount) * 100);
}

function getWorkStageLabel(doneCount, totalCount, status) {
  if (status === 'Close') return '공정 완료 (Close)';
  if (status === 'Card close 대기') return '작업 완료 · Card close 대기';
  if (status === 'Hold') return '일시 중지 (Hold)';
  if (status === '대기') return '대기 중';
  if (totalCount > 0) {
    return `세부 공정 진행 (${doneCount}/${totalCount} 완료)`;
  }
  return status === '진행중' ? '작업 진행 중' : '착수 전';
}

function getStatusBadgeStyle(status) {
  switch (status) {
    case 'Close':
      return 'border-emerald-300 bg-emerald-100 text-emerald-900';
    case 'Card close 대기':
      return 'border-violet-300 bg-violet-100 text-violet-900';
    case 'Hold':
      return 'border-rose-300 bg-rose-100 text-rose-900';
    case '대기':
      return 'border-amber-300 bg-amber-100 text-amber-900';
    case '진행중':
      return 'border-blue-300 bg-blue-100 text-blue-900';
    default:
      return 'border-slate-300 bg-slate-100 text-slate-700';
  }
}

function addStatusHistory(card, nextStatus, meta = {}) {
  const prevHistory = Array.isArray(card?.status_history) ? card.status_history : [];
  const entry = {
    status: nextStatus,
    start: normalizeYmd(meta.date) || todayStr(),
    end: normalizeYmd(meta.date) || todayStr(),
    tag: meta.tag || '없음',
    reason: (meta.reason || '').trim(),
  };
  return [...prevHistory, entry];
}

function stripHoldFromHistory(history) {
  if (!Array.isArray(history)) return [];
  return history.filter((h) => h?.status !== 'Hold');
}

function syncLastHoldInHistory(history, startYmd, endYmd, tag, reason) {
  const list = Array.isArray(history) ? [...history] : [];
  let idx = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.status === 'Hold') {
      idx = i;
      break;
    }
  }
  const updatedEntry = {
    ...(idx >= 0 ? list[idx] : { status: 'Hold' }),
    status: 'Hold',
    start: startYmd || endYmd || todayStr(),
    end: endYmd || startYmd || todayStr(),
    tag: tag || HOLD_REASON_OPTIONS[0],
    reason: reason || '',
  };
  if (idx >= 0) {
    list[idx] = updatedEntry;
    return list;
  }
  return [...list, updatedEntry];
}

function getDelayPeriodSummary(startYmd, endYmd, status) {
  const s = normalizeYmd(startYmd);
  const e = normalizeYmd(endYmd);
  if (!s && !e) return status === 'Hold' ? 'Hold 진행 중' : '기록 없음';
  if (s && !e) return `${s} ~ 진행 중`;
  if (!s && e) return `~ ${e}`;
  return s === e ? s : `${s} ~ ${e}`;
}

function getDelayReasons(card) {
  const hist = Array.isArray(card?.status_history) ? card.status_history : [];
  return hist
    .filter((h) => h?.status === 'Hold' && (h.reason || (h.tag && h.tag !== '없음')))
    .map((h, idx) => ({
      id: `${h.start || 'hold'}-${idx}`,
      tag: h.tag || 'Hold',
      reason: h.reason || h.tag || '지연 사유 기록',
    }));
}

function getStatusDateSummary(card, waitDates = []) {
  const parts = [];
  if (card?.actual_start) parts.push(`착수 ${shortDate(card.actual_start)}`);
  if (Array.isArray(waitDates) && waitDates.length > 0) {
    parts.push(`대기 ${waitDates.length}일`);
  }
  if (card?.status === 'Hold' || card?.delay_start) {
    parts.push(
      `Hold ${getDelayPeriodSummary(
        card.delay_start || card.hold_start,
        card.delay_end,
        card.status
      )}`
    );
  }
  if (card?.close_date) parts.push(`종료 ${shortDate(card.close_date)}`);
  return parts.join(' · ');
}

function collectCardTree(allCards, rootIds) {
  const idSet = new Set(rootIds);
  let added = true;
  while (added) {
    added = false;
    for (const c of allCards) {
      if (c.parent_id && idSet.has(c.parent_id) && !idSet.has(c.id)) {
        idSet.add(c.id);
        added = true;
      }
    }
  }
  return allCards.filter((c) => idSet.has(c.id));
}

function splitBulkLine(line) {
  if (line.includes('\t')) {
    return line.split('\t').map((s) => s.trim());
  }
  if (line.includes('|')) {
    return line.split('|').map((s) => s.trim());
  }
  const matches = line.match(/(".*?"|[^",]+)(?=\s*,|\s*$)/g);
  if (!matches) return [line.trim()];
  return matches.map((s) => s.trim().replace(/^"|"$/g, ''));
}

function AssigneeSelect({ value, onChange, options, resetKey, className = '' }) {
  const [isCustomInput, setIsCustomInput] = useState(false);
  const [customDraft, setCustomDraft] = useState('');

  useEffect(() => {
    setIsCustomInput(false);
    setCustomDraft('');
  }, [resetKey]);

  const isLegacyCustom = Boolean(value && !options.includes(value));

  if (isCustomInput) {
    return (
      <div className={`flex items-center gap-1 ${className}`}>
        <input
          type="text"
          autoFocus
          value={customDraft}
          onChange={(e) => setCustomDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (customDraft.trim()) onChange(customDraft.trim());
              setIsCustomInput(false);
            } else if (e.key === 'Escape') {
              setIsCustomInput(false);
            }
          }}
          placeholder="담당자 이름"
          className="min-w-0 flex-1 rounded border border-blue-400 bg-white px-2 py-1 text-xs"
        />
        <button
          type="button"
          onClick={() => {
            if (customDraft.trim()) onChange(customDraft.trim());
            setIsCustomInput(false);
          }}
          className="shrink-0 rounded bg-blue-600 px-2 py-1 text-[11px] font-bold text-white"
        >
          확인
        </button>
        <button
          type="button"
          onClick={() => setIsCustomInput(false)}
          className="shrink-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px] text-slate-600"
        >
          취소
        </button>
      </div>
    );
  }

  return (
    <select
      value={value || ''}
      onChange={(e) => {
        const v = e.target.value;
        if (v === '__CUSTOM__') {
          setCustomDraft(value || '');
          setIsCustomInput(true);
        } else {
          onChange(v);
        }
      }}
      className={`w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs ${className}`}
    >
      <option value="">담당자 미지정</option>
      {isLegacyCustom && <option value={value}>{value}</option>}
      {options.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
      <option value="__CUSTOM__">+ 직접입력</option>
    </select>
  );
}

function GanttPopoutWindow({ aircraftNo, cards, checklists, zoneOptions }) {
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState('전체');
  const [zoneFilter, setZoneFilter] = useState('전체');
  const [showChildren, setShowChildren] = useState(true);

  const totalChecklistCount = useMemo(
    () => Object.values(checklists || {}).reduce((acc, arr) => acc + (arr?.length || 0), 0),
    [checklists]
  );

  const visibleCards = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return cards.filter((c) => {
      if (!showChildren && c.parent_id) return false;
      const okStatus = statusFilter === '전체' || c.status === statusFilter;
      const okZone = zoneFilter === '전체' || c.zone === zoneFilter;
      if (!okStatus || !okZone) return false;
      if (!q) return true;
      return [c.card_no, c.description, c.status, c.zone, c.assignee, c.sta]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [cards, checklists, searchText, statusFilter, zoneFilter, showChildren]);

  const timelineRange = useMemo(() => {
    const dates = [];
    for (const c of visibleCards) {
      for (const d of [c.actual_start, c.delay_start, c.delay_end, c.close_date]) {
        const ymd = normalizeYmd(d);
        if (ymd) dates.push(new Date(`${ymd}T00:00:00`).getTime());
      }
    }
    const todayMs = new Date(`${todayStr()}T00:00:00`).getTime();
    const minMs = dates.length > 0 ? Math.min(...dates, todayMs - 7 * 86400000) : todayMs - 7 * 86400000;
    const maxMs = dates.length > 0 ? Math.max(...dates, todayMs + 14 * 86400000) : todayMs + 14 * 86400000;
    const dayMs = 86400000;
    const totalDays = Math.max(14, Math.round((maxMs - minMs) / dayMs) + 1);
    return { minMs, totalDays, dayMs };
  }, [visibleCards]);

  const getBarStyle = (card) => {
    const startYmd = normalizeYmd(card.actual_start || card.delay_start);
    const endYmd = normalizeYmd(
      card.close_date ||
        (card.status === 'Close' ? card.updated_at : '') ||
        card.delay_end ||
        todayStr()
    );
    if (!startYmd) return null;

    const startMs = new Date(`${startYmd}T00:00:00`).getTime();
    const endMs = Math.max(startMs, new Date(`${endYmd}T00:00:00`).getTime());
    const leftPct = Math.max(
      0,
      Math.min(96, ((startMs - timelineRange.minMs) / (timelineRange.totalDays * timelineRange.dayMs)) * 100)
    );
    const widthPct = Math.max(
      4,
      Math.min(
        100 - leftPct,
        ((endMs - startMs + timelineRange.dayMs) / (timelineRange.totalDays * timelineRange.dayMs)) * 100
      )
    );

    const barColor =
      card.status === 'Close'
        ? 'bg-emerald-500'
        : card.status === 'Hold'
        ? 'bg-rose-500'
        : card.status === 'Card close 대기'
        ? 'bg-violet-500'
        : card.status === '대기'
        ? 'bg-amber-500'
        : 'bg-blue-600';

    return { left: `${leftPct}%`, width: `${widthPct}%`, barColor };
  };

  return (
    <div className="min-h-screen bg-slate-100 p-4 text-xs text-slate-900">
      <div className="mx-auto max-w-7xl space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h1 className="text-base font-bold">{aircraftNo} 간트차트 보기</h1>
            <div className="text-[11px] text-slate-500">
              구역({Math.max(0, (zoneOptions || []).length - 1)}개) · 표시 {visibleCards.length}/
              {cards.length}건 · 세부항목 {totalChecklistCount}건
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="카드번호, 작업명, 담당자, STA 검색"
              className="w-60 rounded border border-slate-300 px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
            >
              <option value="전체">상태: 전체</option>
              {STATUS_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
            <select
              value={zoneFilter}
              onChange={(e) => setZoneFilter(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
            >
              {(zoneOptions || ['전체']).map((z) => (
                <option key={z} value={z}>
                  Zone: {z}
                </option>
              ))}
            </select>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] font-semibold">
              <input
                type="checkbox"
                checked={showChildren}
                onChange={(e) => setShowChildren(e.target.checked)}
              />
              하위/CDF 포함
            </label>
            {(searchText || statusFilter !== '전체' || zoneFilter !== '전체' || !showChildren) && (
              <button
                type="button"
                onClick={() => {
                  setSearchText('');
                  setStatusFilter('전체');
                  setZoneFilter('전체');
                  setShowChildren(true);
                }}
                className="rounded border border-slate-300 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
              >
                초기화
              </button>
            )}
            <button
              type="button"
              onClick={() => window.close()}
              className="rounded border border-slate-300 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
            >
              창 닫기
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <div>
            기준 범위: {new Date(timelineRange.minMs).toISOString().slice(0, 10)} ~{' '}
            {new Date(timelineRange.minMs + (timelineRange.totalDays - 1) * timelineRange.dayMs)
              .toISOString()
              .slice(0, 10)}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-sm bg-blue-600" /> 진행중
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" /> 대기
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-sm bg-rose-500" /> Hold
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-sm bg-violet-500" /> Close대기
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Close
            </span>
          </div>
        </div>

        <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {visibleCards.length === 0 ? (
            <div className="py-8 text-center text-slate-400">
              검색 조건에 맞는 카드가 없습니다.
            </div>
          ) : (
            visibleCards.map((c) => {
              const items = checklists?.[c.id] || [];
              const done = items.filter((i) => i.is_done).length;
              const pct = calcProgressPct(done, items.length, c.status);
              const bar = getBarStyle(c);
              const isChild = Boolean(c.parent_id);

              return (
                <div
                  key={c.id}
                  className={`grid grid-cols-1 items-center gap-2 px-3 py-2 md:grid-cols-12 ${
                    isChild ? 'bg-slate-50/70' : 'bg-white'
                  }`}
                >
                  <div className="min-w-0 md:col-span-5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isChild && <span className="text-slate-400">└</span>}
                      {isCdfCard(c) && (
                        <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                          CDF
                        </span>
                      )}
                      <span className="font-bold text-slate-900">{c.card_no}</span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${getStatusBadgeStyle(
                          c.status
                        )}`}
                      >
                        {c.status}
                      </span>
                      <span className="text-[10px] font-semibold text-blue-700">{pct}%</span>
                    </div>
                    <div className="truncate text-[11px] text-slate-600">{c.description}</div>
                    <div className="text-[10px] text-slate-400">
                      {c.zone || '-'}
                      {c.assignee ? ` · ${c.assignee}` : ''} · 착수 {c.actual_start || '-'} · 종료{' '}
                      {c.close_date || '-'}
                    </div>
                  </div>

                  <div className="md:col-span-7">
                    <div className="relative h-6 w-full overflow-hidden rounded bg-slate-100">
                      {bar ? (
                        <div
                          style={{ left: bar.left, width: bar.width }}
                          title={`${c.card_no} (${c.status}) · 착수 ${c.actual_start || '-'} ~ 종료 ${
                            c.close_date || '-'
                          }`}
                          className={`absolute top-1 h-4 rounded ${bar.barColor} px-1.5 text-[10px] font-bold leading-4 text-white truncate`}
                        >
                          {c.card_no}
                        </div>
                      ) : (
                        <div className="flex h-full items-center px-2 text-[10px] text-slate-400">
                          착수일 미입력 (작업착수전/대기)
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
  );
}


export default function App() {
  const isGanttWindow = useMemo(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('view') === 'gantt';
    } catch {
      return false;
    }
  }, []);

  const [aircraftList, setAircraftList] = useState(() =>
    loadJson(STORAGE_AIRCRAFT_KEY, DEFAULT_AIRCRAFTS)
  );
  const [activeAircraft, setActiveAircraft] = useState(() => {
    const list = loadJson(STORAGE_AIRCRAFT_KEY, DEFAULT_AIRCRAFTS);
    return list[0] || DEFAULT_AIRCRAFTS[0];
  });

  const [savedZones, setSavedZones] = useState(() => loadJson(STORAGE_ZONES_KEY, DEFAULT_ZONES));
  const [assigneeOptions, setAssigneeOptions] = useState(() =>
    loadJson(STORAGE_ASSIGNEES_KEY, DEFAULT_ASSIGNEES)
  );

  const [localWaitDatesMap, setLocalWaitDatesMap] = useState(() =>
    loadJson(STORAGE_WAIT_DATES_KEY, {})
  );
  const [subChecklistParentMap, setSubChecklistParentMap] = useState(() =>
    loadJson(STORAGE_SUBCHECKLIST_PARENTS_KEY, {})
  );
  const [backups, setBackups] = useState(() => loadJson(STORAGE_BACKUP_KEY, []));
  const [deletedTrash, setDeletedTrash] = useState(() =>
    loadJson(STORAGE_DELETED_TRASH_KEY, [])
  );

  const [cards, setCards] = useState([]);
  const [checklists, setChecklists] = useState({});
  const [loading, setLoading] = useState(false);
  const workspaceReqSeqRef = React.useRef(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  const [zoneFilter, setZoneFilter] = useState('전체');
  const [statusFilter, setStatusFilter] = useState('전체');
  const [onlyNdtFilter, setOnlyNdtFilter] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isCompactView, setIsCompactView] = useState(false);

  const [selectedCardIds, setSelectedCardIds] = useState([]);
  const [expandedParentIds, setExpandedParentIds] = useState({});
  const [expandedChildIds, setExpandedChildIds] = useState({});
  const [expandedChecklistParentIds, setExpandedChecklistParentIds] = useState({});
  const [mobileOpenChecklistIds, setMobileOpenChecklistIds] = useState({});

  const [openDetailCardId, setOpenDetailCardId] = useState(null);
  const [mobileSheetCardId, setMobileSheetCardId] = useState(null);

  const [showNewCardForm, setShowNewCardForm] = useState(false);
  const [newCardForm, setNewCardForm] = useState(EMPTY_NEW_CARD);
  const [creatingCard, setCreatingCard] = useState(false);

  const [addingChildParentId, setAddingChildParentId] = useState(null);
  const [inlineChildForm, setInlineChildForm] = useState(EMPTY_CHILD);

  const [addingItemCardId, setAddingItemCardId] = useState(null);
  const [inlineItemTitle, setInlineItemTitle] = useState('');
  const [inlineItemCaution, setInlineItemCaution] = useState('');

  const [addingSubItemParentId, setAddingSubItemParentId] = useState(null);
  const [subItemTitleInput, setSubItemTitleInput] = useState('');
  const [subItemCautionInput, setSubItemCautionInput] = useState('');

  const [inlineConfirmState, setInlineConfirmState] = useState({
    itemId: null,
    mode: 'complete',
    card: null,
    item: null,
  });
  const [togglingChecklist, setTogglingChecklist] = useState(false);

  const [editForm, setEditForm] = useState({
    card_no: '',
    description: '',
    assignee: '',
    zone: DEFAULT_ZONES[0],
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
  const [restoringId, setRestoringId] = useState(null);

  const [showAircraftMenu, setShowAircraftMenu] = useState(false);
  const [showRenameAircraftBox, setShowRenameAircraftBox] = useState(false);
  const [renameAircraftInput, setRenameAircraftInput] = useState('');
  const [renamingAircraft, setRenamingAircraft] = useState(false);
  const [newAircraftName, setNewAircraftName] = useState('');
  const [deletingAircraft, setDeletingAircraft] = useState(false);

  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [showQuickBulkModal, setShowQuickBulkModal] = useState(false);
  const [quickBulkText, setQuickBulkText] = useState('');
  const [quickBulkSubmitting, setQuickBulkSubmitting] = useState(false);

  const [showCdfModal, setShowCdfModal] = useState(false);
  const [cdfParentId, setCdfParentId] = useState('');
  const [cdfNoInput, setCdfNoInput] = useState('');
  const [cdfDescInput, setCdfDescInput] = useState('');
  const [cdfAssigneeInput, setCdfAssigneeInput] = useState('');
  const [creatingCdf, setCreatingCdf] = useState(false);

  const [showZoneModal, setShowZoneModal] = useState(false);
  const [newZoneInput, setNewZoneInput] = useState('');

  const [showAssigneeModal, setShowAssigneeModal] = useState(false);
  const [newAssigneeInput, setNewAssigneeInput] = useState('');

  const [showTrashModal, setShowTrashModal] = useState(false);

  const [showCopyAircraftModal, setShowCopyAircraftModal] = useState(false);
  const [targetCopyAircraft, setTargetCopyAircraft] = useState('');
  const [copyingToAircraft, setCopyingToAircraft] = useState(false);

  const [openMainMenuCardId, setOpenMainMenuCardId] = useState(null);
  const [openSubMenuCardId, setOpenSubMenuCardId] = useState(null);

  const cardZoneOptions = useMemo(() => {
    const fromCards = cards.map((c) => c.zone).filter(Boolean);
    return Array.from(new Set([...savedZones, ...fromCards]));
  }, [savedZones, cards]);

  const filterZoneOptions = useMemo(() => ['전체', ...cardZoneOptions], [cardZoneOptions]);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (!(e.target instanceof Element)) return;
      if (e.target.closest('[data-dropdown-root="true"]')) return;
      setShowAircraftMenu(false);
      setShowToolsMenu(false);
      setOpenMainMenuCardId(null);
      setOpenSubMenuCardId(null);
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const persistLocalWaitDates = useCallback((cardId, dateList) => {
    const normalized = Array.from(
      new Set((Array.isArray(dateList) ? dateList : []).map(normalizeYmd).filter(Boolean))
    ).sort();

    setLocalWaitDatesMap((prev) => {
      const next = { ...prev, [cardId]: normalized };
      saveJson(STORAGE_WAIT_DATES_KEY, next);
      return next;
    });

    return normalized;
  }, []);

  const extractWaitDates = useCallback(
    (card, waitMapOverride = null) => {
      if (!card) return [];
      const activeMap = waitMapOverride || localWaitDatesMap;
      if (card.id && Object.prototype.hasOwnProperty.call(activeMap, card.id)) {
        return Array.from(
          new Set((activeMap[card.id] || []).map(normalizeYmd).filter(Boolean))
        ).sort();
      }
      if (Array.isArray(card.wait_dates) && card.wait_dates.length > 0) {
        return Array.from(new Set(card.wait_dates.map(normalizeYmd).filter(Boolean))).sort();
      }
      const hist = Array.isArray(card.status_history) ? card.status_history : [];
      return Array.from(
        new Set(
          hist
            .filter((h) => h?.status === '대기')
            .map((h) => normalizeYmd(h.start || h.end))
            .filter(Boolean)
        )
      ).sort();
    },
    [localWaitDatesMap]
  );

  const getCardWaitDates = useCallback(
    (card) => extractWaitDates(card, localWaitDatesMap),
    [extractWaitDates, localWaitDatesMap]
  );

  const getCardEffectiveItems = useCallback((cardId) => checklists[cardId] || [], [checklists]);

  const resolveItemParentId = useCallback(
    (item) => {
      if (!item) return null;
      return item.parent_item_id || subChecklistParentMap[item.id] || null;
    },
    [subChecklistParentMap]
  );

  const writeLog = useCallback(
    async ({ cardId = null, cardNo = '', actionType = 'STATUS', detail = '', actor = '현장작업자' }) => {
      try {
        await supabase.from('activity_logs').insert([
          {
            aircraft_no: activeAircraft,
            card_id: cardId,
            card_no: cardNo,
            action_type: actionType,
            detail,
            actor,
          },
        ]);
      } catch {
        // 무시
      }
    },
    [activeAircraft]
  );

  const pushDeletedSnapshot = useCallback((snapshot) => {
    setDeletedTrash((prev) => {
      const next = [snapshot, ...prev].slice(0, MAX_TRASH_ITEMS);
      saveJson(STORAGE_DELETED_TRASH_KEY, next);
      return next;
    });
  }, []);

  const syncParentMainCardAutoStatus = useCallback(
    async (parentId, checklistsMap, currentCardsList, nowIso = new Date().toISOString()) => {
      if (!parentId) return '';
      const parentCard = currentCardsList.find((c) => c.id === parentId);
      if (!parentCard || parentCard.parent_id) return '';
      if (parentCard.status === 'Close' || parentCard.status === 'Hold') return '';

      const kids = currentCardsList.filter((c) => c.parent_id === parentId);
      const allGroupItems = [parentCard, ...kids].flatMap((c) => checklistsMap?.[c.id] || []);
      if (allGroupItems.length === 0) return '';
      const allDone = allGroupItems.every((it) => !!it.is_done);

      if (allDone && parentCard.status !== 'Card close 대기') {
        const today = todayStr();
        const payload = {
          status: 'Card close 대기',
          actual_start: parentCard.actual_start || today,
          status_history: addStatusHistory(parentCard, 'Card close 대기', {
            date: today,
            reason: '그룹 세부 체크리스트 100% 완료 자동 전환',
          }),
          updated_at: nowIso,
        };
        const { error } = await supabase.from('job_cards').update(payload).eq('id', parentCard.id);
        if (!error) {
          setCards((prev) => prev.map((c) => (c.id === parentCard.id ? { ...c, ...payload } : c)));
          return ` · 상위 '${parentCard.card_no}' → 'Card close 대기' 자동 전환`;
        }
      } else if (!allDone && parentCard.status === 'Card close 대기') {
        const today = todayStr();
        const payload = {
          status: '진행중',
          status_history: addStatusHistory(parentCard, '진행중', {
            date: today,
            reason: '세부 체크리스트 미완료 항목 발생',
          }),
          updated_at: nowIso,
        };
        const { error } = await supabase.from('job_cards').update(payload).eq('id', parentCard.id);
        if (!error) {
          setCards((prev) => prev.map((c) => (c.id === parentCard.id ? { ...c, ...payload } : c)));
          return ` · 상위 '${parentCard.card_no}' → '진행중' 복귀`;
        }
      }
      return '';
    },
    []
  );

  const handleExportDailyReportExcel = () => {
    const datePrefix = todayStr();
    const rows = cards.map((c) => {
      const items = getCardEffectiveItems(c.id);
      const done = items.filter((i) => i.is_done).length;
      const todayDone = items.filter(
        (i) => i.is_done && isSameCalendarDay(i.completed_at, datePrefix)
      ).length;
      return {
        보고일: datePrefix,
        호기: activeAircraft,
        구분: c.parent_id ? (isCdfCard(c) ? 'CDF' : '하위') : '마스터',
        카드번호: c.card_no,
        Zone: c.zone || '',
        STA: c.sta || '',
        BL: c.bl || '',
        상태: c.status,
        공정률: `${calcProgressPct(done, items.length, c.status)}%`,
        당일완료항목: todayDone,
        담당자: c.assignee || '',
        착수일: c.actual_start || '',
        종료일: c.close_date || '',
        작업내용: c.description || '',
      };
    });

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '일일업무보고서');
    XLSX.writeFile(wb, `${datePrefix}_${activeAircraft}_일일업무보고서.xlsx`);
    setNoticeMsg(`[${activeAircraft}] 일일업무보고서 엑셀을 다운로드했습니다.`);
  };

  const toggleCompactView = () => setIsCompactView((prev) => !prev);
  const isParentExpanded = (id) => !!expandedParentIds[id];
  const toggleExpandParent = (id) => setExpandedParentIds((prev) => ({ ...prev, [id]: !prev[id] }));
  const isChildExpanded = (id) => !!expandedChildIds[id];
  const toggleExpandChild = (id) => setExpandedChildIds((prev) => ({ ...prev, [id]: !prev[id] }));
  const isMobileChecklistOpen = (id) => !!mobileOpenChecklistIds[id];
  const toggleMobileChecklistOpen = (id) =>
    setMobileOpenChecklistIds((prev) => ({ ...prev, [id]: !prev[id] }));
  const handleToggleDetailDrawer = (cardId) =>
    setOpenDetailCardId((prev) => (prev === cardId ? null : cardId));

  const handleCollapseAll = () => {
    setExpandedParentIds({});
    setExpandedChildIds({});
    setExpandedChecklistParentIds({});
    setInlineConfirmState({ itemId: null, mode: 'complete', card: null, item: null });
    setOpenDetailCardId(null);
    setMobileSheetCardId(null);
  };

  const toggleSelectCard = (cardId) => {
    setSelectedCardIds((prev) =>
      prev.includes(cardId) ? prev.filter((id) => id !== cardId) : [...prev, cardId]
    );
  };

  const openGanttPopup = () => {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('view', 'gantt');
    url.searchParams.set('aircraft', activeAircraft);
    window.open(url.toString(), '_blank', 'noopener,noreferrer,width=1280,height=800');
  } catch {
    setErrorMsg('간트차트 팝업을 열 수 없습니다.');
  }
};


  const handleAddZone = (e) => {
    e.preventDefault();
    const clean = newZoneInput.trim();
    if (!clean) return;
    const next = Array.from(new Set([...savedZones, clean]));
    setSavedZones(next);
    saveJson(STORAGE_ZONES_KEY, next);
    setNewZoneInput('');
    setNoticeMsg(`구역 '${clean}'이 추가되었습니다.`);
  };

  const handleAddAssignee = (e) => {
    e.preventDefault();
    const clean = newAssigneeInput.trim();
    if (!clean) return;
    const next = Array.from(new Set([...assigneeOptions, clean]));
    setAssigneeOptions(next);
    saveJson(STORAGE_ASSIGNEES_KEY, next);
    setNewAssigneeInput('');
    setNoticeMsg(`담당자 '${clean}'가 추가되었습니다.`);
  };

  const handleDeleteAssignee = (targetName) => {
    const next = assigneeOptions.filter((n) => n !== targetName);
    setAssigneeOptions(next);
    saveJson(STORAGE_ASSIGNEES_KEY, next);
  };

  const openCopyToAircraftModal = () => {
    const candidates = aircraftList.filter((ac) => ac !== activeAircraft);
    if (candidates.length === 0) {
      setErrorMsg('복사할 다른 호기 작업창이 없습니다. 먼저 호기를 추가해 주세요.');
      return;
    }
    setTargetCopyAircraft(candidates[0]);
    setShowCopyAircraftModal(true);
  };

  const handleCopySelectedCardsToAircraft = async (e) => {
    e.preventDefault();
    if (copyingToAircraft || !targetCopyAircraft || selectedCardIds.length === 0) return;
    setCopyingToAircraft(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const treeCards = collectCardTree(cards, selectedCardIds);
      const parents = treeCards.filter((c) => !c.parent_id).sort(sortCardsByOrder);
      const children = treeCards.filter((c) => !!c.parent_id).sort(sortCardsByOrder);

      const { data: existingDestCards, error: destErr } = await supabase
        .from('job_cards')
        .select('id, card_no, sort_order')
        .eq('aircraft_no', targetCopyAircraft);
      if (destErr) throw destErr;

      let orderSeq = Math.max(0, ...(existingDestCards || []).map((c) => Number(c.sort_order) || 0));
      const oldToNewCardId = new Map();

      for (const p of parents) {
        orderSeq += 1;
        const {
          id: oldId,
          created_at: _c,
          updated_at: _u,
          parent_id: _p,
          status: _s,
          actual_start: _as,
          close_date: _cd,
          delay_start: _ds,
          delay_end: _de,
          hold_start: _hs,
          delay_tag: _dt,
          delay_sub: _dsub,
          status_history: _sh,
          ...rest
        } = p;

        const { data: insP, error: pErr } = await supabase
          .from('job_cards')
          .insert([
            {
              ...rest,
              aircraft_no: targetCopyAircraft,
              parent_id: null,
              status: '작업착수전',
              actual_start: null,
              close_date: null,
              delay_start: null,
              delay_end: null,
              hold_start: null,
              delay_tag: '없음',
              delay_sub: '해당없음',
              status_history: [],
              sort_order: orderSeq,
            },
          ])
          .select()
          .single();
        if (pErr) throw pErr;
        oldToNewCardId.set(oldId, insP.id);
      }

      for (const ch of children) {
        orderSeq += 1;
        const {
          id: oldId,
          created_at: _c,
          updated_at: _u,
          parent_id: oldParentId,
          status: _s,
          actual_start: _as,
          close_date: _cd,
          delay_start: _ds,
          delay_end: _de,
          hold_start: _hs,
          delay_tag: _dt,
          delay_sub: _dsub,
          status_history: _sh,
          ...rest
        } = ch;

        const { data: insC, error: cErr } = await supabase
          .from('job_cards')
          .insert([
            {
              ...rest,
              aircraft_no: targetCopyAircraft,
              parent_id: oldToNewCardId.get(oldParentId) || null,
              status: '작업착수전',
              actual_start: null,
              close_date: null,
              delay_start: null,
              delay_end: null,
              hold_start: null,
              delay_tag: '없음',
              delay_sub: '해당없음',
              status_history: [],
              sort_order: orderSeq,
            },
          ])
          .select()
          .single();
        if (cErr) throw cErr;
        oldToNewCardId.set(oldId, insC.id);
      }

      const oldToNewItemId = new Map();
      const itemsToCopy = treeCards.flatMap((c) =>
        (checklists[c.id] || []).map((it) => ({ ...it, _newCardId: oldToNewCardId.get(c.id) }))
      );
      const topItems = itemsToCopy.filter((it) => !resolveItemParentId(it) && it._newCardId);
      const nestedItems = itemsToCopy.filter((it) => !!resolveItemParentId(it) && it._newCardId);

      for (const it of topItems) {
        const { data: insIt, error: itErr } = await supabase
          .from('card_checklist_items')
          .insert([
            {
              card_id: it._newCardId,
              title: it.title,
              caution: it.caution || null,
              is_done: false,
              completed_by: null,
              completed_at: null,
              sort_order: it.sort_order || 1,
            },
          ])
          .select()
          .single();
        if (itErr) throw itErr;
        oldToNewItemId.set(it.id, insIt.id);
      }

      for (const subIt of nestedItems) {
        const oldParentItemId = resolveItemParentId(subIt);
        const mappedParentItemId = oldToNewItemId.get(oldParentItemId) || null;
        const { data: insSub, error: subErr } = await supabase
          .from('card_checklist_items')
          .insert([
            {
              card_id: subIt._newCardId,
              title: subIt.title,
              caution: subIt.caution || null,
              parent_item_id: mappedParentItemId,
              is_done: false,
              completed_by: null,
              completed_at: null,
              sort_order: subIt.sort_order || 1,
            },
          ])
          .select()
          .single();
        if (!subErr && insSub) oldToNewItemId.set(subIt.id, insSub.id);
      }

      await writeLog({
        cardNo: 'COPY-AIRCRAFT',
        actionType: 'STATUS',
        detail: `${activeAircraft} → ${targetCopyAircraft} 카드 ${treeCards.length}건 복사`,
      });

      setShowCopyAircraftModal(false);
      setSelectedCardIds([]);
      setNoticeMsg(
        `${activeAircraft}에서 ${targetCopyAircraft}(으)로 카드 ${treeCards.length}개가 복사되었습니다.`
      );
    } catch (err) {
      setErrorMsg(err.message || '다른 호기로 복사 중 오류가 발생했습니다.');
    } finally {
      setCopyingToAircraft(false);
    }
  };

  const openSelectedCardsDeleteModal = () => {
    const chosenCards = cards.filter((c) => selectedCardIds.includes(c.id));
    if (chosenCards.length === 0) return;
    const allTree = collectCardTree(
      cards,
      chosenCards.map((c) => c.id)
    );
    const chosenSet = new Set(chosenCards.map((c) => c.id));
    const extraChildCount = allTree.filter((c) => !chosenSet.has(c.id)).length;
    const totalChecklistCount = allTree.reduce((sum, c) => sum + (checklists[c.id]?.length || 0), 0);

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
  const reqSeq = ++workspaceReqSeqRef.current;
  setLoading(true);
  setErrorMsg('');
  setExpandedParentIds({});
  setExpandedChildIds({});
  setExpandedChecklistParentIds({});
  setInlineConfirmState({ itemId: null, mode: 'complete', card: null, item: null });

  try {
    const { data: allAircraftRows } = await supabase.from('job_cards').select('aircraft_no');
    if (reqSeq !== workspaceReqSeqRef.current) return;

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
    if (reqSeq !== workspaceReqSeqRef.current) return;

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
      if (reqSeq !== workspaceReqSeqRef.current) return;

      const grouped = {};
      const dbParentMap = {};
      for (const item of itemRows || []) {
        if (!grouped[item.card_id]) grouped[item.card_id] = [];
        grouped[item.card_id].push(item);
        if (item.parent_item_id) dbParentMap[item.id] = item.parent_item_id;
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
    if (reqSeq !== workspaceReqSeqRef.current) return;
    setErrorMsg(err.message || '데이터를 불러오는 중 오류가 발생했습니다.');
  } finally {
    if (reqSeq === workspaceReqSeqRef.current) {
      setLoading(false);
    }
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

        const snapshotItems = idsToDelete.flatMap((id) =>
          (checklists[id] || []).map((it) => ({
            ...it,
            _resolvedParentItemId: resolveItemParentId(it),
          }))
        );

        const parentCardNoMap = {};
        for (const c of allToDelete) {
          if (c.parent_id) {
            const pRec = cards.find((p) => p.id === c.parent_id);
            if (pRec?.card_no) parentCardNoMap[c.id] = pRec.card_no;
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
            .in('id', childOnlyToDelete.map((c) => c.id))
            .eq('aircraft_no', activeAircraft);
          if (chErr) throw chErr;
        }
        if (mainOnlyToDelete.length > 0) {
          const { error: mnErr } = await supabase
            .from('job_cards')
            .delete()
            .in('id', mainOnlyToDelete.map((c) => c.id))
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
        const remainingCards = cards.filter((c) => !removedSet.has(c.id));
        setCards(remainingCards);
        setSelectedCardIds((prev) => prev.filter((id) => !removedSet.has(id)));
        setChecklists((prev) => {
          const next = { ...prev };
          for (const id of idsToDelete) delete next[id];
          return next;
        });

        if (removedSet.has(openDetailCardId)) setOpenDetailCardId(null);
        if (removedSet.has(mobileSheetCardId)) setMobileSheetCardId(null);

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
          item: { ...targetItem, _resolvedParentItemId: resolveItemParentId(targetItem) },
        });

        const nextItems = (checklists[targetCard.id] || []).filter(
          (i) => i.id !== targetItem.id && resolveItemParentId(i) !== targetItem.id
        );
        const nextChecklistsMap = { ...checklists, [targetCard.id]: nextItems };
        setChecklists(nextChecklistsMap);

        await syncParentMainCardAutoStatus(
          targetCard.parent_id || targetCard.id,
          nextChecklistsMap,
          cards
        );

        setNoticeMsg(
          `[${targetCard.card_no}] 세부항목 '${targetItem.title}'이 삭제되었습니다.`
        );
        closeDeleteModal();
      }
    } catch (err) {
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

        for (const p of oldCards.filter((c) => !c.parent_id)) {
          const { id: oldId, created_at: _c, updated_at: _u, ...payload } = p;
          const { data: insertedP, error: pErr } = await supabase
            .from('job_cards')
            .insert([{ ...payload, aircraft_no: targetAc, parent_id: null }])
            .select()
            .single();
          if (pErr) throw pErr;
          oldToNewCardId.set(oldId, insertedP.id);
        }

        for (const ch of oldCards.filter((c) => !!c.parent_id)) {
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
          const resolvedParentId = oldToNewCardId.get(oldParentId) || existingParentInAc?.id || null;
          const { data: insertedC, error: cErr } = await supabase
            .from('job_cards')
            .insert([{ ...payload, aircraft_no: targetAc, parent_id: resolvedParentId }])
            .select()
            .single();
          if (cErr) throw cErr;
          oldToNewCardId.set(oldId, insertedC.id);
        }

        const oldToNewItemId = new Map();
        for (const it of oldItems.filter(
          (i) => !(i._resolvedParentItemId || i.parent_item_id) && oldToNewCardId.get(i.card_id)
        )) {
          const { id: oldItId, created_at: _c, _resolvedParentItemId: _r, parent_item_id: _p, ...rest } = it;
          const { data: insIt, error: itErr } = await supabase
            .from('card_checklist_items')
            .insert([{ ...rest, card_id: oldToNewCardId.get(it.card_id) }])
            .select()
            .single();
          if (itErr) throw itErr;
          oldToNewItemId.set(oldItId, insIt.id);
        }

        for (const sub of oldItems.filter(
          (i) => !!(i._resolvedParentItemId || i.parent_item_id) && oldToNewCardId.get(i.card_id)
        )) {
          const mappedParentItId =
            oldToNewItemId.get(sub._resolvedParentItemId || sub.parent_item_id) || null;
          const { id: oldSubId, created_at: _c, _resolvedParentItemId: _r, parent_item_id: _p, ...rest } = sub;
          const { data: insSub, error: subErr } = await supabase
            .from('card_checklist_items')
            .insert([
              {
                ...rest,
                card_id: oldToNewCardId.get(sub.card_id),
                ...(mappedParentItId ? { parent_item_id: mappedParentItId } : {}),
              },
            ])
            .select()
            .single();
          if (!subErr && insSub) oldToNewItemId.set(oldSubId, insSub.id);
        }
      } else if (entry.kind === 'checklist') {
        const targetCard =
          currentAcCards.find((c) => c.id === entry.card_id) ||
          currentAcCards.find(
            (c) =>
              String(c.card_no || '').trim().toUpperCase() ===
              String(entry.card_no || '').trim().toUpperCase()
          );
        if (!targetCard) throw new Error(`대상 카드 [${entry.card_no}]를 찾을 수 없습니다.`);
        const { id: _o, created_at: _c, _resolvedParentItemId: _r, ...payload } = entry.item;
        const { error: insErr } = await supabase
          .from('card_checklist_items')
          .insert([{ ...payload, card_id: targetCard.id }]);
        if (insErr) throw insErr;
      }

      setDeletedTrash((prev) => {
        const next = prev.filter((t) => t.id !== entry.id);
        saveJson(STORAGE_DELETED_TRASH_KEY, next);
        return next;
      });
      await loadAircraftWorkspace(activeAircraft);
      setNoticeMsg(`복구 완료: ${entry.label}`);
    } catch (err) {
      setErrorMsg(err.message || '복구 중 오류가 발생했습니다.');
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
  };

  const handleRenameAircraft = async (e) => {
    e.preventDefault();
    if (renamingAircraft) return;
    const nextName = renameAircraftInput.trim();
    if (!nextName || nextName === activeAircraft) {
      setShowRenameAircraftBox(false);
      return;
    }
    setRenamingAircraft(true);
    try {
      const prevName = activeAircraft;
      const { error } = await supabase
        .from('job_cards')
        .update({ aircraft_no: nextName, updated_at: new Date().toISOString() })
        .eq('aircraft_no', prevName);
      if (error) throw error;

      const updatedList = aircraftList.map((ac) => (ac === prevName ? nextName : ac));
      setAircraftList(updatedList);
      saveJson(STORAGE_AIRCRAFT_KEY, updatedList);
      setActiveAircraft(nextName);
      setRenameAircraftInput('');
      setShowRenameAircraftBox(false);
      setShowAircraftMenu(false);
    } catch (err) {
      setErrorMsg(err.message || '호기 이름 변경 실패');
    } finally {
      setRenamingAircraft(false);
    }
  };

  const handleDeleteAircraft = async (target) => {
    if (aircraftList.length <= 1) return;
    if (!window.confirm(`'${target}' 작업창을 삭제하시겠습니까?`)) return;
    setDeletingAircraft(true);
    try {
      const { data: targetCards } = await supabase
        .from('job_cards')
        .select('*')
        .eq('aircraft_no', target);
      const snapshot = {
        id: `${Date.now()}`,
        aircraft_no: target,
        saved_at: new Date().toISOString(),
        card_count: (targetCards || []).length,
        data: { cards: targetCards || [] },
      };
      const nextBackups = [snapshot, ...backups].slice(0, MAX_LOCAL_BACKUPS);
      setBackups(nextBackups);
      saveJson(STORAGE_BACKUP_KEY, nextBackups);

      await supabase.from('job_cards').delete().eq('aircraft_no', target);
      const remaining = aircraftList.filter((ac) => ac !== target);
      setAircraftList(remaining);
      saveJson(STORAGE_AIRCRAFT_KEY, remaining);
      if (activeAircraft === target) setActiveAircraft(remaining[0]);
      setShowAircraftMenu(false);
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
    setOpenDetailCardId(null);
    setMobileSheetCardId(null);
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
    extractWaitDates,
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
    for (const pid of Object.keys(byParent)) byParent[pid].sort(sortCardsByOrder);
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
      if (main.status === '작업착수전') preStart += 1;
      if (main.status === '대기') waiting += 1;
      if (main.status === '진행중') inProgress += 1;
      if (main.status === 'Hold' || kids.some((k) => k.status === 'Hold')) hold += 1;
      if (main.status === 'Card close 대기' || kids.some((k) => k.status === 'Card close 대기'))
        closeWait += 1;
      if (main.status === 'Close') closed += 1;
      if ([main, ...kids].some((c) => hasCardNdt(c, checklists))) ndtCount += 1;
    }
    return { totalMain: mainCards.length, preStart, waiting, inProgress, hold, closeWait, closed, ndtCount };
  }, [mainCards, childrenByParent, checklists]);

  const getLinkedCdfCards = useCallback(
    (card) => (card ? (childrenByParent[card.id] || []).filter(isCdfCard) : []),
    [childrenByParent]
  );

  const getUnclosedDescendants = useCallback(
    (card) => {
      if (!card) return [];
      const res = [];
      for (const kid of childrenByParent[card.id] || []) {
        if (kid.status !== 'Close') res.push(kid);
        for (const gk of childrenByParent[kid.id] || []) {
          if (gk.status !== 'Close') res.push(gk);
        }
      }
      return res;
    },
    [childrenByParent]
  );

  const openCdfCreationModal = (preselectedParentId = '') => {
    setCdfParentId(preselectedParentId || mainCards[0]?.id || '');
    setCdfNoInput('');
    setCdfDescInput('');
    setCdfAssigneeInput('');
    setShowCdfModal(true);
  };

  const handleCreateCdfCard = async (e) => {
    e.preventDefault();
    if (creatingCdf || !cdfParentId || !cdfNoInput.trim() || !cdfDescInput.trim()) return;
    const parentCard = cards.find((c) => c.id === cdfParentId);
    if (!parentCard) return;
    setCreatingCdf(true);
    try {
      const siblings = cards.filter((c) => c.parent_id === parentCard.id);
      const nextOrder = Math.max(0, ...siblings.map((c) => Number(c.sort_order) || 0)) + 1;
      const { data: inserted, error } = await supabase
        .from('job_cards')
        .insert([
          {
            aircraft_no: activeAircraft,
            parent_id: parentCard.id,
            wbs: `CDF:${cdfNoInput.trim()}`,
            zone: parentCard.zone || cardZoneOptions[0] || 'Center Tank',
            sta: parentCard.sta || '',
            bl: parentCard.bl || '',
            assignee: cdfAssigneeInput.trim(),
            card_no: cdfNoInput.trim(),
            description: cdfDescInput.trim(),
            status: '진행중',
            actual_start: todayStr(),
            sort_order: nextOrder,
          },
        ])
        .select()
        .single();
      if (error) throw error;
      setCards((prev) => [...prev, inserted]);
      setExpandedParentIds((prev) => ({ ...prev, [parentCard.id]: true }));
      setShowCdfModal(false);
    } finally {
      setCreatingCdf(false);
    }
  };

  const handleCreateNewCard = async (e) => {
    e.preventDefault();
    if (creatingCard || !newCardForm.card_no.trim() || !newCardForm.description.trim()) return;
    setCreatingCard(true);
    try {
      const nextOrder = Math.max(0, ...mainCards.map((c) => Number(c.sort_order) || 0)) + 1;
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
            assignee: newCardForm.assignee.trim(),
            card_no: newCardForm.card_no.trim(),
            description: newCardForm.description.trim(),
            status: '작업착수전',
            sort_order: nextOrder,
          },
        ])
        .select()
        .single();
      if (error) throw error;
      setCards((prev) => [...prev, inserted]);
      setNewCardForm(EMPTY_NEW_CARD);
      setShowNewCardForm(false);
    } finally {
      setCreatingCard(false);
    }
  };

  const handleResetHoldFields = async (targetCard) => {
    if (!targetCard) return;
    const payload = {
      status: targetCard.status === 'Hold' ? '진행중' : targetCard.status,
      delay_tag: '없음',
      delay_sub: '해당없음',
      delay_start: null,
      delay_end: null,
      hold_start: null,
      status_history: stripHoldFromHistory(targetCard.status_history),
      updated_at: new Date().toISOString(),
    };
    const { error } = await supabase.from('job_cards').update(payload).eq('id', targetCard.id);
    if (!error) {
      setCards((prev) => prev.map((c) => (c.id === targetCard.id ? { ...c, ...payload } : c)));
      setNoticeMsg(`[${targetCard.card_no}] Hold 기록이 초기화되었습니다.`);
    }
  };

  const handleSaveCardDetails = async (e, targetCard) => {
    e.preventDefault();
    if (!targetCard) return;
    const nextCardNo = editForm.card_no.trim();
    const nextDescription = editForm.description.trim();
    if (!nextCardNo || !nextDescription) return;

    const nextDelayStart = editForm.delay_start ? normalizeYmd(editForm.delay_start) : null;
    const nextDelayEnd = editForm.delay_end ? normalizeYmd(editForm.delay_end) : null;
    const hasDelayDates = Boolean(nextDelayStart || nextDelayEnd);
    const finalDelayTag = hasDelayDates
      ? editForm.delay_tag === '없음'
        ? HOLD_REASON_OPTIONS[0]
        : editForm.delay_tag
      : '없음';
    const finalDelaySub = hasDelayDates ? (editForm.delay_sub || '').trim() || '해당없음' : '해당없음';
    const nextHistory = hasDelayDates
      ? syncLastHoldInHistory(
          targetCard.status_history,
          nextDelayStart,
          nextDelayEnd,
          finalDelayTag,
          finalDelaySub === '해당없음' ? '' : finalDelaySub
        )
      : stripHoldFromHistory(targetCard.status_history);

    const sortedWaitDates = persistLocalWaitDates(targetCard.id, editForm.wait_dates || []);
    const payload = {
      card_no: nextCardNo,
      description: nextDescription,
      assignee: editForm.assignee.trim(),
      zone: editForm.zone,
      sta: editForm.sta.trim(),
      bl: editForm.bl.trim(),
      delay_tag: finalDelayTag,
      delay_sub: finalDelaySub,
      delay_start: nextDelayStart,
      delay_end: nextDelayEnd,
      hold_start: null,
      status_history: nextHistory,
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
      prev.map((c) => (c.id === targetCard.id ? { ...c, ...payload, wait_dates: sortedWaitDates } : c))
    );
    setNoticeMsg(`[${nextCardNo}] 상세 정보가 저장되었습니다.`);
  };

  const handleQuickBulkSubmit = async (e) => {
    e.preventDefault();
    if (quickBulkSubmitting) return;
    const lines = quickBulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    setQuickBulkSubmitting(true);
    try {
      const cardMap = new Map(cards.map((c) => [String(c.card_no || '').toUpperCase(), c]));
      let orderSeq = Math.max(0, ...mainCards.map((c) => Number(c.sort_order) || 0));
      for (const line of lines) {
        const cols = splitBulkLine(line);
        const cardNo = (cols[0] || '').trim();
        if (!cardNo) continue;
        const key = cardNo.toUpperCase();
        if (!cardMap.has(key)) {
          orderSeq += 1;
          const { data: created } = await supabase
            .from('job_cards')
            .insert([
              {
                aircraft_no: activeAircraft,
                card_no: cardNo,
                description: cols[1] || `${cardNo} 작업카드`,
                zone: cols[2] || cardZoneOptions[0] || 'Center Tank',
                status: '작업착수전',
                sort_order: orderSeq,
              },
            ])
            .select()
            .single();
          if (created) cardMap.set(key, created);
        }
      }
      setQuickBulkText('');
      setShowQuickBulkModal(false);
      await loadAircraftWorkspace(activeAircraft);
    } finally {
      setQuickBulkSubmitting(false);
    }
  };

  const applyStatusUpdate = async (card, nextStatus, reasonMeta = {}) => {
    const actionDate = normalizeYmd(reasonMeta.date) || todayStr();
    const isHoldNext = nextStatus === 'Hold';
    const isWaitingNext = nextStatus === '대기';
    const isPreStartNext = nextStatus === '작업착수전';
    const existingWaits = getCardWaitDates(card);
    const nextWaitDates = isWaitingNext
      ? Array.from(
          new Set([
            ...(Array.isArray(reasonMeta.waitDates) ? reasonMeta.waitDates : existingWaits),
            actionDate,
          ])
        ).sort()
      : Array.isArray(reasonMeta.waitDates)
      ? Array.from(new Set(reasonMeta.waitDates)).sort()
      : existingWaits;

    const fullUpdates = {
      status: nextStatus,
      updated_at: new Date().toISOString(),
      status_history: addStatusHistory(card, nextStatus, {
        date: actionDate,
        tag: isHoldNext ? reasonMeta.tag : '없음',
        reason: reasonMeta.reason || '',
      }),
      actual_start: isPreStartNext ? null : card.actual_start || (nextStatus === '진행중' ? actionDate : null),
      close_date: nextStatus === 'Close' ? actionDate : isPreStartNext ? null : card.close_date || null,
      delay_start: isHoldNext ? actionDate : isPreStartNext || isWaitingNext ? null : card.delay_start || null,
      delay_end: isHoldNext ? null : isPreStartNext || isWaitingNext ? null : card.delay_end || null,
      delay_tag: isHoldNext ? reasonMeta.tag || HOLD_REASON_OPTIONS[0] : '없음',
      delay_sub: isHoldNext ? (reasonMeta.reason || '').trim() || '해당없음' : '해당없음',
    };

    const { error } = await supabase.from('job_cards').update(fullUpdates).eq('id', card.id);
    if (error) {
      setErrorMsg(error.message);
      return;
    }

    const savedWaitDates = persistLocalWaitDates(card.id, nextWaitDates);
    const updatedList = cards.map((c) =>
      c.id === card.id ? { ...c, ...fullUpdates, wait_dates: savedWaitDates } : c
    );
    setCards(updatedList);
    if (card.parent_id) {
      await syncParentMainCardAutoStatus(card.parent_id, checklists, updatedList);
    }
    setNoticeMsg(`[${card.card_no}] '${nextStatus}' 변경 완료 (${actionDate})`);
  };

  const handleStatusChange = (card, nextStatus) => {
    if (!card || !nextStatus || card.status === nextStatus) return;
    const defaultDate = todayStr();
    const existingWaits = getCardWaitDates(card);
    setStatusConfirmModal({
      open: true,
      card,
      nextStatus,
      date: defaultDate,
      waitDates: nextStatus === '대기' ? Array.from(new Set([...existingWaits, defaultDate])).sort() : existingWaits,
      newWaitDateInput: defaultDate,
      tag: card.delay_tag && card.delay_tag !== '없음' ? card.delay_tag : HOLD_REASON_OPTIONS[0],
      reason: '',
      unclosedItems: nextStatus === 'Close' ? getUnclosedDescendants(card) : [],
      uncheckedChecklistItems:
        nextStatus === 'Close' ? getCardEffectiveItems(card.id).filter((i) => !i.is_done) : [],
      cdfNumbers:
        nextStatus === 'Close'
          ? getLinkedCdfCards(card).map(getCdfBadgeLabel).filter(Boolean)
          : [],
    });
  };

  const handleConfirmStatusChangeModal = async (e) => {
    e.preventDefault();
    if (!statusConfirmModal.card) return;
    const { card, nextStatus, date, waitDates, tag, reason } = statusConfirmModal;
    setStatusConfirmModal((prev) => ({ ...prev, open: false, card: null }));
    await applyStatusUpdate(card, nextStatus, { date, waitDates, tag, reason });
  };

  const handleToggleInlineChildForm = (parentCard) => {
    setAddingItemCardId(null);
    setAddingSubItemParentId(null);
    if (addingChildParentId === parentCard.id) {
      setAddingChildParentId(null);
      return;
    }
    const existingCount = cards.filter((c) => c.parent_id === parentCard.id).length;
    setAddingChildParentId(parentCard.id);
    setExpandedParentIds((prev) => ({ ...prev, [parentCard.id]: true }));
    setInlineChildForm({
      ...EMPTY_CHILD,
      card_no: `${parentCard.card_no}-R0${existingCount + 1}`,
      zone: parentCard.zone || cardZoneOptions[0] || 'Center Tank',
    });
  };

  const handleToggleInlineItemForm = (targetCard) => {
    setAddingChildParentId(null);
    setAddingSubItemParentId(null);
    setAddingItemCardId((prev) => (prev === targetCard.id ? null : targetCard.id));
    setInlineItemTitle('');
    setInlineItemCaution('');
  };

  const handleToggleSubChecklistForm = (targetCard, parentItem) => {
    setAddingChildParentId(null);
    setAddingItemCardId(null);
    setAddingSubItemParentId((prev) => (prev === parentItem.id ? null : parentItem.id));
    setSubItemTitleInput('');
    setSubItemCautionInput('');
    setExpandedChecklistParentIds((prev) => ({ ...prev, [parentItem.id]: true }));
  };

  const handleCreateInlineChildCard = async (e, parentCard) => {
    e.preventDefault();
    if (!inlineChildForm.card_no.trim() || !inlineChildForm.description.trim()) return;
    const nextOrder =
      Math.max(0, ...cards.filter((c) => c.parent_id === parentCard.id).map((c) => Number(c.sort_order) || 0)) + 1;
    const { data: inserted, error } = await supabase
      .from('job_cards')
      .insert([
        {
          aircraft_no: activeAircraft,
          parent_id: parentCard.id,
          zone: inlineChildForm.zone,
          sta: inlineChildForm.sta.trim(),
          bl: inlineChildForm.bl.trim(),
          assignee: inlineChildForm.assignee.trim(),
          card_no: inlineChildForm.card_no.trim(),
          description: inlineChildForm.description.trim(),
          status: '작업착수전',
          sort_order: nextOrder,
        },
      ])
      .select()
      .single();
    if (!error && inserted) {
      setCards((prev) => [...prev, inserted]);
      setAddingChildParentId(null);
      setInlineChildForm(EMPTY_CHILD);
    }
  };

  const appendChecklistItemToState = async (cardId, insertedItem, parentItemId = null) => {
    const normalized = {
      ...insertedItem,
      parent_item_id: insertedItem.parent_item_id || parentItemId || null,
    };
    const nextChecklists = {
      ...checklists,
      [cardId]: [...(checklists[cardId] || []), normalized],
    };
    setChecklists(nextChecklists);
    if (parentItemId && normalized.id) {
      setSubChecklistParentMap((prev) => {
        const next = { ...prev, [normalized.id]: parentItemId };
        saveJson(STORAGE_SUBCHECKLIST_PARENTS_KEY, next);
        return next;
      });
    }
    const targetCard = cards.find((c) => c.id === cardId);
    if (targetCard) {
      await syncParentMainCardAutoStatus(targetCard.parent_id || targetCard.id, nextChecklists, cards);
    }
  };

  const handleCreateInlineChecklistItem = async (e, targetCard) => {
    e.preventDefault();
    const title = inlineItemTitle.trim();
    if (!title) return;
    const { data, error } = await supabase
      .from('card_checklist_items')
      .insert([
        {
          card_id: targetCard.id,
          title,
          caution: inlineItemCaution.trim() || null,
          is_done: false,
          sort_order: (checklists[targetCard.id] || []).length + 1,
        },
      ])
      .select()
      .single();
    if (!error && data) {
      await appendChecklistItemToState(targetCard.id, data, null);
      setInlineItemTitle('');
      setInlineItemCaution('');
    }
  };

  const handleCreateSubChecklistItem = async (e, targetCard, parentItem) => {
    e.preventDefault();
    const title = subItemTitleInput.trim();
    if (!title) return;
    const { data, error } = await supabase
      .from('card_checklist_items')
      .insert([
        {
          card_id: targetCard.id,
          title,
          caution: subItemCautionInput.trim() || null,
          parent_item_id: parentItem.id,
          is_done: false,
          sort_order: (checklists[targetCard.id] || []).length + 1,
        },
      ])
      .select()
      .single();
    if (!error && data) {
      await appendChecklistItemToState(targetCard.id, data, parentItem.id);
      setSubItemTitleInput('');
      setSubItemCautionInput('');
      setAddingSubItemParentId(null);
    }
  };

  const handleChangeChecklistWorker = async (card, item, rawWorker) => {
    const cleanWorker = String(rawWorker || '').trim();
    const { error } = await supabase
      .from('card_checklist_items')
      .update({ completed_by: cleanWorker })
      .eq('id', item.id);
    if (!error) {
      setChecklists((prev) => ({
        ...prev,
        [card.id]: (prev[card.id] || []).map((i) =>
          i.id === item.id ? { ...i, completed_by: cleanWorker } : i
        ),
      }));
    }
  };

  const handleRequestToggleChecklistItem = (card, item) => {
    setInlineConfirmState((prev) =>
      prev.itemId === item.id
        ? { itemId: null, mode: 'complete', card: null, item: null }
        : { itemId: item.id, mode: item.is_done ? 'uncheck' : 'complete', card, item }
    );
  };

  const executeToggleChecklistItem = async (card, item, forceComplete = null) => {
    const nextDone = typeof forceComplete === 'boolean' ? forceComplete : !item.is_done;
    const nowIso = new Date().toISOString();
    const itemUpdates = {
      is_done: nextDone,
      completed_by: nextDone ? item.completed_by || card.assignee || '' : item.completed_by || '',
      completed_at: nextDone ? nowIso : null,
    };
    const { error } = await supabase
      .from('card_checklist_items')
      .update(itemUpdates)
      .eq('id', item.id);
    if (error) return;

    const nextItems = (checklists[card.id] || []).map((i) =>
      i.id === item.id ? { ...i, ...itemUpdates } : i
    );
    const nextChecklistsMap = { ...checklists, [card.id]: nextItems };
    setChecklists(nextChecklistsMap);

    const allDone = nextItems.length > 0 && nextItems.every((i) => i.is_done);
    let nextCardsList = [...cards];
    if (card.parent_id && allDone && card.status !== 'Card close 대기' && card.status !== 'Close') {
      const payload = { status: 'Card close 대기', updated_at: nowIso };
      await supabase.from('job_cards').update(payload).eq('id', card.id);
      nextCardsList = nextCardsList.map((c) => (c.id === card.id ? { ...c, ...payload } : c));
      setCards(nextCardsList);
    }
    await syncParentMainCardAutoStatus(card.parent_id || card.id, nextChecklistsMap, nextCardsList, nowIso);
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
    return (
      <form
        onSubmit={handleConfirmInlineChecklistToggle}
        onClick={(e) => e.stopPropagation()}
        className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs shadow-sm"
      >
        <span className="font-semibold text-slate-800">
          {isCompleting ? '이 공정 완료 처리할까요?' : '완료 체크를 취소할까요?'}
        </span>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() =>
              setInlineConfirmState({ itemId: null, mode: 'complete', card: null, item: null })
            }
            className="rounded border border-slate-300 px-2 py-0.5 text-[11px] text-slate-600"
          >
            취소
          </button>
          <button
            type="submit"
            className={`rounded px-2.5 py-0.5 text-[11px] font-bold text-white ${
              isCompleting ? 'bg-emerald-600' : 'bg-amber-600'
            }`}
          >
            확인
          </button>
        </div>
      </form>
    );
  };

  const renderChecklistRow = (targetCard, item, depth = 0) => {
    const { oprNo, body } = parseChecklistTitle(item.title);
    const highlight = getChecklistHighlightStyle(`${item.title} ${item.caution || ''}`);
    const isDone = !!item.is_done;
    const subItems = (checklists[targetCard.id] || []).filter(
      (i) => resolveItemParentId(i) === item.id
    );
    const isSubExpanded = !!expandedChecklistParentIds[item.id];

    return (
      <div key={item.id} className="space-y-1">
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
            depth > 0 ? 'ml-4 border-dashed border-indigo-200 bg-indigo-50/35' : ''
          } ${isDone ? 'border-slate-200 bg-slate-50/90' : highlight.rowClass}`}
        >
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={isDone}
              onChange={() => handleRequestToggleChecklistItem(targetCard, item)}
              className="h-3.5 w-3.5 shrink-0"
            />
            {oprNo && (
              <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] font-bold">
                Opr {oprNo}
              </span>
            )}
            <span className={isDone ? 'text-slate-400 line-through' : 'text-slate-800'}>
              {body}
            </span>
          </label>
          <div className="flex items-center gap-1.5">
            {depth === 0 && (
              <button
                type="button"
                onClick={() => handleToggleSubChecklistForm(targetCard, item)}
                className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700"
              >
                + 하위
              </button>
            )}
            {depth === 0 && subItems.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  setExpandedChecklistParentIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                }
                className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px]"
              >
                {isSubExpanded ? '▼' : '▶'} {subItems.length}
              </button>
            )}
            <button
              type="button"
              onClick={() => openDeleteChecklistModal(targetCard, item)}
              className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700"
            >
              삭제
            </button>
          </div>
        </div>
        {renderInlineConfirmBox(targetCard, item)}
        {depth === 0 && addingSubItemParentId === item.id && (
          <form
            onSubmit={(e) => handleCreateSubChecklistItem(e, targetCard, item)}
            className="ml-4 flex gap-1.5 rounded border border-indigo-200 bg-indigo-50 p-2 text-xs"
          >
            <input
              type="text"
              autoFocus
              value={subItemTitleInput}
              onChange={(e) => setSubItemTitleInput(e.target.value)}
              placeholder="하위 체크리스트 내용"
              className="flex-1 rounded border border-slate-300 bg-white px-2 py-1"
            />
            <button type="submit" className="rounded bg-indigo-600 px-2.5 py-1 text-white">
              추가
            </button>
          </form>
        )}
        {depth === 0 && isSubExpanded && subItems.map((s) => renderChecklistRow(targetCard, s, depth + 1))}
      </div>
    );
  };

  const renderInlineDetailPanel = (targetCard) => {
    const items = getCardEffectiveItems(targetCard.id);
    const doneCount = items.filter((i) => i.is_done).length;
    const pct = calcProgressPct(doneCount, items.length, targetCard.status);
    const linkedCdfs = getLinkedCdfCards(targetCard);

    const addEditWaitDate = () => {
      const ymd = normalizeYmd(editForm.new_wait_date);
      if (!ymd) return;
      const merged = Array.from(new Set([...(editForm.wait_dates || []), ymd])).sort();
      setEditForm((prev) => ({ ...prev, wait_dates: merged }));
    };

    const removeEditWaitDate = (targetYmd) => {
      if (!window.confirm(`${targetYmd} 대기일을 삭제하시겠습니까?`)) return;
      const nextDates = (editForm.wait_dates || []).filter((d) => d !== targetYmd);
      setEditForm((prev) => ({ ...prev, wait_dates: nextDates }));
      const sorted = persistLocalWaitDates(targetCard.id, nextDates);
      setCards((prev) =>
        prev.map((c) => (c.id === targetCard.id ? { ...c, wait_dates: sorted } : c))
      );
      setNoticeMsg(`[${targetCard.card_no}] 대기일 ${targetYmd} 삭제됨 (저장 시 DB 반영)`);
    };

    return (
      <div className="mt-2.5 space-y-3 rounded-xl border border-blue-200 bg-slate-50 p-3 text-xs">
        <div className="flex items-center justify-between border-b border-slate-200 pb-2">
          <div className="flex items-center gap-2">
            <span className="font-bold text-blue-700">{targetCard.card_no}</span>
            <span className="font-semibold text-slate-800">상세정보 ({pct}%)</span>
          </div>
          <button
            type="button"
            onClick={() => setOpenDetailCardId(null)}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px]"
          >
            접기 ▲
          </button>
        </div>

        <form onSubmit={(e) => handleSaveCardDetails(e, targetCard)} className="space-y-3">
          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="text-[11px] font-bold text-slate-800">1. 기본 정보 및 일정</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                type="text"
                value={editForm.card_no}
                onChange={(e) => setEditForm((p) => ({ ...p, card_no: e.target.value }))}
                className="rounded border border-slate-300 px-2 py-1 font-semibold"
              />
              <input
                type="text"
                value={editForm.description}
                onChange={(e) => setEditForm((p) => ({ ...p, description: e.target.value }))}
                className="rounded border border-slate-300 px-2 py-1 sm:col-span-2"
              />
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <AssigneeSelect
                resetKey={`detail-${targetCard.id}`}
                value={editForm.assignee}
                onChange={(val) => setEditForm((p) => ({ ...p, assignee: val }))}
                options={assigneeOptions}
              />
              <select
                value={editForm.zone}
                onChange={(e) => setEditForm((p) => ({ ...p, zone: e.target.value }))}
                className="rounded border border-slate-300 px-2 py-1"
              >
                {cardZoneOptions.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={editForm.actual_start}
                onChange={(e) => setEditForm((p) => ({ ...p, actual_start: e.target.value }))}
                className="rounded border border-slate-300 px-2 py-1"
              />
              <input
                type="date"
                value={editForm.close_date}
                onChange={(e) => setEditForm((p) => ({ ...p, close_date: e.target.value }))}
                className="rounded border border-slate-300 px-2 py-1"
              />
            </div>
          </div>

          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-800">
                2. 대기일 목록 ({(editForm.wait_dates || []).length}일) &amp; Hold 관리
              </span>
              <div className="flex items-center gap-1">
                <input
                  type="date"
                  value={editForm.new_wait_date}
                  onChange={(e) => setEditForm((p) => ({ ...p, new_wait_date: e.target.value }))}
                  className="rounded border border-amber-300 px-2 py-0.5 text-[11px]"
                />
                <button
                  type="button"
                  onClick={addEditWaitDate}
                  className="rounded bg-amber-600 px-2 py-0.5 text-[11px] font-bold text-white"
                >
                  + 추가
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(editForm.wait_dates || []).map((ymd) => (
                <span
                  key={ymd}
                  className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-900"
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
            <div className="flex items-center justify-between border-t border-slate-100 pt-2">
              <span className="text-[11px] text-slate-600">
                Hold: {getDelayPeriodSummary(editForm.delay_start, editForm.delay_end, targetCard.status)}
              </span>
              <button
                type="button"
                onClick={() => handleResetHoldFields(targetCard)}
                className="rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700"
              >
                Hold 초기화
              </button>
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="text-[11px] font-bold text-slate-800">3. 연계 CDF 및 메모</div>
            {linkedCdfs.length > 0 && (
              <div className="rounded bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-800">
                연계 CDF: {linkedCdfs.map(getCdfBadgeLabel).join(', ')}
              </div>
            )}
            <textarea
              rows={2}
              value={editForm.note}
              onChange={(e) => setEditForm((p) => ({ ...p, note: e.target.value }))}
              placeholder="현장 메모"
              className="w-full rounded border border-slate-300 p-2 text-[11px]"
            />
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
            (c.assignee || '').toLowerCase().includes(q)
        );
      return matchesZone && matchesStatus && matchesNdt && matchesQuery;
    });
  }, [mainCards, childrenByParent, checklists, zoneFilter, statusFilter, onlyNdtFilter, searchQuery]);
useEffect(() => {
  if (!isGanttWindow) return;
  const paramAircraft = new URLSearchParams(window.location.search).get('aircraft');
  if (paramAircraft && paramAircraft !== activeAircraft) {
    setActiveAircraft(paramAircraft);
  }
}, [isGanttWindow, activeAircraft]);

  if (isGanttWindow) {
    return (
      <GanttPopoutWindow
        aircraftNo={new URLSearchParams(window.location.search).get('aircraft') || activeAircraft}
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
                <h3 className="text-sm font-bold">[{statusConfirmModal.card.card_no}] 상태 변경 확인</h3>
                <p className="text-[11px] text-slate-600">
                  {statusConfirmModal.card.status} →{' '}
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
              <label className="mb-1 block font-semibold">적용일</label>
              <input
                type="date"
                value={statusConfirmModal.date}
                onChange={(e) =>
                  setStatusConfirmModal((prev) => ({ ...prev, date: e.target.value }))
                }
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
              />
            </div>

            {statusConfirmModal.nextStatus === '대기' && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/70 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-amber-950">
                    대기일 ({statusConfirmModal.waitDates.length}일)
                  </span>
                  <div className="flex gap-1">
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
                      className="rounded bg-amber-600 px-2 py-0.5 text-[11px] font-bold text-white"
                    >
                      + 추가
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {statusConfirmModal.waitDates.map((ymd) => (
                    <span
                      key={ymd}
                      className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-white px-2.5 py-0.5 text-[11px] font-bold text-amber-900"
                    >
                      {ymd}
                      <button
                        type="button"
                        onClick={() => {
                          if (!window.confirm(`${ymd} 대기일을 삭제하시겠습니까?`)) return;
                          setStatusConfirmModal((prev) => ({
                            ...prev,
                            waitDates: prev.waitDates.filter((d) => d !== ymd),
                          }));
                        }}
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
                <input
                  type="text"
                  value={statusConfirmModal.reason}
                  onChange={(e) =>
                    setStatusConfirmModal((prev) => ({ ...prev, reason: e.target.value }))
                  }
                  placeholder="간단 사유 (선택)"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
                />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() =>
                  setStatusConfirmModal((prev) => ({ ...prev, open: false, card: null }))
                }
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 font-bold"
              >
                취소
              </button>
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-4 py-1.5 font-bold text-white"
              >
                변경 확정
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
            <h3 className="text-sm font-bold text-red-700">
              {deleteModal.secondStepConfirmed ? '2차 최종 삭제 확인' : '삭제 전 경고 안내 (1차)'}
            </h3>
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-red-900">
              {deleteModal.kind === 'checklist'
                ? `[${deleteModal.card?.card_no}] 세부항목: ${deleteModal.item?.title}`
                : `선택 카드 ${deleteModal.selectedCards.length}개 (+하위 ${deleteModal.childCount}개, 세부항목 ${deleteModal.checklistCount}건)`}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={closeDeleteModal}
                className="rounded-lg border border-slate-300 px-3.5 py-1.5 font-bold"
              >
                취소
              </button>
              <button
                type="submit"
                className="rounded-lg bg-red-600 px-4 py-1.5 font-bold text-white"
              >
                {deleteModal.secondStepConfirmed ? '2차 확인 · 삭제 실행' : '경고 확인 · 2차 확인'}
              </button>
            </div>
          </form>
        </div>
      )}

      {showCopyAircraftModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            onSubmit={handleCopySelectedCardsToAircraft}
            className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-xs shadow-2xl"
          >
            <h3 className="text-sm font-bold">선택 카드 다른 호기로 복사</h3>
            <select
              value={targetCopyAircraft}
              onChange={(e) => setTargetCopyAircraft(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            >
              {aircraftList
                .filter((ac) => ac !== activeAircraft)
                .map((ac) => (
                  <option key={ac} value={ac}>
                    {ac}
                  </option>
                ))}
            </select>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCopyAircraftModal(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5"
              >
                취소
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-4 py-1.5 font-bold text-white"
              >
                복사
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
            <h3 className="text-sm font-bold text-rose-800">[{activeAircraft}] CDF 생성</h3>
            <select
              value={cdfParentId}
              onChange={(e) => setCdfParentId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
            >
              {mainCards.map((mc) => (
                <option key={mc.id} value={mc.id}>
                  {mc.card_no} — {mc.description}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={cdfNoInput}
              onChange={(e) => setCdfNoInput(e.target.value)}
              placeholder="CDF 번호"
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
            <textarea
              rows={2}
              value={cdfDescInput}
              onChange={(e) => setCdfDescInput(e.target.value)}
              placeholder="CDF 내용"
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCdfModal(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5"
              >
                취소
              </button>
              <button
                type="submit"
                className="rounded-lg bg-rose-600 px-4 py-1.5 font-bold text-white"
              >
                생성
              </button>
            </div>
          </form>
        </div>
      )}

      {showZoneModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 text-xs shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">구역(Zone) 관리</h3>
              <button type="button" onClick={() => setShowZoneModal(false)}>
                닫기
              </button>
            </div>
            <form onSubmit={handleAddZone} className="flex gap-1.5">
              <input
                type="text"
                value={newZoneInput}
                onChange={(e) => setNewZoneInput(e.target.value)}
                placeholder="새 구역명"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5"
              />
              <button type="submit" className="rounded-lg bg-blue-600 px-3 py-1.5 font-bold text-white">
                추가
              </button>
            </form>
            <div className="flex flex-wrap gap-1.5">
              {cardZoneOptions.map((z) => (
                <span key={z} className="rounded bg-slate-100 px-2.5 py-1 font-semibold">
                  {z}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {showAssigneeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 text-xs shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">담당자 관리</h3>
              <button type="button" onClick={() => setShowAssigneeModal(false)}>
                닫기
              </button>
            </div>
            <form onSubmit={handleAddAssignee} className="flex gap-1.5">
              <input
                type="text"
                value={newAssigneeInput}
                onChange={(e) => setNewAssigneeInput(e.target.value)}
                placeholder="새 담당자"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5"
              />
              <button type="submit" className="rounded-lg bg-blue-600 px-3 py-1.5 font-bold text-white">
                추가
              </button>
            </form>
            <div className="space-y-1">
              {assigneeOptions.map((name) => (
                <div key={name} className="flex items-center justify-between rounded bg-slate-50 px-3 py-1.5">
                  <span>{name}</span>
                  <button
                    type="button"
                    onClick={() => handleDeleteAssignee(name)}
                    className="text-rose-600"
                  >
                    삭제
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {showTrashModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-xl space-y-3 rounded-2xl bg-white p-5 text-xs shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">[{activeAircraft}] 삭제 복구</h3>
              <button type="button" onClick={() => setShowTrashModal(false)}>
                닫기
              </button>
            </div>
            {trashForActiveAircraft.length === 0 ? (
              <div className="py-6 text-center text-slate-400">복구할 항목이 없습니다.</div>
            ) : (
              <div className="space-y-2">
                {trashForActiveAircraft.map((entry) => (
                  <div key={entry.id} className="flex items-center justify-between rounded border p-2.5">
                    <div>
                      <div className="font-bold">{entry.label}</div>
                      <div className="text-[10px] text-slate-400">{checkedDateTime(entry.deleted_at)}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRestoreTrashEntry(entry)}
                      className="rounded bg-emerald-600 px-3 py-1 font-bold text-white"
                    >
                      복구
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
            className="w-full max-w-2xl space-y-3 rounded-2xl bg-white p-5 text-xs shadow-2xl"
          >
            <h3 className="text-sm font-bold">[{activeAircraft}] 카드 일괄등록</h3>
            <textarea
              rows={8}
              value={quickBulkText}
              onChange={(e) => setQuickBulkText(e.target.value)}
              placeholder="카드번호 | 작업내용 | Zone"
              className="w-full rounded-lg border border-slate-300 p-3 font-mono"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowQuickBulkModal(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5"
              >
                취소
              </button>
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-4 py-1.5 font-bold text-white"
              >
                등록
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
            {aircraftList.map((ac) => (
              <button
                key={ac}
                type="button"
                onClick={() => setActiveAircraft(ac)}
                className={`rounded-lg px-3.5 py-2 text-sm font-bold ${
                  activeAircraft === ac ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                {ac} 창
              </button>
            ))}

            <div data-dropdown-root="true" className="relative">
              <button
                type="button"
                onClick={() => setShowAircraftMenu((p) => !p)}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-semibold"
              >
                호기 관리 ▾
              </button>
              {showAircraftMenu && (
                <div className="absolute right-0 top-11 z-30 w-72 space-y-2 rounded-xl border border-slate-200 bg-white p-2.5 text-xs shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setRenameAircraftInput(activeAircraft);
                      setShowRenameAircraftBox((p) => !p);
                    }}
                    className="w-full rounded-lg px-2.5 py-2 text-left font-semibold hover:bg-slate-100"
                  >
                    이름 변경 ({activeAircraft})
                  </button>
                  {showRenameAircraftBox && (
                    <form onSubmit={handleRenameAircraft} className="flex gap-1.5">
                      <input
                        type="text"
                        value={renameAircraftInput}
                        onChange={(e) => setRenameAircraftInput(e.target.value)}
                        className="flex-1 rounded border border-blue-300 px-2 py-1"
                      />
                      <button type="submit" className="rounded bg-blue-600 px-2.5 py-1 text-white">
                        저장
                      </button>
                    </form>
                  )}
                  <form onSubmit={handleAddAircraft} className="flex gap-1.5 border-t pt-2">
                    <input
                      type="text"
                      value={newAircraftName}
                      onChange={(e) => setNewAircraftName(e.target.value)}
                      placeholder="새 호기"
                      className="flex-1 rounded border border-slate-300 px-2 py-1"
                    />
                    <button type="submit" className="rounded bg-slate-800 px-2.5 py-1 text-white">
                      + 추가
                    </button>
                  </form>
                  {canDeleteActiveAircraft && (
                    <button
                      type="button"
                      disabled={deletingAircraft}
                      onClick={() => handleDeleteAircraft(activeAircraft)}
                      className="w-full rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-left font-semibold text-red-700"
                    >
                      {activeAircraft} 삭제
                    </button>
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
          {[
            ['전체', '전체 카드', summaryStats.totalMain],
            ['작업착수전', '작업착수전', summaryStats.preStart],
            ['대기', '대기', summaryStats.waiting],
            ['진행중', '진행중', summaryStats.inProgress],
            ['Hold', 'Hold', summaryStats.hold],
            ['Card close 대기', 'Close 대기', summaryStats.closeWait],
            ['Close', 'Close', summaryStats.closed],
          ].map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setStatusFilter(key);
                setOnlyNdtFilter(false);
              }}
              className={`rounded-xl border px-3 py-2 text-left ${
                statusFilter === key && !onlyNdtFilter
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-800'
              }`}
            >
              <div className="text-[11px] opacity-75">{label}</div>
              <div className="text-base font-extrabold">{count}건</div>
            </button>
          ))}
        </section>

        <section className="space-y-3 rounded-xl bg-white p-3.5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={toggleCompactView}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-bold"
              >
                {isCompactView ? '상세 카드 보기' : '한눈에 보기'}
              </button>
              <button
                type="button"
                onClick={() => setOnlyNdtFilter((p) => !p)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold ${
                  onlyNdtFilter ? 'border-amber-500 bg-amber-500 text-slate-950' : 'border-amber-200 bg-amber-50 text-amber-900'
                }`}
              >
                ⚠️ NDT ({summaryStats.ndtCount})
              </button>
              <button
                type="button"
                onClick={handleCollapseAll}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
              >
                모두 접기 ▲
              </button>
              <button
                type="button"
                onClick={handleExportDailyReportExcel}
                className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800"
              >
                일일보고서 엑셀
              </button>
            </div>

            <div data-dropdown-root="true" className="relative flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowNewCardForm((p) => !p)}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white"
              >
                + 카드 추가
              </button>
              <button
                type="button"
                onClick={() => openCdfCreationModal('')}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white"
              >
                + CDF 생성
              </button>
              {selectedCardIds.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={openCopyToAircraftModal}
                    className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800"
                  >
                    다른 호기로 ({selectedCardIds.length})
                  </button>
                  <button
                    type="button"
                    onClick={openSelectedCardsDeleteModal}
                    className="rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700"
                  >
                    선택 삭제 ({selectedCardIds.length})
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setShowToolsMenu((p) => !p)}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold"
              >
                보기/도구 ▾
              </button>
              {showToolsMenu && (
                <div className="absolute right-0 top-9 z-30 w-52 space-y-1 rounded-xl border border-slate-200 bg-white p-1.5 text-xs shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setShowQuickBulkModal(true);
                    }}
                    className="w-full rounded-lg px-3 py-2 text-left font-semibold text-indigo-700 hover:bg-indigo-50"
                  >
                    카드 일괄등록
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
                      setShowZoneModal(true);
                    }}
                    className="w-full rounded-lg px-3 py-2 text-left font-semibold hover:bg-slate-100"
                  >
                    구역(Zone) 관리
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setShowAssigneeModal(true);
                    }}
                    className="w-full rounded-lg px-3 py-2 text-left font-semibold hover:bg-slate-100"
                  >
                    담당자 관리
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setShowTrashModal(true);
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left font-semibold hover:bg-slate-100"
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
            <form onSubmit={handleCreateNewCard} className="grid grid-cols-1 gap-2 rounded-xl border border-blue-200 bg-blue-50/40 p-3 text-xs sm:grid-cols-6">
              <input
                type="text"
                value={newCardForm.card_no}
                onChange={(e) => setNewCardForm((p) => ({ ...p, card_no: e.target.value }))}
                placeholder="카드번호"
                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 sm:col-span-2"
              />
              <input
                type="text"
                value={newCardForm.description}
                onChange={(e) => setNewCardForm((p) => ({ ...p, description: e.target.value }))}
                placeholder="작업 내용"
                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 sm:col-span-3"
              />
              <button type="submit" className="rounded bg-blue-600 px-3 py-1.5 font-bold text-white">
                등록
              </button>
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
        </section>

        {loading ? (
          <div className="rounded-xl bg-white p-8 text-center text-sm text-slate-500">불러오는 중...</div>
        ) : filteredMainCards.length === 0 ? (
          <div className="rounded-xl bg-white p-8 text-center text-sm text-slate-500">표시할 작업카드가 없습니다.</div>
        ) : (
          <div className="space-y-2.5">
            {filteredMainCards.map((main) => {
              const kids = childrenByParent[main.id] || [];
              const expanded = isParentExpanded(main.id);
              const detailOpen = openDetailCardId === main.id;
              const ownItems = getCardEffectiveItems(main.id);
              const groupItems = [main, ...kids].flatMap((c) => getCardEffectiveItems(c.id));
              const groupDone = groupItems.filter((i) => i.is_done).length;
              const groupPct = calcProgressPct(groupDone, groupItems.length, main.status);
              const waits = getCardWaitDates(main);

              return (
                <article key={main.id} className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedCardIds.includes(main.id)}
                          onChange={() => toggleSelectCard(main.id)}
                          className="h-4 w-4"
                        />
                        {(kids.length > 0 || ownItems.length > 0) && (
                          <button
                            type="button"
                            onClick={() => toggleExpandParent(main.id)}
                            className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-xs font-semibold"
                          >
                            {expanded ? '▼' : '▶'} {kids.length > 0 ? `하위 ${kids.length}` : ''}
                          </button>
                        )}
                        <span className="text-base font-bold">{main.card_no}</span>
                        <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-bold text-blue-800">
                          {groupPct}%
                        </span>
                        {hasCardNdt(main, checklists, kids) && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-900">
                            ⚠️ NDT
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-sm font-medium text-slate-800">{main.description}</p>
                      <div className="mt-1 text-xs text-slate-500">
                        {main.zone} {main.assignee ? `· 담당 ${main.assignee}` : ''}{' '}
                        {getStatusDateSummary(main, waits) ? `· ${getStatusDateSummary(main, waits)}` : ''}
                      </div>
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
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                      >
                        {detailOpen ? '상세 닫기' : '상세'}
                      </button>
                      <div data-dropdown-root="true" className="relative">
                        <button
                          type="button"
                          onClick={() => setOpenMainMenuCardId((p) => (p === main.id ? null : main.id))}
                          className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold"
                        >
                          추가 ▾
                        </button>
                        {openMainMenuCardId === main.id && (
                          <div className="absolute right-0 top-9 z-30 w-40 space-y-1 rounded-xl border bg-white p-1.5 text-xs shadow-xl">
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMainMenuCardId(null);
                                handleToggleInlineChildForm(main);
                              }}
                              className="w-full rounded px-2.5 py-1.5 text-left hover:bg-slate-100"
                            >
                              + 하위카드
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMainMenuCardId(null);
                                openCdfCreationModal(main.id);
                              }}
                              className="w-full rounded px-2.5 py-1.5 text-left text-rose-700 hover:bg-rose-50"
                            >
                              + CDF
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMainMenuCardId(null);
                                handleToggleInlineItemForm(main);
                              }}
                              className="w-full rounded px-2.5 py-1.5 text-left text-blue-700 hover:bg-blue-50"
                            >
                              + 항목
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {detailOpen && renderInlineDetailPanel(main)}

                  {addingChildParentId === main.id && (
                    <form onSubmit={(e) => handleCreateInlineChildCard(e, main)} className="mt-2.5 flex gap-2">
                      <input
                        type="text"
                        value={inlineChildForm.card_no}
                        onChange={(e) => setInlineChildForm((p) => ({ ...p, card_no: e.target.value }))}
                        placeholder="하위 카드 번호"
                        className="rounded border px-2 py-1 text-xs"
                      />
                      <input
                        type="text"
                        value={inlineChildForm.description}
                        onChange={(e) => setInlineChildForm((p) => ({ ...p, description: e.target.value }))}
                        placeholder="하위 작업 내용"
                        className="flex-1 rounded border px-2 py-1 text-xs"
                      />
                      <button type="submit" className="rounded bg-slate-800 px-3 py-1 text-xs text-white">
                        등록
                      </button>
                    </form>
                  )}

                  {addingItemCardId === main.id && (
                    <form onSubmit={(e) => handleCreateInlineChecklistItem(e, main)} className="mt-2.5 flex gap-2">
                      <input
                        type="text"
                        value={inlineItemTitle}
                        onChange={(e) => setInlineItemTitle(e.target.value)}
                        placeholder="세부 항목 입력"
                        className="flex-1 rounded border px-2 py-1 text-xs"
                      />
                      <button type="submit" className="rounded bg-blue-600 px-3 py-1 text-xs text-white">
                        추가
                      </button>
                    </form>
                  )}

                  {expanded && (
                    <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
                      {ownItems
                        .filter((it) => !resolveItemParentId(it))
                        .map((item) => renderChecklistRow(main, item, 0))}
                      {kids.map((child) => {
                        const cItems = getCardEffectiveItems(child.id);
                        return (
                          <div key={child.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="text-xs">
                                <span className="font-bold">└ {child.card_no}</span>{' '}
                                <span>{child.description}</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <select
                                  value={child.status}
                                  onChange={(e) => handleStatusChange(child, e.target.value)}
                                  className={`rounded border px-2 py-0.5 text-xs font-semibold ${getStatusBadgeStyle(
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
                                  className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs"
                                >
                                  상세
                                </button>
                              </div>
                            </div>
                            {openDetailCardId === child.id && renderInlineDetailPanel(child)}
                            {cItems.length > 0 && (
                              <div className="mt-2 space-y-1">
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
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
