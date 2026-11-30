import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  CheckSquare,
  Square,
  Plus,
  Layers,
  GanttChartSquare,
  Clock,
  Search,
  RefreshCw,
  AlertCircle,
  X,
  FileSpreadsheet,
  Pencil,
} from 'lucide-react';
import { supabase } from './lib/supabase';

const ZONES = ['전체', 'Center Tank', 'Pressure Deck', 'Wheel Well'];
const REGISTER_ZONES = ['Center Tank', 'Pressure Deck', 'Wheel Well'];
const STATUS_OPTIONS = ['대기', '진행중', 'Hold', 'QA대기', 'Closed'];

const STATUS_BADGE = {
  대기: 'bg-slate-100 text-slate-700 border-slate-200',
  진행중: 'bg-blue-50 text-blue-700 border-blue-200',
  Hold: 'bg-amber-50 text-amber-800 border-amber-200',
  QA대기: 'bg-purple-50 text-purple-700 border-purple-200',
  Closed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
};

const EMPTY_FORM = {
  cardType: 'PARENT', // 'PARENT' (-SM) | 'CHILD' (-SM1~4)
  parent_id: '',
  card_no: '',
  zone: 'Center Tank',
  sta: '',
  bl: '',
  description: '',
  status: '대기',
  plan_start: '',
  plan_end: '',
};

function calcCardProgress(cardId, allCards, checklistItems) {
  const children = allCards.filter((c) => c.parent_id === cardId);

  if (children.length > 0) {
    const childRates = children.map((ch) =>
      calcCardProgress(ch.id, allCards, checklistItems)
    );
    const sum = childRates.reduce((acc, v) => acc + v, 0);
    return Math.round(sum / childRates.length);
  }

  const items = checklistItems.filter((item) => item.card_id === cardId);
  if (items.length > 0) {
    const doneCount = items.filter((i) => i.is_done).length;
    return Math.round((doneCount / items.length) * 100);
  }

  const selfCard = allCards.find((c) => c.id === cardId);
  if (!selfCard) return 0;
  if (selfCard.status === 'Closed') return 100;
  if (selfCard.status === '진행중' || selfCard.status === 'QA대기') return 50;
  return 0;
}

export default function App() {
  const [activeTab, setActiveTab] = useState('cards');
  const [cards, setCards] = useState([]);
  const [checklist, setChecklist] = useState([]);
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const [selectedZone, setSelectedZone] = useState('전체');
  const [searchText, setSearchText] = useState('');
  const [expandedParents, setExpandedParents] = useState({});
  const [expandedChecklistCards, setExpandedChecklistCards] = useState({});
  const [newItemText, setNewItemText] = useState({});
  const [noteDrafts, setNoteDrafts] = useState({});

  // 카드 등록 모달 상태
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addMode, setAddMode] = useState('single'); // 'single' | 'bulk'
  const [formData, setFormData] = useState(EMPTY_FORM);
  const [bulkText, setBulkText] = useState('');
  const [bulkZone, setBulkZone] = useState('Center Tank');
  const [submittingCard, setSubmittingCard] = useState(false);

  // 카드 수정 모달 상태
  const [editingCard, setEditingCard] = useState(null);
  const [editFormData, setEditFormData] = useState(EMPTY_FORM);
  const [updatingCard, setUpdatingCard] = useState(false);

  async function fetchAllData() {
    setLoading(true);
    setErrorMsg('');
    try {
      const [cardsRes, checkRes, logsRes] = await Promise.all([
        supabase
          .from('job_cards')
          .select('*')
          .order('sort_order', { ascending: true })
          .order('card_no', { ascending: true }),
        supabase
          .from('card_checklist_items')
          .select('*')
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true }),
        supabase
          .from('activity_logs')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(80),
      ]);

      if (cardsRes.error) throw cardsRes.error;
      if (checkRes.error) throw checkRes.error;
      if (logsRes.error) throw logsRes.error;

      const loadedCards = cardsRes.data || [];
      setCards(loadedCards);
      setChecklist(checkRes.data || []);
      setLogs(logsRes.data || []);

      const initialExpanded = {};
      loadedCards
        .filter((c) => !c.parent_id)
        .forEach((p) => {
          initialExpanded[p.id] = true;
        });
      setExpandedParents((prev) => ({ ...initialExpanded, ...prev }));

      const notesMap = {};
      loadedCards.forEach((c) => {
        notesMap[c.id] = c.note || '';
      });
      setNoteDrafts(notesMap);
    } catch (err) {
      setErrorMsg(err.message || '데이터를 불러오는 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchAllData();
  }, []);

  async function addLog(card, actionType, detail) {
    const { data, error } = await supabase
      .from('activity_logs')
      .insert({
        card_id: card.id,
        card_no: card.card_no,
        action_type: actionType,
        detail,
        actor: '현장작업자',
      })
      .select()
      .single();

    if (!error && data) {
      setLogs((prev) => [data, ...prev]);
    }
  }

  function openAddModal(preset = {}) {
    const allParents = cards.filter((c) => !c.parent_id);
    setFormData({
      ...EMPTY_FORM,
      parent_id: preset.parent_id || (allParents[0]?.id ?? ''),
      ...preset,
    });
    setAddMode('single');
    setIsAddModalOpen(true);
  }

  function openEditModal(card) {
    const isChild = Boolean(card.parent_id);
    setEditingCard(card);
    setEditFormData({
      cardType: isChild ? 'CHILD' : 'PARENT',
      parent_id: card.parent_id || '',
      card_no: card.card_no || '',
      zone: card.zone || 'Center Tank',
      sta: card.sta || '',
      bl: card.bl || '',
      description: card.description || '',
      status: card.status || '대기',
      plan_start: card.plan_start || '',
      plan_end: card.plan_end || '',
    });
  }

  async function handleUpdateCard(e) {
    e.preventDefault();
    if (!editingCard) return;

    const cardNo = editFormData.card_no.trim();
    const desc = editFormData.description.trim();

    if (!cardNo || !desc) {
      setErrorMsg('Card No.와 작업 설명은 필수 입력 항목입니다.');
      return;
    }

    if (editFormData.cardType === 'CHILD' && !editFormData.parent_id) {
      setErrorMsg('하위 카드(-SM1~4)는 소속될 상위 -SM 카드를 선택해야 합니다.');
      return;
    }

    setUpdatingCard(true);
    setErrorMsg('');

    try {
      const patch = {
        card_no: cardNo,
        parent_id: editFormData.cardType === 'CHILD' ? editFormData.parent_id : null,
        zone: editFormData.zone,
        sta: editFormData.sta.trim() || null,
        bl: editFormData.bl.trim() || null,
        description: desc,
        status: editFormData.status,
        plan_start: editFormData.plan_start || null,
        plan_end: editFormData.plan_end || null,
        updated_at: new Date().toISOString(),
      };

      const todayStr = new Date().toISOString().slice(0, 10);
      if (patch.status === '진행중' && !editingCard.actual_start) {
        patch.actual_start = todayStr;
      }
      if (patch.status === 'Hold' && editingCard.status !== 'Hold') {
        patch.hold_start = todayStr;
      }
      if (patch.status === 'Closed' && !editingCard.close_date) {
        patch.close_date = todayStr;
      }

      const { data, error } = await supabase
        .from('job_cards')
        .update(patch)
        .eq('id', editingCard.id)
        .select()
        .single();

      if (error) throw error;

      setCards((prev) => prev.map((c) => (c.id === editingCard.id ? data : c)));

      if (data.parent_id) {
        setExpandedParents((prev) => ({ ...prev, [data.parent_id]: true }));
      }

      await addLog(
        data,
        'UPDATE',
        `카드 정보 수정: [${data.card_no}] "${data.description}" (${data.zone}, ${data.status})`
      );

      setEditingCard(null);
    } catch (err) {
      setErrorMsg(err.message || '카드 수정 중 오류가 발생했습니다.');
    } finally {
      setUpdatingCard(false);
    }
  }

  async function handleCreateSingleCard(e) {
    e.preventDefault();
    const cardNo = formData.card_no.trim();
    const desc = formData.description.trim();

    if (!cardNo || !desc) {
      setErrorMsg('Card No.와 작업 설명은 필수 입력 항목입니다.');
      return;
    }

    if (formData.cardType === 'CHILD' && !formData.parent_id) {
      setErrorMsg('하위 카드(-SM1~4)를 등록하려면 소속될 상위 -SM 카드를 선택해 주세요.');
      return;
    }

    setSubmittingCard(true);
    setErrorMsg('');

    try {
      const nextSortOrder =
        cards.reduce((max, c) => Math.max(max, Number(c.sort_order) || 0), 0) + 1;

      const payload = {
        card_no: cardNo,
        parent_id: formData.cardType === 'CHILD' ? formData.parent_id : null,
        zone: formData.zone,
        sta: formData.sta.trim() || null,
        bl: formData.bl.trim() || null,
        description: desc,
        status: formData.status,
        plan_start: formData.plan_start || null,
        plan_end: formData.plan_end || null,
        sort_order: nextSortOrder,
        note: '',
      };

      const { data, error } = await supabase
        .from('job_cards')
        .insert(payload)
        .select()
        .single();

      if (error) throw error;

      setCards((prev) => [...prev, data]);
      setNoteDrafts((prev) => ({ ...prev, [data.id]: '' }));

      if (data.parent_id) {
        setExpandedParents((prev) => ({ ...prev, [data.parent_id]: true }));
      } else {
        setExpandedParents((prev) => ({ ...prev, [data.id]: true }));
      }

      await addLog(
        data,
        'CREATE',
        `${data.parent_id ? '하위 카드' : '상위 카드'} 등록: "${data.description}" (${data.zone})`
      );

      setFormData((prev) => ({
        ...EMPTY_FORM,
        cardType: prev.cardType,
        parent_id: prev.parent_id,
        zone: prev.zone,
      }));
      setIsAddModalOpen(false);
    } catch (err) {
      setErrorMsg(err.message || '카드 등록 중 오류가 발생했습니다.');
    } finally {
      setSubmittingCard(false);
    }
  }

  async function handleCreateBulkCards(e) {
    e.preventDefault();
    const lines = bulkText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      setErrorMsg('붙여넣을 카드 데이터를 입력해 주세요.');
      return;
    }

    setSubmittingCard(true);
    setErrorMsg('');

    try {
      const parentByNo = new Map();
      cards
        .filter((c) => !c.parent_id)
        .forEach((p) => parentByNo.set(p.card_no.toLowerCase(), p.id));

      const baseOrder =
        cards.reduce((max, c) => Math.max(max, Number(c.sort_order) || 0), 0) + 1;

      const payloads = lines.map((line, idx) => {
        const cols = line.includes('\t')
          ? line.split('\t').map((s) => s.trim())
          : line.split(',').map((s) => s.trim());

        const cardNo = cols[0] || `CARD-${baseOrder + idx}`;
        const description = cols[1] || cardNo;
        const sta = cols[2] || null;
        const bl = cols[3] || null;
        const explicitParentNo = (cols[4] || '').toLowerCase();

        let resolvedParentId = null;
        if (explicitParentNo && parentByNo.has(explicitParentNo)) {
          resolvedParentId = parentByNo.get(explicitParentNo);
        } else {
          const match = cardNo.match(/^(SM\d*)-(.+)$/i);
          if (match && /^SM\d+$/i.test(match[1])) {
            const inferredParentNo = `SM-${match[2]}`.toLowerCase();
            if (parentByNo.has(inferredParentNo)) {
              resolvedParentId = parentByNo.get(inferredParentNo);
            }
          }
        }

        return {
          card_no: cardNo,
          parent_id: resolvedParentId,
          zone: bulkZone,
          sta,
          bl,
          description,
          status: '대기',
          sort_order: baseOrder + idx,
          note: '',
        };
      });

      const { data, error } = await supabase
        .from('job_cards')
        .insert(payloads)
        .select();

      if (error) throw error;

      const inserted = data || [];
      setCards((prev) => [...prev, ...inserted]);
      setNoteDrafts((prev) => {
        const next = { ...prev };
        inserted.forEach((c) => {
          next[c.id] = '';
        });
        return next;
      });

      if (inserted.length > 0) {
        await addLog(
          inserted[0],
          'BULK_CREATE',
          `일괄 등록 ${inserted.length}건 (${bulkZone})`
        );
      }

      setBulkText('');
      setIsAddModalOpen(false);
    } catch (err) {
      setErrorMsg(err.message || '일괄 등록 중 오류가 발생했습니다.');
    } finally {
      setSubmittingCard(false);
    }
  }

  async function handleToggleChecklist(item, parentCard) {
    const nextDone = !item.is_done;
    const { error } = await supabase
      .from('card_checklist_items')
      .update({
        is_done: nextDone,
        completed_at: nextDone ? new Date().toISOString() : null,
      })
      .eq('id', item.id);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    const updatedChecklist = checklist.map((i) =>
      i.id === item.id ? { ...i, is_done: nextDone } : i
    );
    setChecklist(updatedChecklist);

    const cardItems = updatedChecklist.filter((i) => i.card_id === parentCard.id);
    const doneCnt = cardItems.filter((i) => i.is_done).length;
    const pct = cardItems.length > 0 ? Math.round((doneCnt / cardItems.length) * 100) : 0;

    if (pct === 100 && parentCard.status !== 'Closed') {
      await supabase
        .from('job_cards')
        .update({ status: 'Closed', updated_at: new Date().toISOString() })
        .eq('id', parentCard.id);
      setCards((prev) =>
        prev.map((c) => (c.id === parentCard.id ? { ...c, status: 'Closed' } : c))
      );
    }

    await addLog(
      parentCard,
      'CHECKLIST',
      `${nextDone ? '완료 체크' : '체크 해제'}: "${item.title}" (${doneCnt}/${cardItems.length}, ${pct}%)`
    );
  }

  async function handleAddChecklistItem(e, card) {
    e.preventDefault();
    const title = (newItemText[card.id] || '').trim();
    if (!title) return;

    const currentItems = checklist.filter((i) => i.card_id === card.id);
    const { data, error } = await supabase
      .from('card_checklist_items')
      .insert({
        card_id: card.id,
        title,
        is_done: false,
        sort_order: currentItems.length + 1,
      })
      .select()
      .single();

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    setChecklist((prev) => [...prev, data]);
    setNewItemText((prev) => ({ ...prev, [card.id]: '' }));
    await addLog(card, 'CHECKLIST', `세부 항목 추가: "${title}"`);
  }

  async function handleStatusChange(card, nextStatus) {
    const patch = {
      status: nextStatus,
      updated_at: new Date().toISOString(),
    };
    const todayStr = new Date().toISOString().slice(0, 10);
    if (nextStatus === '진행중' && !card.actual_start) patch.actual_start = todayStr;
    if (nextStatus === 'Hold') patch.hold_start = todayStr;
    if (nextStatus === 'Closed') patch.close_date = todayStr;

    const { error } = await supabase.from('job_cards').update(patch).eq('id', card.id);
    if (error) {
      setErrorMsg(error.message);
      return;
    }

    setCards((prev) => prev.map((c) => (c.id === card.id ? { ...c, ...patch } : c)));
    await addLog(card, 'STATUS', `상태 변경: ${card.status} → ${nextStatus}`);
  }

  async function handleSaveNote(card) {
    const nextNote = noteDrafts[card.id] ?? '';
    const { error } = await supabase
      .from('job_cards')
      .update({ note: nextNote, updated_at: new Date().toISOString() })
      .eq('id', card.id);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    setCards((prev) => prev.map((c) => (c.id === card.id ? { ...c, note: nextNote } : c)));
    await addLog(card, 'NOTE', `노트 저장: ${nextNote || '(내용 비움)'}`);
  }

  const allParentCards = useMemo(
    () => cards.filter((c) => !c.parent_id),
    [cards]
  );

  const parentCards = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return allParentCards.filter((p) => {
      const zoneOk = selectedZone === '전체' || p.zone === selectedZone;
      if (!zoneOk) return false;
      if (!q) return true;

      const children = cards.filter((ch) => ch.parent_id === p.id);
      const matchParent =
        p.card_no.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        (p.sta || '').toLowerCase().includes(q);
      const matchChild = children.some(
        (ch) =>
          ch.card_no.toLowerCase().includes(q) ||
          ch.description.toLowerCase().includes(q) ||
          (ch.sta || '').toLowerCase().includes(q)
      );
      return matchParent || matchChild;
    });
  }, [allParentCards, cards, selectedZone, searchText]);

  const ganttRange = useMemo(() => {
    const dated = cards.filter((c) => c.plan_start && c.plan_end);
    if (dated.length === 0) {
      return { start: new Date('2026-07-01'), end: new Date('2026-07-31'), totalDays: 31 };
    }
    const starts = dated.map((c) => new Date(c.plan_start).getTime());
    const ends = dated.map((c) => new Date(c.plan_end).getTime());
    const minDate = new Date(Math.min(...starts));
    const maxDate = new Date(Math.max(...ends));
    minDate.setDate(minDate.getDate() - 2);
    maxDate.setDate(maxDate.getDate() + 3);
    const totalDays = Math.max(7, Math.ceil((maxDate - minDate) / (1000 * 60 * 60 * 24)));
    return { start: minDate, end: maxDate, totalDays };
  }, [cards]);

  function getBarStyle(planStart, planEnd) {
    if (!planStart || !planEnd) {
      return { left: '5%', width: '25%' };
    }
    const s = new Date(planStart);
    const e = new Date(planEnd);
    const dayMs = 1000 * 60 * 60 * 24;
    const offsetDays = Math.max(0, (s - ganttRange.start) / dayMs);
    const spanDays = Math.max(1.5, (e - s) / dayMs + 1);
    const leftPct = Math.min(95, (offsetDays / ganttRange.totalDays) * 100);
    const widthPct = Math.max(4, Math.min(100 - leftPct, (spanDays / ganttRange.totalDays) * 100));
    return { left: `${leftPct}%`, width: `${widthPct}%` };
  }

  function setAllGanttExpanded(expand) {
    const next = {};
    parentCards.forEach((p) => {
      next[p.id] = expand;
    });
    setExpandedParents((prev) => ({ ...prev, ...next }));
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 bg-white border-b border-slate-200 px-4 py-3">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-slate-900">
              B777 P2F Sec 44–45 작업카드 & 공정 관리
            </h1>
            <p className="text-xs text-slate-500">
              -SM → -SM1~4 → 세부 체크리스트 실시간 진행률 롤업 (Supabase 연동)
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openAddModal()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold rounded-lg bg-blue-600 text-white hover:bg-blue-700 shadow-2xs"
            >
              <Plus className="w-3.5 h-3.5" />
              카드 등록
            </button>

            <button
              type="button"
              onClick={fetchAllData}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              새로고침
            </button>
          </div>
        </div>

        <div className="max-w-6xl mx-auto mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl bg-slate-100 p-1">
            <button
              onClick={() => setActiveTab('cards')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                activeTab === 'cards' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              작업카드
            </button>
            <button
              onClick={() => setActiveTab('gantt')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                activeTab === 'gantt' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              <GanttChartSquare className="w-3.5 h-3.5" />
              간트차트
            </button>
            <button
              onClick={() => setActiveTab('timeline')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                activeTab === 'timeline' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              타임라인 ({logs.length})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              {ZONES.map((z) => (
                <button
                  key={z}
                  onClick={() => setSelectedZone(z)}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium border ${
                    selectedZone === z
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {z}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Card No., STA, 설명 검색"
                className="pl-8 pr-3 py-1 text-xs rounded-lg border border-slate-200 bg-white focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-4 pb-24">
        {errorMsg && (
          <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg('')}
              className="text-red-500 hover:text-red-700"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {loading ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500">
            Supabase에서 작업카드 데이터를 불러오는 중입니다...
          </div>
        ) : activeTab === 'cards' ? (
          <div className="space-y-4">
            {parentCards.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-3">
                <p className="text-sm text-slate-500">
                  표시할 -SM 작업카드가 없습니다. 우측 상단 또는 아래 버튼으로 카드를 등록해 보세요.
                </p>
                <button
                  type="button"
                  onClick={() => openAddModal()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-blue-600 text-white hover:bg-blue-700"
                >
                  <Plus className="w-4 h-4" />
                  첫 작업카드 등록하기
                </button>
              </div>
            ) : (
              parentCards.map((parent) => {
                const children = cards.filter((c) => c.parent_id === parent.id);
                const parentPct = calcCardProgress(parent.id, cards, checklist);
                const isParentOpen = expandedParents[parent.id] ?? true;

                return (
                  <section
                    key={parent.id}
                    className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden"
                  >
                    <div className="p-4 bg-slate-50/70 border-b border-slate-100">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex items-start gap-2">
                          <button
                            onClick={() =>
                              setExpandedParents((prev) => ({
                                ...prev,
                                [parent.id]: !isParentOpen,
                              }))
                            }
                            className="mt-0.5 p-1 rounded-lg hover:bg-slate-200/70 text-slate-600"
                            title="하위 SM1~4 접기/펼치기"
                          >
                            {isParentOpen ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronRight className="w-4 h-4" />
                            )}
                          </button>
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-slate-900 text-white">
                                {parent.card_no}
                              </span>
                              <span className="text-xs font-medium text-blue-700 bg-blue-50 px-2 py-0.5 rounded">
                                {parent.zone}
                              </span>
                              {parent.sta && (
                                <span className="text-xs text-slate-500">{parent.sta}</span>
                              )}
                              {parent.bl && (
                                <span className="text-xs text-slate-500">{parent.bl}</span>
                              )}
                              <span
                                className={`text-xs px-2 py-0.5 rounded-full border font-medium ${
                                  STATUS_BADGE[parent.status] || STATUS_BADGE['진행중']
                                }`}
                              >
                                {parent.status}
                              </span>
                            </div>
                            <h2 className="mt-1 text-sm font-bold text-slate-900">
                              {parent.description}
                            </h2>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 w-full sm:w-auto">
                          <button
                            type="button"
                            onClick={() =>
                              openAddModal({
                                cardType: 'CHILD',
                                parent_id: parent.id,
                                zone: parent.zone || 'Center Tank',
                                sta: parent.sta || '',
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 shrink-0"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            하위 SM 추가
                          </button>

                          <button
                            type="button"
                            onClick={() => openEditModal(parent)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 shrink-0"
                            title="상위 카드 수정"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            수정
                          </button>

                          <div className="flex-1 sm:w-44">
                            <div className="flex justify-between text-xs mb-1">
                              <span className="text-slate-500 font-medium">
                                상위 -SM 진행률 ({children.length}개 하위)
                              </span>
                              <span className="font-bold text-blue-700">{parentPct}%</span>
                            </div>
                            <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-blue-600 transition-all duration-300"
                                style={{ width: `${parentPct}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    {isParentOpen && (
                      <div className="p-4 space-y-3">
                        {children.length === 0 ? (
                          <p className="text-xs text-slate-400">
                            등록된 하위 -SM1~4 카드가 없습니다.
                          </p>
                        ) : (
                          children.map((child) => {
                            const childPct = calcCardProgress(child.id, cards, checklist);
                            const items = checklist.filter((i) => i.card_id === child.id);
                            const doneCnt = items.filter((i) => i.is_done).length;
                            const isCheckOpen = expandedChecklistCards[child.id] ?? true;

                            return (
                              <div
                                key={child.id}
                                className="rounded-xl border border-slate-200 p-3.5 bg-white"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div>
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono text-xs font-semibold text-slate-800">
                                        {child.card_no}
                                      </span>
                                      {child.sta && (
                                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                          {child.sta}
                                        </span>
                                      )}
                                      {child.bl && (
                                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                          {child.bl}
                                        </span>
                                      )}
                                      <span
                                        className={`text-[11px] px-2 py-0.5 rounded-full border font-medium ${
                                          STATUS_BADGE[child.status] || STATUS_BADGE['진행중']
                                        }`}
                                      >
                                        {child.status}
                                      </span>
                                    </div>
                                    <p className="text-xs font-medium text-slate-700 mt-1">
                                      {child.description}
                                    </p>
                                  </div>

                                  <div className="flex items-center gap-2">
                                    <select
                                      value={child.status}
                                      onChange={(e) => handleStatusChange(child, e.target.value)}
                                      className="text-xs border border-slate-200 rounded-lg px-2 py-1 bg-white"
                                    >
                                      {STATUS_OPTIONS.map((st) => (
                                        <option key={st} value={st}>
                                          {st}
                                        </option>
                                      ))}
                                    </select>

                                    <button
                                      onClick={() =>
                                        setExpandedChecklistCards((prev) => ({
                                          ...prev,
                                          [child.id]: !isCheckOpen,
                                        }))
                                      }
                                      className="text-xs px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 font-medium text-slate-700"
                                    >
                                      체크리스트 ({doneCnt}/{items.length})
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => openEditModal(child)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700"
                                      title="하위 카드 수정"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                      수정
                                    </button>
                                  </div>
                                </div>

                                <div className="mt-2.5 flex items-center gap-2.5">
                                  <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                                    <div
                                      className="h-full bg-emerald-500 transition-all duration-300"
                                      style={{ width: `${childPct}%` }}
                                    />
                                  </div>
                                  <span className="text-xs font-bold text-slate-800 w-10 text-right">
                                    {childPct}%
                                  </span>
                                </div>

                                {isCheckOpen && (
                                  <div className="mt-3 pt-3 border-t border-slate-100 space-y-2">
                                    {items.map((item) => (
                                      <button
                                        key={item.id}
                                        type="button"
                                        onClick={() => handleToggleChecklist(item, child)}
                                        className="w-full flex items-center gap-2 text-left px-2 py-1.5 rounded-lg hover:bg-slate-50 text-xs"
                                      >
                                        {item.is_done ? (
                                          <CheckSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                                        ) : (
                                          <Square className="w-4 h-4 text-slate-400 shrink-0" />
                                        )}
                                        <span
                                          className={
                                            item.is_done
                                              ? 'line-through text-slate-400'
                                              : 'text-slate-700'
                                          }
                                        >
                                          {item.title}
                                        </span>
                                      </button>
                                    ))}

                                    <form
                                      onSubmit={(e) => handleAddChecklistItem(e, child)}
                                      className="flex items-center gap-2 pt-1"
                                    >
                                      <input
                                        type="text"
                                        value={newItemText[child.id] || ''}
                                        onChange={(e) =>
                                          setNewItemText((prev) => ({
                                            ...prev,
                                            [child.id]: e.target.value,
                                          }))
                                        }
                                        placeholder="새 세부 작업 항목 입력..."
                                        className="flex-1 text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 focus:outline-none focus:border-blue-500"
                                      />
                                      <button
                                        type="submit"
                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
                                      >
                                        <Plus className="w-3.5 h-3.5" />
                                        추가
                                      </button>
                                    </form>

                                    <div className="flex items-center gap-2 pt-1">
                                      <input
                                        type="text"
                                        value={noteDrafts[child.id] ?? ''}
                                        onChange={(e) =>
                                          setNoteDrafts((prev) => ({
                                            ...prev,
                                            [child.id]: e.target.value,
                                          }))
                                        }
                                        placeholder="현장 메모 / 자재·Hold 사유"
                                        className="flex-1 text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50/70"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => handleSaveNote(child)}
                                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
                                      >
                                        메모 저장
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </section>
                );
              })
            )}
          </div>
        ) : activeTab === 'gantt' ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  계층형 간트차트 (-SM 접기/펼치기)
                </h2>
                <p className="text-xs text-slate-500">
                  화살표를 눌러 -SM1~4 하위 일정 막대를 접거나 펼칠 수 있습니다.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setAllGanttExpanded(true)}
                  className="px-2.5 py-1 text-xs rounded-lg border border-slate-200 hover:bg-slate-50"
                >
                  모두 펼치기
                </button>
                <button
                  onClick={() => setAllGanttExpanded(false)}
                  className="px-2.5 py-1 text-xs rounded-lg border border-slate-200 hover:bg-slate-50"
                >
                  모두 접기
                </button>
              </div>
            </div>

            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {parentCards.map((parent) => {
                const children = cards.filter((c) => c.parent_id === parent.id);
                const parentPct = calcCardProgress(parent.id, cards, checklist);
                const isOpen = expandedParents[parent.id] ?? true;
                const pBar = getBarStyle(parent.plan_start, parent.plan_end);

                return (
                  <React.Fragment key={parent.id}>
                    <div className="grid grid-cols-1 md:grid-cols-12 items-center bg-slate-50 px-3 py-2.5 gap-2">
                      <div className="md:col-span-5 flex items-center gap-2 min-w-0">
                        <button
                          onClick={() =>
                            setExpandedParents((prev) => ({
                              ...prev,
                              [parent.id]: !isOpen,
                            }))
                          }
                          className="p-1 rounded hover:bg-slate-200 text-slate-700"
                        >
                          {isOpen ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </button>
                        <div className="truncate">
                          <span className="font-mono text-xs font-bold text-slate-900">
                            {parent.card_no}
                          </span>
                          <span className="ml-2 text-xs text-slate-500">
                            {parent.description}
                          </span>
                        </div>
                      </div>

                      <div className="md:col-span-7 relative h-6 bg-slate-200/70 rounded-lg overflow-hidden">
                        <div
                          className="absolute top-0 bottom-0 bg-blue-600/25 border border-blue-600 rounded-lg flex items-center px-2"
                          style={pBar}
                        >
                          <div
                            className="h-full bg-blue-600 rounded-md opacity-80"
                            style={{ width: `${parentPct}%` }}
                          />
                          <span className="ml-1.5 text-[11px] font-bold text-slate-900 whitespace-nowrap">
                            {parentPct}% ({parent.plan_start || '-'} ~ {parent.plan_end || '-'})
                          </span>
                        </div>
                      </div>
                    </div>

                    {isOpen &&
                      children.map((child) => {
                        const childPct = calcCardProgress(child.id, cards, checklist);
                        const cBar = getBarStyle(child.plan_start, child.plan_end);

                        return (
                          <div
                            key={child.id}
                            className="grid grid-cols-1 md:grid-cols-12 items-center bg-white px-3 py-2 pl-9 gap-2"
                          >
                            <div className="md:col-span-5 truncate text-xs">
                              <span className="font-mono font-semibold text-slate-700">
                                {child.card_no}
                              </span>
                              <span className="ml-2 text-slate-500">{child.description}</span>
                            </div>

                            <div className="md:col-span-7 relative h-5 bg-slate-100 rounded-md overflow-hidden">
                              <div
                                className="absolute top-0 bottom-0 bg-emerald-500/25 border border-emerald-600 rounded-md flex items-center px-1.5"
                                style={cBar}
                              >
                                <span className="text-[10px] font-semibold text-slate-800 whitespace-nowrap">
                                  {childPct}% · {child.status}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <h2 className="text-sm font-bold text-slate-900 mb-3">작업 진행 타임라인</h2>
            {logs.length === 0 ? (
              <p className="text-xs text-slate-500">
                아직 기록된 이력이 없습니다. 체크리스트를 누르거나 상태·메모를 저장해 보세요.
              </p>
            ) : (
              <ul className="space-y-2.5">
                {logs.map((log) => (
                  <li
                    key={log.id}
                    className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs"
                  >
                    <div>
                      <span className="font-mono font-bold text-blue-700 mr-2">
                        {log.card_no}
                      </span>
                      <span className="text-slate-800">{log.detail}</span>
                    </div>
                    <span className="text-[11px] text-slate-400">
                      {log.created_at ? new Date(log.created_at).toLocaleString('ko-KR') : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </main>

      {/* 모바일/브라우저 플로팅 등록 버튼 */}
      <button
        type="button"
        onClick={() => openAddModal()}
        className="fixed bottom-5 right-5 z-30 inline-flex items-center gap-1.5 px-4 py-3 rounded-full bg-blue-600 text-white text-xs font-bold shadow-lg hover:bg-blue-700 active:scale-95 transition"
      >
        <Plus className="w-4 h-4" />
        카드 등록
      </button>

      {/* 작업카드 등록 모달 (단건 + 대량 붙여넣기) */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 p-0 sm:p-4">
          <div className="w-full max-w-xl bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200 shadow-2xl max-h-[92vh] overflow-y-auto p-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-base font-bold text-slate-900">작업카드 등록</h2>
                <p className="text-xs text-slate-500">
                  Supabase `job_cards` 테이블에 즉시 저장됩니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsAddModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl my-4">
              <button
                type="button"
                onClick={() => setAddMode('single')}
                className={`py-2 rounded-lg text-xs font-semibold transition ${
                  addMode === 'single'
                    ? 'bg-white text-blue-700 shadow-2xs'
                    : 'text-slate-600'
                }`}
              >
                단건 직접 등록
              </button>
              <button
                type="button"
                onClick={() => setAddMode('bulk')}
                className={`inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition ${
                  addMode === 'bulk'
                    ? 'bg-white text-blue-700 shadow-2xs'
                    : 'text-slate-600'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                엑셀/텍스트 붙여넣기
              </button>
            </div>

            {addMode === 'single' ? (
              <form onSubmit={handleCreateSingleCard} className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      카드 계층 구분
                    </label>
                    <select
                      value={formData.cardType}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, cardType: e.target.value }))
                      }
                      className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2.5 bg-white"
                    >
                      <option value="PARENT">상위 카드 (-SM)</option>
                      <option value="CHILD">하위 카드 (-SM1~4)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Card No. *
                    </label>
                    <input
                      type="text"
                      value={formData.card_no}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, card_no: e.target.value }))
                      }
                      placeholder="예: SM-4401 또는 SM1-4401"
                      className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2.5 focus:outline-none focus:border-blue-500"
                      required
                    />
                  </div>
                </div>

                {formData.cardType === 'CHILD' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      소속 상위 -SM 카드 *
                    </label>
                    <select
                      value={formData.parent_id}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, parent_id: e.target.value }))
                      }
                      className="w-full text-xs border border-blue-200 bg-blue-50/40 rounded-xl px-3 py-2.5"
                    >
                      <option value="">상위 -SM 카드를 선택하세요</option>
                      {allParentCards.map((p) => (
                        <option key={p.id} value={p.id}>
                          [{p.card_no}] {p.description} ({p.zone})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    작업 설명 (Description) *
                  </label>
                  <input
                    type="text"
                    value={formData.description}
                    onChange={(e) =>
                      setFormData((prev) => ({ ...prev, description: e.target.value }))
                    }
                    placeholder="예: STA 1020 Frame Web Trimming & Sealant"
                    className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2.5 focus:outline-none focus:border-blue-500"
                    required
                  />
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Zone
                    </label>
                    <select
                      value={formData.zone}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, zone: e.target.value }))
                      }
                      className="w-full text-xs border border-slate-200 rounded-xl px-2.5 py-2.5 bg-white"
                    >
                      {REGISTER_ZONES.map((z) => (
                        <option key={z} value={z}>
                          {z}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      STA
                    </label>
                    <input
                      type="text"
                      value={formData.sta}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, sta: e.target.value }))
                      }
                      placeholder="예: STA 1020"
                      className="w-full text-xs border border-slate-200 rounded-xl px-2.5 py-2.5"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      BL
                    </label>
                    <input
                      type="text"
                      value={formData.bl}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, bl: e.target.value }))
                      }
                      placeholder="예: BL L12"
                      className="w-full text-xs border border-slate-200 rounded-xl px-2.5 py-2.5"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      초기 상태
                    </label>
                    <select
                      value={formData.status}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, status: e.target.value }))
                      }
                      className="w-full text-xs border border-slate-200 rounded-xl px-2.5 py-2.5 bg-white"
                    >
                      {STATUS_OPTIONS.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      계획 시작일
                    </label>
                    <input
                      type="date"
                      value={formData.plan_start}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, plan_start: e.target.value }))
                      }
                      className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      계획 종료일
                    </label>
                    <input
                      type="date"
                      value={formData.plan_end}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, plan_end: e.target.value }))
                      }
                      className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2"
                    />
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setIsAddModalOpen(false)}
                    className="px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    취소
                  </button>
                  <button
                    type="submit"
                    disabled={submittingCard}
                    className="px-5 py-2.5 rounded-xl bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 disabled:opacity-50"
                  >
                    {submittingCard ? '저장 중...' : '카드 등록'}
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleCreateBulkCards} className="space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700">
                    일괄 적용 Zone
                  </label>
                  <select
                    value={bulkZone}
                    onChange={(e) => setBulkZone(e.target.value)}
                    className="text-xs border border-slate-200 rounded-lg px-3 py-1.5 bg-white"
                  >
                    {REGISTER_ZONES.map((z) => (
                      <option key={z} value={z}>
                        {z}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-[11px] text-slate-600 leading-relaxed">
                  한 줄에 카드 1건씩 입력하세요. 엑셀 복사(탭 구분) 또는 쉼표(,) 구분 모두 지원합니다.
                  <br />
                  형식: <span className="font-mono font-semibold">Card No. | 작업설명 | STA | BL | 상위Card No.(선택)</span>
                </div>

                <textarea
                  rows={7}
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  placeholder={`SM-4402	Upper Deck Floor Panel Mod	STA 1040	BL L10\nSM1-4402	Web Trimming & Fastener Install	STA 1040	BL L10	SM-4402`}
                  className="w-full text-xs font-mono border border-slate-200 rounded-xl p-3 focus:outline-none focus:border-blue-500"
                />

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setIsAddModalOpen(false)}
                    className="px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    취소
                  </button>
                  <button
                    type="submit"
                    disabled={submittingCard}
                    className="px-5 py-2.5 rounded-xl bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 disabled:opacity-50"
                  >
                    {submittingCard ? '일괄 저장 중...' : '일괄 등록하기'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* 작업카드 수정 모달 */}
      {editingCard && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 p-0 sm:p-4">
          <div className="w-full max-w-xl bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200 shadow-2xl max-h-[92vh] overflow-y-auto p-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  작업카드 수정 ({editingCard.card_no})
                </h2>
                <p className="text-xs text-slate-500">
                  수정 후 저장하면 DB와 화면에 즉시 반영됩니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingCard(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateCard} className="space-y-3.5 mt-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    카드 계층 구분
                  </label>
                  <select
                    value={editFormData.cardType}
                    onChange={(e) =>
                      setEditFormData((prev) => ({
                        ...prev,
                        cardType: e.target.value,
                        parent_id:
                          e.target.value === 'CHILD'
                            ? prev.parent_id ||
                              allParentCards.find((p) => p.id !== editingCard.id)?.id ||
                              ''
                            : '',
                      }))
                    }
                    className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2.5 bg-white"
                  >
                    <option value="PARENT">상위 카드 (-SM)</option>
                    <option value="CHILD">하위 카드 (-SM1~4)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Card No. *
                  </label>
                  <input
                    type="text"
                    value={editFormData.card_no}
                    onChange={(e) =>
                      setEditFormData((prev) => ({ ...prev, card_no: e.target.value }))
                    }
                    className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2.5 focus:outline-none focus:border-blue-500"
                    required
                  />
                </div>
              </div>

              {editFormData.cardType === 'CHILD' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    소속 상위 -SM 카드 *
                  </label>
                  <select
                    value={editFormData.parent_id}
                    onChange={(e) =>
                      setEditFormData((prev) => ({ ...prev, parent_id: e.target.value }))
                    }
                    className="w-full text-xs border border-blue-200 bg-blue-50/40 rounded-xl px-3 py-2.5"
                  >
                    <option value="">상위 -SM 카드를 선택하세요</option>
                    {allParentCards
                      .filter((p) => p.id !== editingCard.id)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          [{p.card_no}] {p.description} ({p.zone})
                        </option>
                      ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  작업 설명 (Description) *
                </label>
                <input
                  type="text"
                  value={editFormData.description}
                  onChange={(e) =>
                    setEditFormData((prev) => ({ ...prev, description: e.target.value }))
                  }
                  className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2.5 focus:outline-none focus:border-blue-500"
                  required
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Zone
                  </label>
                  <select
                    value={editFormData.zone}
                    onChange={(e) =>
                      setEditFormData((prev) => ({ ...prev, zone: e.target.value }))
                    }
                    className="w-full text-xs border border-slate-200 rounded-xl px-2.5 py-2.5 bg-white"
                  >
                    {REGISTER_ZONES.map((z) => (
                      <option key={z} value={z}>
                        {z}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    STA
                  </label>
                  <input
                    type="text"
                    value={editFormData.sta}
                    onChange={(e) =>
                      setEditFormData((prev) => ({ ...prev, sta: e.target.value }))
                    }
                    className="w-full text-xs border border-slate-200 rounded-xl px-2.5 py-2.5"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    BL
                  </label>
                  <input
                    type="text"
                    value={editFormData.bl}
                    onChange={(e) =>
                      setEditFormData((prev) => ({ ...prev, bl: e.target.value }))
                    }
                    className="w-full text-xs border border-slate-200 rounded-xl px-2.5 py-2.5"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    상태
                  </label>
                  <select
                    value={editFormData.status}
                    onChange={(e) =>
                      setEditFormData((prev) => ({ ...prev, status: e.target.value }))
                    }
                    className="w-full text-xs border border-slate-200 rounded-xl px-2.5 py-2.5 bg-white"
                  >
                    {STATUS_OPTIONS.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    계획 시작일
                  </label>
                  <input
                    type="date"
                    value={editFormData.plan_start}
                    onChange={(e) =>
                      setEditFormData((prev) => ({ ...prev, plan_start: e.target.value }))
                    }
                    className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    계획 종료일
                  </label>
                  <input
                    type="date"
                    value={editFormData.plan_end}
                    onChange={(e) =>
                      setEditFormData((prev) => ({ ...prev, plan_end: e.target.value }))
                    }
                    className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingCard(null)}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={updatingCard}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 disabled:opacity-50"
                >
                  {updatingCard ? '수정 저장 중...' : '수정 저장'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}