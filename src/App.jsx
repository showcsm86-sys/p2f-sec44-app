import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from './lib/supabase';
import { MASTER_S4_SM_CARDS } from './data/masterS4Cards';

const DEFAULT_AIRCRAFTS = ['1호기', '2호기'];
const STATUS_OPTIONS = ['대기', '진행중', 'Hold', 'QA대기', 'Closed'];
const ZONE_OPTIONS = ['전체', 'Center Tank', 'Pressure Deck', 'Wheel Well'];
const STORAGE_AIRCRAFT_KEY = 'p2f_sec44_aircraft_list_v1';
const STORAGE_BACKUP_KEY = 'p2f_sec44_aircraft_backups_v1';

export default function App() {
  const [aircraftList, setAircraftList] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_AIRCRAFT_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch {
      // 무시하고 기본값 사용
    }
    return DEFAULT_AIRCRAFTS;
  });

  const [backups, setBackups] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_BACKUP_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // 무시
    }
    return [];
  });

  const [activeAircraft, setActiveAircraft] = useState(() => aircraftList[0] || '1호기');
  const [newAircraftName, setNewAircraftName] = useState('');

  const [cards, setCards] = useState([]);
  const [checklists, setChecklists] = useState({});
  const [logs, setLogs] = useState([]);

  const [zoneFilter, setZoneFilter] = useState('전체');
  const [statusFilter, setStatusFilter] = useState('전체');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCardId, setSelectedCardId] = useState(null);

  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [deletingAircraft, setDeletingAircraft] = useState(false);
  const [restoringId, setRestoringId] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [newChecklistTitle, setNewChecklistTitle] = useState('');
  const [newChildForm, setNewChildForm] = useState({
    parent_id: '',
    card_no: '',
    description: '',
    zone: 'Center Tank',
    sta: '',
    bl: '',
  });

  const saveAircraftList = useCallback((nextList) => {
    const cleaned = Array.from(
      new Set(nextList.map((item) => String(item || '').trim()).filter(Boolean))
    );
    if (cleaned.length === 0) return;
    setAircraftList(cleaned);
    try {
      localStorage.setItem(STORAGE_AIRCRAFT_KEY, JSON.stringify(cleaned));
    } catch {
      // 저장소 제한 시 무시
    }
  }, []);

  const saveBackups = useCallback((nextBackups) => {
    setBackups(nextBackups);
    try {
      localStorage.setItem(STORAGE_BACKUP_KEY, JSON.stringify(nextBackups));
    } catch {
      // 저장소 제한 시 무시
    }
  }, []);

  // 새 호기(3호기, 4호기 등) 창 추가
  const handleAddAircraft = (e) => {
    e.preventDefault();
    setErrorMsg('');
    setNoticeMsg('');
    const name = newAircraftName.trim();
    if (!name) return;

    const updated = Array.from(new Set([...aircraftList, name]));
    saveAircraftList(updated);
    setActiveAircraft(name);
    setNewAircraftName('');
    setNoticeMsg(`'${name}' 전용 작업창이 추가되었습니다.`);
  };

  // 호기 삭제 전 데이터 백업 스냅샷 생성
  const createAircraftBackupSnapshot = async (targetAircraft) => {
    const { data: targetCards, error: cardErr } = await supabase
      .from('job_cards')
      .select('*')
      .eq('aircraft_no', targetAircraft);
    if (cardErr) throw cardErr;

    const cardIds = (targetCards || []).map((c) => c.id);
    let targetItems = [];
    if (cardIds.length > 0) {
      const { data: itemRows, error: itemErr } = await supabase
        .from('card_checklist_items')
        .select('*')
        .in('card_id', cardIds);
      if (itemErr) throw itemErr;
      targetItems = itemRows || [];
    }

    const { data: targetLogs, error: logErr } = await supabase
      .from('activity_logs')
      .select('*')
      .eq('aircraft_no', targetAircraft);
    if (logErr) throw logErr;

    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      aircraft_no: targetAircraft,
      saved_at: new Date().toISOString(),
      card_count: (targetCards || []).length,
      checklist_count: targetItems.length,
      log_count: (targetLogs || []).length,
      data: {
        cards: targetCards || [],
        checklist_items: targetItems,
        logs: targetLogs || [],
      },
    };
  };

  // 호기 삭제 (경고 확인 + 자동 백업 + DB 삭제)
  const handleDeleteAircraft = async (targetAircraft) => {
    if (DEFAULT_AIRCRAFTS.includes(targetAircraft)) {
      setErrorMsg(`${targetAircraft}는 기본 호기이므로 삭제할 수 없습니다.`);
      return;
    }

    const confirmed = window.confirm(
      `[경고] '${targetAircraft}' 작업창과 해당 호기에 등록된 작업카드·체크리스트·활동 로그가 삭제됩니다.\n\n삭제 직전 백업이 자동 저장되지만, 정말 '${targetAircraft}'를 삭제하시겠습니까?`
    );
    if (!confirmed) return;

    setDeletingAircraft(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const snapshot = await createAircraftBackupSnapshot(targetAircraft);
      const nextBackups = [snapshot, ...backups].slice(0, 15);
      saveBackups(nextBackups);

      const { error: delCardsErr } = await supabase
        .from('job_cards')
        .delete()
        .eq('aircraft_no', targetAircraft);
      if (delCardsErr) throw delCardsErr;

      const { error: delLogsErr } = await supabase
        .from('activity_logs')
        .delete()
        .eq('aircraft_no', targetAircraft);
      if (delLogsErr) throw delLogsErr;

      const remaining = aircraftList.filter((ac) => ac !== targetAircraft);
      const finalList = remaining.length > 0 ? remaining : DEFAULT_AIRCRAFTS;
      saveAircraftList(finalList);

      if (activeAircraft === targetAircraft) {
        setActiveAircraft(finalList[0]);
      }

      setNoticeMsg(
        `'${targetAircraft}'가 삭제되었습니다. (카드 ${snapshot.card_count}건 백업 저장됨 — 아래 백업 내역에서 언제든 복원 가능)`
      );
    } catch (err) {
      setErrorMsg(err.message || `'${targetAircraft}' 삭제 중 오류가 발생했습니다.`);
    } finally {
      setDeletingAircraft(false);
    }
  };

  // 백업에서 호기 및 카드 복원
  const handleRestoreBackup = async (backupItem) => {
    if (!backupItem || restoringId) return;
    const confirmed = window.confirm(
      `'${backupItem.aircraft_no}' 백업 (${new Date(backupItem.saved_at).toLocaleString('ko-KR')}, 카드 ${backupItem.card_count}건)을 복원하시겠습니까?`
    );
    if (!confirmed) return;

    setRestoringId(backupItem.id);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const restoredAircraft = backupItem.aircraft_no;
      const savedCards = backupItem.data?.cards || [];
      const savedItems = backupItem.data?.checklist_items || [];
      const savedLogs = backupItem.data?.logs || [];

      const updatedList = Array.from(new Set([...aircraftList, restoredAircraft]));
      saveAircraftList(updatedList);

      // 상위 카드(parent_id === null) 먼저 넣고, 하위 카드(parent_id !== null) 순서대로 복원
      const parentCards = savedCards.filter((c) => !c.parent_id);
      const childCards = savedCards.filter((c) => !!c.parent_id);

      if (parentCards.length > 0) {
        const { error: pErr } = await supabase
          .from('job_cards')
          .upsert(parentCards, { onConflict: 'aircraft_no,card_no' });
        if (pErr) throw pErr;
      }

      if (childCards.length > 0) {
        const { error: cErr } = await supabase
          .from('job_cards')
          .upsert(childCards, { onConflict: 'aircraft_no,card_no' });
        if (cErr) throw cErr;
      }

      if (savedItems.length > 0) {
        const { error: iErr } = await supabase
          .from('card_checklist_items')
          .upsert(savedItems, { onConflict: 'id' });
        if (iErr) throw iErr;
      }

      if (savedLogs.length > 0) {
        const logsWithoutId = savedLogs.map(({ id: _ignore, ...rest }) => rest);
        const { error: lErr } = await supabase.from('activity_logs').insert(logsWithoutId);
        if (lErr) throw lErr;
      }

      setActiveAircraft(restoredAircraft);
      await loadAircraftWorkspace(restoredAircraft);
      setNoticeMsg(`'${restoredAircraft}' 백업 데이터가 복원되었습니다.`);
    } catch (err) {
      setErrorMsg(err.message || '백업 복원 중 오류가 발생했습니다.');
    } finally {
      setRestoringId(null);
    }
  };

  // 현재 호기 백업 JSON 파일 다운로드
  const handleDownloadBackupJson = (backupItem) => {
    const blob = new Blob([JSON.stringify(backupItem, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStr = new Date(backupItem.saved_at).toISOString().slice(0, 10);
    a.href = url;
    a.download = `backup_${backupItem.aircraft_no}_${dateStr}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const writeLog = useCallback(
    async ({ cardId = null, cardNo, actionType, detail, actor = '현장작업자' }) => {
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
    },
    [activeAircraft]
  );

  const loadAircraftWorkspace = useCallback(async (aircraftNo) => {
    setLoading(true);
    setErrorMsg('');
    setSelectedCardId(null);

    try {
      const { data: allAircraftRows } = await supabase.from('job_cards').select('aircraft_no');

      if (allAircraftRows && allAircraftRows.length > 0) {
        const dbAircrafts = allAircraftRows.map((r) => r.aircraft_no);
        setAircraftList((prev) => {
          const merged = Array.from(
            new Set([...DEFAULT_AIRCRAFTS, ...prev, ...dbAircrafts].filter(Boolean))
          );
          try {
            localStorage.setItem(STORAGE_AIRCRAFT_KEY, JSON.stringify(merged));
          } catch {
            // 무시
          }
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
        for (const item of itemRows || []) {
          if (!grouped[item.card_id]) grouped[item.card_id] = [];
          grouped[item.card_id].push(item);
        }
        setChecklists(grouped);
      } else {
        setChecklists({});
      }

      const { data: logRows, error: logError } = await supabase
        .from('activity_logs')
        .select('*')
        .eq('aircraft_no', aircraftNo)
        .order('created_at', { ascending: false })
        .limit(20);

      if (logError) throw logError;
      setLogs(logRows || []);
    } catch (err) {
      setErrorMsg(err.message || '데이터를 불러오는 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setZoneFilter('전체');
    setStatusFilter('전체');
    setSearchQuery('');
    loadAircraftWorkspace(activeAircraft);
  }, [activeAircraft, loadAircraftWorkspace]);

  const handleBulkSeedMasterCards = async () => {
    if (seeding) return;
    setSeeding(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const payload = MASTER_S4_SM_CARDS.map((item, idx) => ({
        aircraft_no: activeAircraft,
        parent_id: null,
        wbs: String(idx + 1),
        zone: 'Pressure Deck',
        sta: '',
        bl: '',
        card_no: item.card_no,
        description: item.description,
        status: '대기',
        note: item.area ? `Area: ${item.area}` : '',
        sort_order: item.sort_order ?? idx + 1,
      }));

      const { error } = await supabase
        .from('job_cards')
        .upsert(payload, { onConflict: 'aircraft_no,card_no' });

      if (error) throw error;

      await writeLog({
        cardNo: 'MASTER-S4-SM',
        actionType: 'STATUS',
        detail: `${activeAircraft} 전용 창에 S4 정기 -SM 마스터 카드 ${payload.length}건 일괄 등록`,
      });

      await loadAircraftWorkspace(activeAircraft);
      setNoticeMsg(`${activeAircraft} 창에 S4 마스터 카드 ${payload.length}건이 등록되었습니다.`);
    } catch (err) {
      setErrorMsg(err.message || '마스터 카드 일괄 등록 중 오류가 발생했습니다.');
    } finally {
      setSeeding(false);
    }
  };

  const handleStatusChange = async (card, nextStatus) => {
    setErrorMsg('');
    const updates = {
      status: nextStatus,
      updated_at: new Date().toISOString(),
      ...(nextStatus === 'Closed' ? { close_date: new Date().toISOString().slice(0, 10) } : {}),
    };

    const { error } = await supabase
      .from('job_cards')
      .update(updates)
      .eq('id', card.id)
      .eq('aircraft_no', activeAircraft);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    await writeLog({
      cardId: card.id,
      cardNo: card.card_no,
      actionType: 'STATUS',
      detail: `상태 변경: ${card.status} → ${nextStatus}`,
    });

    await loadAircraftWorkspace(activeAircraft);
  };

  const handleNoteSave = async (card, noteText) => {
    setErrorMsg('');
    const { error } = await supabase
      .from('job_cards')
      .update({ note: noteText, updated_at: new Date().toISOString() })
      .eq('id', card.id)
      .eq('aircraft_no', activeAircraft);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    await writeLog({
      cardId: card.id,
      cardNo: card.card_no,
      actionType: 'NOTE',
      detail: `메모 업데이트: ${noteText || '(내용 없음)'}`,
    });

    await loadAircraftWorkspace(activeAircraft);
  };

  const handleAddChildCard = async (e) => {
    e.preventDefault();
    if (!newChildForm.parent_id || !newChildForm.card_no.trim() || !newChildForm.description.trim()) {
      setErrorMsg('상위 -SM 카드, 하위 카드 번호, 작업 내용을 모두 입력하세요.');
      return;
    }

    setErrorMsg('');
    const parent = cards.find((c) => c.id === newChildForm.parent_id);
    const siblingCount = cards.filter((c) => c.parent_id === newChildForm.parent_id).length;

    const { data: inserted, error } = await supabase
      .from('job_cards')
      .insert([
        {
          aircraft_no: activeAircraft,
          parent_id: newChildForm.parent_id,
          wbs: parent?.wbs ? `${parent.wbs}.${siblingCount + 1}` : null,
          zone: newChildForm.zone,
          sta: newChildForm.sta.trim(),
          bl: newChildForm.bl.trim(),
          card_no: newChildForm.card_no.trim(),
          description: newChildForm.description.trim(),
          status: '대기',
          sort_order: siblingCount + 1,
        },
      ])
      .select()
      .single();

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    await writeLog({
      cardId: inserted.id,
      cardNo: inserted.card_no,
      actionType: 'STATUS',
      detail: `하위 카드 생성 (상위: ${parent?.card_no || '-'})`,
    });

    setNewChildForm({
      parent_id: newChildForm.parent_id,
      card_no: '',
      description: '',
      zone: 'Center Tank',
      sta: '',
      bl: '',
    });

    await loadAircraftWorkspace(activeAircraft);
  };

  const handleAddChecklistItem = async (card) => {
    const title = newChecklistTitle.trim();
    if (!title) return;

    const currentItems = checklists[card.id] || [];
    const { error } = await supabase.from('card_checklist_items').insert([
      {
        card_id: card.id,
        title,
        is_done: false,
        sort_order: currentItems.length + 1,
      },
    ]);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    await writeLog({
      cardId: card.id,
      cardNo: card.card_no,
      actionType: 'CHECKLIST',
      detail: `체크리스트 추가: ${title}`,
    });

    setNewChecklistTitle('');
    await loadAircraftWorkspace(activeAircraft);
  };

  const handleToggleChecklistItem = async (card, item) => {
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

    await writeLog({
      cardId: card.id,
      cardNo: card.card_no,
      actionType: 'CHECKLIST',
      detail: `체크리스트 ${nextDone ? '완료' : '해제'}: ${item.title}`,
    });

    await loadAircraftWorkspace(activeAircraft);
  };

  const { mainCards, childrenByParent } = useMemo(() => {
    const mains = cards.filter((c) => !c.parent_id);
    const byParent = {};
    for (const c of cards) {
      if (c.parent_id) {
        if (!byParent[c.parent_id]) byParent[c.parent_id] = [];
        byParent[c.parent_id].push(c);
      }
    }
    return { mainCards: mains, childrenByParent: byParent };
  }, [cards]);

  const filteredMainCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return mainCards.filter((main) => {
      const kids = childrenByParent[main.id] || [];
      const group = [main, ...kids];

      const matchesZone = zoneFilter === '전체' || group.some((c) => c.zone === zoneFilter);
      const matchesStatus = statusFilter === '전체' || group.some((c) => c.status === statusFilter);
      const matchesQuery =
        !q ||
        group.some(
          (c) =>
            c.card_no.toLowerCase().includes(q) ||
            c.description.toLowerCase().includes(q) ||
            (c.sta || '').toLowerCase().includes(q)
        );

      return matchesZone && matchesStatus && matchesQuery;
    });
  }, [mainCards, childrenByParent, zoneFilter, statusFilter, searchQuery]);

  const selectedCard = useMemo(
    () => cards.find((c) => c.id === selectedCardId) || null,
    [cards, selectedCardId]
  );

  const canDeleteActiveAircraft = !DEFAULT_AIRCRAFTS.includes(activeAircraft);

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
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

            <form onSubmit={handleAddAircraft} className="flex items-center gap-1.5 pl-1">
              <input
                type="text"
                value={newAircraftName}
                onChange={(e) => setNewAircraftName(e.target.value)}
                placeholder="예: 3호기"
                className="w-24 rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
              />
              <button
                type="submit"
                className="rounded-lg bg-slate-800 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-900"
              >
                + 호기 추가
              </button>
            </form>

            {canDeleteActiveAircraft && (
              <button
                type="button"
                disabled={deletingAircraft}
                onClick={() => handleDeleteAircraft(activeAircraft)}
                className="rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-sm font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
              >
                {deletingAircraft ? '삭제 중...' : `${activeAircraft} 삭제`}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-4 p-4">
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

        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white p-4 shadow-sm">
          <div>
            <div className="text-sm font-bold">{activeAircraft} 기본 작업카드(S4 정기 -SM 86건)</div>
            <div className="text-xs text-slate-500">
              다른 호기와 섞이지 않도록 <strong>{activeAircraft}</strong> 전용 데이터로만 생성됩니다.
            </div>
          </div>
          <button
            type="button"
            onClick={handleBulkSeedMasterCards}
            disabled={seeding}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {seeding ? `${activeAircraft} 등록 중...` : `${activeAircraft} S4 마스터 카드 일괄 등록`}
          </button>
        </section>

        <section className="grid grid-cols-1 gap-2 rounded-xl bg-white p-3 shadow-sm sm:grid-cols-3">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={`${activeAircraft} 카드번호, 작업명, STA 검색`}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <select
            value={zoneFilter}
            onChange={(e) => setZoneFilter(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            {ZONE_OPTIONS.map((z) => (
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
        </section>

        <form
          onSubmit={handleAddChildCard}
          className="grid grid-cols-1 gap-2 rounded-xl bg-white p-3 shadow-sm sm:grid-cols-6"
        >
          <select
            value={newChildForm.parent_id}
            onChange={(e) => setNewChildForm((prev) => ({ ...prev, parent_id: e.target.value }))}
            className="rounded-lg border border-slate-300 px-2 py-2 text-sm sm:col-span-2"
          >
            <option value="">상위 -SM 선택 ({activeAircraft})</option>
            {mainCards.map((m) => (
              <option key={m.id} value={m.id}>
                {m.card_no}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={newChildForm.card_no}
            onChange={(e) => setNewChildForm((prev) => ({ ...prev, card_no: e.target.value }))}
            placeholder="하위 번호 (예: ...-SM1)"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="text"
            value={newChildForm.description}
            onChange={(e) => setNewChildForm((prev) => ({ ...prev, description: e.target.value }))}
            placeholder="하위 작업 설명"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm sm:col-span-2"
          />
          <button
            type="submit"
            className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700"
          >
            하위 카드 추가
          </button>
        </form>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="space-y-2 lg:col-span-2">
            {loading ? (
              <div className="rounded-xl bg-white p-8 text-center text-sm text-slate-500">
                {activeAircraft} 전용 창을 불러오는 중입니다...
              </div>
            ) : filteredMainCards.length === 0 ? (
              <div className="rounded-xl bg-white p-8 text-center text-sm text-slate-500">
                {activeAircraft} 창에 표시할 카드가 없습니다. 위 <strong>일괄 등록</strong> 버튼을 눌러보세요.
              </div>
            ) : (
              filteredMainCards.map((main) => {
                const kids = childrenByParent[main.id] || [];
                return (
                  <div key={main.id} className="rounded-xl bg-white p-3 shadow-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedCardId(main.id)}
                        className="text-left"
                      >
                        <div className="text-sm font-bold text-slate-900">{main.card_no}</div>
                        <div className="text-xs text-slate-600">{main.description}</div>
                      </button>
                      <select
                        value={main.status}
                        onChange={(e) => handleStatusChange(main, e.target.value)}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold"
                      >
                        {STATUS_OPTIONS.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </div>

                    {kids.length > 0 && (
                      <div className="mt-2 space-y-1.5 border-l-2 border-blue-200 pl-3">
                        {kids.map((child) => {
                          const items = checklists[child.id] || [];
                          const doneCount = items.filter((i) => i.is_done).length;
                          return (
                            <div
                              key={child.id}
                              onClick={() => setSelectedCardId(child.id)}
                              className={`flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-xs ${
                                selectedCardId === child.id ? 'bg-blue-50' : 'bg-slate-50'
                              }`}
                            >
                              <div>
                                <div className="font-semibold text-slate-800">
                                  {child.card_no}{' '}
                                  {items.length > 0 && (
                                    <span className="ml-1 text-blue-600">
                                      ({doneCount}/{items.length})
                                    </span>
                                  )}
                                </div>
                                <div className="text-slate-500">{child.description}</div>
                              </div>
                              <select
                                value={child.status}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => handleStatusChange(child, e.target.value)}
                                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                              >
                                {STATUS_OPTIONS.map((st) => (
                                  <option key={st} value={st}>
                                    {st}
                                  </option>
                                ))}
                              </select>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <aside className="space-y-4">
            <div className="rounded-xl bg-white p-4 shadow-sm">
              <h2 className="mb-2 text-sm font-bold">체크리스트 & 메모 ({activeAircraft})</h2>
              {!selectedCard ? (
                <p className="text-xs text-slate-500">
                  카드를 클릭하면 세부 체크리스트와 메모를 관리할 수 있습니다.
                </p>
              ) : (
                <div className="space-y-3">
                  <div>
                    <div className="text-xs font-bold text-blue-600">{selectedCard.card_no}</div>
                    <div className="text-xs text-slate-700">{selectedCard.description}</div>
                  </div>

                  <div className="space-y-1.5">
                    {(checklists[selectedCard.id] || []).map((item) => (
                      <label key={item.id} className="flex items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={!!item.is_done}
                          onChange={() => handleToggleChecklistItem(selectedCard, item)}
                        />
                        <span className={item.is_done ? 'line-through text-slate-400' : ''}>
                          {item.title}
                        </span>
                      </label>
                    ))}
                  </div>

                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={newChecklistTitle}
                      onChange={(e) => setNewChecklistTitle(e.target.value)}
                      placeholder="세부 체크 항목 추가"
                      className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => handleAddChecklistItem(selectedCard)}
                      className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      추가
                    </button>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">현장 메모</label>
                    <textarea
                      key={selectedCard.id}
                      defaultValue={selectedCard.note || ''}
                      rows={3}
                      onBlur={(e) => handleNoteSave(selectedCard, e.target.value)}
                      placeholder="메모 입력 후 바깥을 누르면 저장됩니다"
                      className="w-full rounded-lg border border-slate-300 p-2 text-xs"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="rounded-xl bg-white p-4 shadow-sm">
              <h2 className="mb-2 text-sm font-bold">{activeAircraft} 최근 활동 로그</h2>
              <ul className="space-y-2 text-xs">
                {logs.map((log) => (
                  <li key={log.id} className="border-b border-slate-100 pb-1.5">
                    <div className="font-semibold text-slate-800">
                      [{log.card_no}] {log.detail}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {log.actor} · {new Date(log.created_at).toLocaleString('ko-KR')}
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            {/* 삭제 백업 & 복원 영역 */}
            <div className="rounded-xl bg-white p-4 shadow-sm">
              <h2 className="mb-2 text-sm font-bold">삭제 백업 & 복원</h2>
              {backups.length === 0 ? (
                <p className="text-xs text-slate-500">
                  호기를 삭제하면 삭제 직전 데이터가 이곳에 자동 백업됩니다.
                </p>
              ) : (
                <ul className="space-y-2 text-xs">
                  {backups.map((b) => (
                    <li
                      key={b.id}
                      className="rounded-lg border border-slate-200 bg-slate-50 p-2.5"
                    >
                      <div className="font-bold text-slate-800">
                        {b.aircraft_no} (카드 {b.card_count}건)
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {new Date(b.saved_at).toLocaleString('ko-KR')}
                      </div>
                      <div className="mt-2 flex gap-1.5">
                        <button
                          type="button"
                          disabled={restoringId === b.id}
                          onClick={() => handleRestoreBackup(b)}
                          className="rounded bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          {restoringId === b.id ? '복원 중...' : '복원'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadBackupJson(b)}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          파일 저장
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}