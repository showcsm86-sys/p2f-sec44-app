import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from './lib/supabase';
import { MASTER_S4_SM_CARDS } from './data/masterS4Cards';

const DEFAULT_AIRCRAFTS = ['1호기', '2호기'];
const STATUS_OPTIONS = ['대기', '진행중', 'Hold', 'QA대기', 'Closed'];
const ZONE_OPTIONS = ['전체', 'Center Tank', 'Pressure Deck', 'Wheel Well'];
const CARD_ZONE_OPTIONS = ['Center Tank', 'Pressure Deck', 'Wheel Well'];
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

const EMPTY_CHILD_DRAFT = {
  card_no: '',
  description: '',
  zone: 'Center Tank',
  sta: '',
  bl: '',
  assignee: '',
};

function getWorkStageLabel(doneCount, totalCount, status) {
  if (status === 'Closed') return '완료(Closed)';
  if (status === 'Hold') return '보류(Hold)';
  if (totalCount === 0) {
    return status === '대기' ? '착수 전(0%)' : '진행 공정 확인 필요';
  }
  const pct = Math.round((doneCount / totalCount) * 100);
  if (pct === 0) return `착수 전 (0% · ${doneCount}/${totalCount})`;
  if (pct < 40) return `초기 분해/점검 (${pct}% · ${doneCount}/${totalCount})`;
  if (pct < 80) return `조립/체결 진행중 (${pct}% · ${doneCount}/${totalCount})`;
  if (pct < 100) return `마무리/검사 직전 (${pct}% · ${doneCount}/${totalCount})`;
  return `체크 완료 · QA/종료 대기 (100% · ${doneCount}/${totalCount})`;
}

export default function App() {
  const [aircraftList, setAircraftList] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_AIRCRAFT_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // 무시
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

  const [expandedParentIds, setExpandedParentIds] = useState({});
  const [expandedChildIds, setExpandedChildIds] = useState({});

  const [addingChildParentId, setAddingChildParentId] = useState(null);
  const [inlineChildForm, setInlineChildForm] = useState(EMPTY_CHILD_DRAFT);

  // 메인(-SM) 및 하위카드 내부에서 직접 세부항목(체크리스트) 추가 상태
  const [addingItemCardId, setAddingItemCardId] = useState(null);
  const [inlineItemTitle, setInlineItemTitle] = useState('');

  const [zoneFilter, setZoneFilter] = useState('전체');
  const [statusFilter, setStatusFilter] = useState('전체');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCardId, setSelectedCardId] = useState(null);

  const [editForm, setEditForm] = useState({
    assignee: '',
    zone: 'Center Tank',
    sta: '',
    bl: '',
    delay_tag: '없음',
    delay_sub: '해당없음',
    next_ac_improve: false,
    plan_start: '',
    plan_end: '',
    note: '',
  });

  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [deletingAircraft, setDeletingAircraft] = useState(false);
  const [restoringId, setRestoringId] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [newChecklistTitle, setNewChecklistTitle] = useState('');

  const toggleExpandParent = useCallback((parentId) => {
    setExpandedParentIds((prev) => ({
      ...prev,
      [parentId]: prev[parentId] === false ? true : false,
    }));
  }, []);

  const isParentExpanded = useCallback(
    (parentId) => expandedParentIds[parentId] !== false,
    [expandedParentIds]
  );

  const toggleExpandChild = useCallback((childId) => {
    setExpandedChildIds((prev) => ({
      ...prev,
      [childId]: prev[childId] === false ? true : false,
    }));
  }, []);

  const isChildExpanded = useCallback(
    (childId) => expandedChildIds[childId] !== false,
    [expandedChildIds]
  );

  // 각 -SM 카드에서 바로 하위카드 입력창 열기/닫기
  const handleToggleInlineChildForm = (parentCard) => {
    setErrorMsg('');
    setAddingItemCardId(null);
    if (addingChildParentId === parentCard.id) {
      setAddingChildParentId(null);
      return;
    }
    const existingCount = cards.filter((c) => c.parent_id === parentCard.id).length;
    const suggestedNo = `${parentCard.card_no}${existingCount + 1}`;
    setAddingChildParentId(parentCard.id);
    setExpandedParentIds((prev) => ({ ...prev, [parentCard.id]: true }));
    setInlineChildForm({
      ...EMPTY_CHILD_DRAFT,
      card_no: suggestedNo,
      zone: parentCard.zone || 'Center Tank',
      sta: parentCard.sta || '',
      bl: parentCard.bl || '',
    });
  };

  // 메인(-SM) 또는 하위카드에서 바로 세부항목(체크리스트) 입력창 열기/닫기
  const handleToggleInlineItemForm = (targetCard) => {
    setErrorMsg('');
    setAddingChildParentId(null);
    if (addingItemCardId === targetCard.id) {
      setAddingItemCardId(null);
      return;
    }
    setAddingItemCardId(targetCard.id);
    setInlineItemTitle('');
    if (targetCard.parent_id) {
      setExpandedParentIds((prev) => ({ ...prev, [targetCard.parent_id]: true }));
      setExpandedChildIds((prev) => ({ ...prev, [targetCard.id]: true }));
    } else {
      setExpandedParentIds((prev) => ({ ...prev, [targetCard.id]: true }));
    }
  };

  const saveAircraftList = useCallback((nextList) => {
    const cleaned = Array.from(
      new Set(nextList.map((item) => String(item || '').trim()).filter(Boolean))
    );
    if (cleaned.length === 0) return;
    setAircraftList(cleaned);
    try {
      localStorage.setItem(STORAGE_AIRCRAFT_KEY, JSON.stringify(cleaned));
    } catch {
      // 무시
    }
  }, []);

  const saveBackups = useCallback((nextBackups) => {
    setBackups(nextBackups);
    try {
      localStorage.setItem(STORAGE_BACKUP_KEY, JSON.stringify(nextBackups));
    } catch {
      // 무시
    }
  }, []);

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
    setSelectedCardId(null);
    setAddingChildParentId(null);
    setAddingItemCardId(null);
    loadAircraftWorkspace(activeAircraft);
  }, [activeAircraft, loadAircraftWorkspace]);

  const selectedCard = useMemo(
    () => cards.find((c) => c.id === selectedCardId) || null,
    [cards, selectedCardId]
  );

  useEffect(() => {
    if (!selectedCard) return;
    setEditForm({
      assignee: selectedCard.assignee || '',
      zone: selectedCard.zone || 'Center Tank',
      sta: selectedCard.sta || '',
      bl: selectedCard.bl || '',
      delay_tag: selectedCard.delay_tag || '없음',
      delay_sub: selectedCard.delay_sub || '해당없음',
      next_ac_improve: !!selectedCard.next_ac_improve,
      plan_start: selectedCard.plan_start || '',
      plan_end: selectedCard.plan_end || '',
      note: selectedCard.note || '',
    });
  }, [selectedCard]);

  const handleSaveCardDetails = async (e) => {
    e.preventDefault();
    if (!selectedCard) return;
    setErrorMsg('');
    setNoticeMsg('');

    const payload = {
      assignee: editForm.assignee.trim(),
      zone: editForm.zone,
      sta: editForm.sta.trim(),
      bl: editForm.bl.trim(),
      delay_tag: editForm.delay_tag,
      delay_sub: editForm.delay_sub.trim() || '해당없음',
      next_ac_improve: !!editForm.next_ac_improve,
      plan_start: editForm.plan_start || null,
      plan_end: editForm.plan_end || null,
      note: editForm.note,
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase
      .from('job_cards')
      .update(payload)
      .eq('id', selectedCard.id)
      .eq('aircraft_no', activeAircraft);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    await writeLog({
      cardId: selectedCard.id,
      cardNo: selectedCard.card_no,
      actionType: payload.delay_tag !== '없음' ? 'HOLD' : 'NOTE',
      detail: `상세 저장 (담당:${payload.assignee || '-'}, 지연:${payload.delay_tag}, 일정:${payload.plan_start || '-'}~${payload.plan_end || '-'})`,
      actor: payload.assignee || '현장작업자',
    });

    setNoticeMsg(`[${selectedCard.card_no}] 상세 정보가 저장되었습니다.`);
    await loadAircraftWorkspace(activeAircraft);
  };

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
    const today = new Date().toISOString().slice(0, 10);
    const updates = {
      status: nextStatus,
      updated_at: new Date().toISOString(),
      ...(nextStatus === '진행중' && !card.actual_start ? { actual_start: today } : {}),
      ...(nextStatus === 'Hold' ? { hold_start: today } : {}),
      ...(nextStatus === 'Closed' ? { close_date: today } : {}),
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
      actionType: nextStatus === 'Hold' ? 'HOLD' : 'STATUS',
      detail: `상태 변경: ${card.status} → ${nextStatus}`,
      actor: card.assignee || '현장작업자',
    });

    await loadAircraftWorkspace(activeAircraft);
  };

  // 해당 -SM 카드 내부에서 직접 하위 카드(-SM1~6) 추가
  const handleCreateInlineChildCard = async (e, parentCard) => {
    e.preventDefault();
    if (!inlineChildForm.card_no.trim() || !inlineChildForm.description.trim()) {
      setErrorMsg('하위 카드 번호와 작업 내용을 입력하세요.');
      return;
    }

    setErrorMsg('');
    const siblingCount = cards.filter((c) => c.parent_id === parentCard.id).length;

    const { data: inserted, error } = await supabase
      .from('job_cards')
      .insert([
        {
          aircraft_no: activeAircraft,
          parent_id: parentCard.id,
          wbs: parentCard.wbs ? `${parentCard.wbs}.${siblingCount + 1}` : null,
          zone: inlineChildForm.zone,
          sta: inlineChildForm.sta.trim(),
          bl: inlineChildForm.bl.trim(),
          assignee: inlineChildForm.assignee.trim(),
          card_no: inlineChildForm.card_no.trim(),
          description: inlineChildForm.description.trim(),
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
      detail: `하위 카드 생성 (상위: ${parentCard.card_no})`,
      actor: inlineChildForm.assignee.trim() || '현장작업자',
    });

    setAddingChildParentId(null);
    setInlineChildForm(EMPTY_CHILD_DRAFT);
    await loadAircraftWorkspace(activeAircraft);
    setExpandedParentIds((prev) => ({ ...prev, [parentCard.id]: true }));
    setSelectedCardId(inserted.id);
    setNoticeMsg(`[${parentCard.card_no}] 하위에 '${inserted.card_no}' 카드가 추가되었습니다.`);
  };

  // 메인(-SM) 또는 하위카드 내부에서 직접 세부항목(체크리스트) 추가
  const handleCreateInlineChecklistItem = async (e, targetCard) => {
    e.preventDefault();
    const title = inlineItemTitle.trim();
    if (!title) {
      setErrorMsg('세부 작업 항목 내용을 입력하세요.');
      return;
    }

    setErrorMsg('');
    const currentItems = checklists[targetCard.id] || [];
    const { error } = await supabase.from('card_checklist_items').insert([
      {
        card_id: targetCard.id,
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
      cardId: targetCard.id,
      cardNo: targetCard.card_no,
      actionType: 'CHECKLIST',
      detail: `세부항목 추가: ${title}`,
      actor: targetCard.assignee || '현장작업자',
    });

    setInlineItemTitle('');
    if (targetCard.parent_id) {
      setExpandedParentIds((prev) => ({ ...prev, [targetCard.parent_id]: true }));
      setExpandedChildIds((prev) => ({ ...prev, [targetCard.id]: true }));
    } else {
      setExpandedParentIds((prev) => ({ ...prev, [targetCard.id]: true }));
    }
    setSelectedCardId(targetCard.id);
    setNoticeMsg(`[${targetCard.card_no}] 세부항목 '${title}'이 추가되었습니다.`);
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
      actor: card.assignee || '현장작업자',
    });

    setNewChecklistTitle('');
    await loadAircraftWorkspace(activeAircraft);
  };

  const handleToggleChecklistItem = async (card, item) => {
    const nextDone = !item.is_done;
    const nowIso = new Date().toISOString();
    const { error } = await supabase
      .from('card_checklist_items')
      .update({
        is_done: nextDone,
        completed_by: nextDone ? card.assignee || '현장작업자' : '',
        completed_at: nextDone ? nowIso : null,
      })
      .eq('id', item.id);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    const currentItems = checklists[card.id] || [];
    const nextDoneCount = currentItems.filter((i) =>
      i.id === item.id ? nextDone : i.is_done
    ).length;
    const stageText = getWorkStageLabel(nextDoneCount, currentItems.length, card.status);

    await writeLog({
      cardId: card.id,
      cardNo: card.card_no,
      actionType: 'CHECKLIST',
      detail: `체크리스트 ${nextDone ? '완료' : '해제'}: ${item.title} → 작업공정: ${stageText}`,
      actor: card.assignee || '현장작업자',
    });

    setNoticeMsg(`[${card.card_no}] 현재 작업공정: ${stageText}`);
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
            (c.sta || '').toLowerCase().includes(q) ||
            (c.assignee || '').toLowerCase().includes(q)
        );

      return matchesZone && matchesStatus && matchesQuery;
    });
  }, [mainCards, childrenByParent, zoneFilter, statusFilter, searchQuery]);

  const selectedChecklistItems = selectedCard ? checklists[selectedCard.id] || [] : [];
  const selectedDoneCount = selectedChecklistItems.filter((i) => i.is_done).length;
  const selectedPct =
    selectedChecklistItems.length > 0
      ? Math.round((selectedDoneCount / selectedChecklistItems.length) * 100)
      : 0;
  const selectedStageLabel = selectedCard
    ? getWorkStageLabel(selectedDoneCount, selectedChecklistItems.length, selectedCard.status)
    : '';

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
            placeholder={`${activeAircraft} 카드번호, 작업명, STA, 담당자 검색`}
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
                const ownChecklist = checklists[main.id] || [];
                const hasNestedItems = kids.length > 0 || ownChecklist.length > 0;
                const expanded = isParentExpanded(main.id);
                const isAddingChildHere = addingChildParentId === main.id;
                const isAddingMainItemHere = addingItemCardId === main.id;

                const allGroupCards = [main, ...kids];
                const allGroupItems = allGroupCards.flatMap((c) => checklists[c.id] || []);
                const groupDone = allGroupItems.filter((i) => i.is_done).length;
                const groupStage = getWorkStageLabel(groupDone, allGroupItems.length, main.status);

                return (
                  <div
                    key={main.id}
                    className={`rounded-xl bg-white p-3 shadow-sm ${
                      selectedCardId === main.id ? 'ring-2 ring-blue-500/40' : ''
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex items-start gap-2">
                        {hasNestedItems && (
                          <button
                            type="button"
                            onClick={() => toggleExpandParent(main.id)}
                            className="mt-0.5 rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 text-xs font-bold text-slate-700 hover:bg-slate-200"
                            title={expanded ? '접기' : '펼치기'}
                          >
                            {expanded ? '▼' : '▶'} {kids.length + ownChecklist.length}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCardId(main.id);
                            if (hasNestedItems) toggleExpandParent(main.id);
                          }}
                          className="text-left"
                        >
                          <div className="text-sm font-bold text-slate-900">{main.card_no}</div>
                          <div className="text-xs text-slate-600">{main.description}</div>
                          <div className="mt-1 flex flex-wrap gap-2 text-[11px] font-medium text-blue-700">
                            <span>공정: {groupStage}</span>
                            {main.assignee && <span>· 담당: {main.assignee}</span>}
                            {main.delay_tag && main.delay_tag !== '없음' && (
                              <span className="text-amber-700">· 지연: {main.delay_tag}</span>
                            )}
                          </div>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleToggleInlineChildForm(main)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                            isAddingChildHere
                              ? 'bg-slate-200 text-slate-800'
                              : 'bg-blue-50 text-blue-700 hover:bg-blue-100'
                          }`}
                        >
                          {isAddingChildHere ? '닫기' : '+ 하위카드 추가'}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleInlineItemForm(main)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                            isAddingMainItemHere
                              ? 'bg-slate-200 text-slate-800'
                              : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                          }`}
                        >
                          {isAddingMainItemHere ? '닫기' : '+ 세부항목 추가'}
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
                    </div>

                    {/* 1) 해당 -SM 카드 내부에 바로 열리는 하위카드 추가 입력창 */}
                    {isAddingChildHere && (
                      <form
                        onSubmit={(e) => handleCreateInlineChildCard(e, main)}
                        className="mt-2.5 space-y-2 rounded-lg border border-blue-200 bg-blue-50/60 p-2.5 text-xs"
                      >
                        <div className="font-bold text-blue-800">
                          {main.card_no} 하위 작업카드 추가
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <input
                            type="text"
                            value={inlineChildForm.card_no}
                            onChange={(e) =>
                              setInlineChildForm((p) => ({ ...p, card_no: e.target.value }))
                            }
                            placeholder="하위 카드번호 (예: ...-SM1)"
                            className="rounded border border-slate-300 bg-white px-2.5 py-1.5"
                          />
                          <input
                            type="text"
                            value={inlineChildForm.description}
                            onChange={(e) =>
                              setInlineChildForm((p) => ({ ...p, description: e.target.value }))
                            }
                            placeholder="하위 작업 설명"
                            className="rounded border border-slate-300 bg-white px-2.5 py-1.5 sm:col-span-2"
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                          <select
                            value={inlineChildForm.zone}
                            onChange={(e) =>
                              setInlineChildForm((p) => ({ ...p, zone: e.target.value }))
                            }
                            className="rounded border border-slate-300 bg-white px-2 py-1.5"
                          >
                            {CARD_ZONE_OPTIONS.map((z) => (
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
                            placeholder="STA (예: STA 1308)"
                            className="rounded border border-slate-300 bg-white px-2 py-1.5"
                          />
                          <input
                            type="text"
                            value={inlineChildForm.bl}
                            onChange={(e) =>
                              setInlineChildForm((p) => ({ ...p, bl: e.target.value }))
                            }
                            placeholder="BL (예: LBL)"
                            className="rounded border border-slate-300 bg-white px-2 py-1.5"
                          />
                          <input
                            type="text"
                            value={inlineChildForm.assignee}
                            onChange={(e) =>
                              setInlineChildForm((p) => ({ ...p, assignee: e.target.value }))
                            }
                            placeholder="담당자"
                            className="rounded border border-slate-300 bg-white px-2 py-1.5"
                          />
                        </div>
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setAddingChildParentId(null)}
                            className="rounded border border-slate-300 bg-white px-3 py-1 font-semibold text-slate-700"
                          >
                            취소
                          </button>
                          <button
                            type="submit"
                            className="rounded bg-blue-600 px-3 py-1 font-semibold text-white hover:bg-blue-700"
                          >
                            하위카드 등록
                          </button>
                        </div>
                      </form>
                    )}

                    {/* 2) 해당 -SM 카드 자체에 직접 세부항목(체크리스트) 추가 입력창 */}
                    {isAddingMainItemHere && (
                      <form
                        onSubmit={(e) => handleCreateInlineChecklistItem(e, main)}
                        className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5 text-xs"
                      >
                        <span className="font-bold text-emerald-800">
                          {main.card_no} 세부항목:
                        </span>
                        <input
                          type="text"
                          value={inlineItemTitle}
                          onChange={(e) => setInlineItemTitle(e.target.value)}
                          placeholder="예: 패스너 체결 확인 / Sealant 도포 / QA 검사"
                          className="min-w-[200px] flex-1 rounded border border-slate-300 bg-white px-2.5 py-1.5"
                        />
                        <button
                          type="button"
                          onClick={() => setAddingItemCardId(null)}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700"
                        >
                          닫기
                        </button>
                        <button
                          type="submit"
                          className="rounded bg-emerald-600 px-3 py-1 font-semibold text-white hover:bg-emerald-700"
                        >
                          항목 추가
                        </button>
                      </form>
                    )}

                    {/* -SM 카드 자체에 등록된 세부항목(체크리스트) 바로 표시 */}
                    {ownChecklist.length > 0 && expanded && (
                      <div className="mt-2 space-y-1 rounded-lg border border-emerald-100 bg-emerald-50/40 px-3 py-2 text-xs">
                        <div className="text-[11px] font-bold text-emerald-800">
                          {main.card_no} 세부 체크리스트 ({ownChecklist.filter((i) => i.is_done).length}/{ownChecklist.length})
                        </div>
                        {ownChecklist.map((item) => (
                          <label
                            key={item.id}
                            className="flex cursor-pointer items-center gap-2 py-0.5"
                          >
                            <input
                              type="checkbox"
                              checked={!!item.is_done}
                              onChange={() => handleToggleChecklistItem(main, item)}
                            />
                            <span
                              className={
                                item.is_done ? 'line-through text-slate-400' : 'text-slate-800'
                              }
                            >
                              {item.title}
                            </span>
                          </label>
                        ))}
                      </div>
                    )}

                    {/* 하위 카드(-SM1~6) 목록 */}
                    {kids.length > 0 && expanded && (
                      <div className="mt-2 space-y-1.5 border-l-2 border-blue-200 pl-3">
                        {kids.map((child) => {
                          const items = checklists[child.id] || [];
                          const doneCount = items.filter((i) => i.is_done).length;
                          const childStage = getWorkStageLabel(doneCount, items.length, child.status);
                          const childExpanded = isChildExpanded(child.id);
                          const isAddingChildItemHere = addingItemCardId === child.id;

                          return (
                            <div
                              key={child.id}
                              className={`rounded-lg px-2.5 py-2 text-xs ${
                                selectedCardId === child.id
                                  ? 'bg-blue-50 ring-1 ring-blue-300'
                                  : 'bg-slate-50'
                              }`}
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="flex items-start gap-1.5">
                                  {items.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => toggleExpandChild(child.id)}
                                      className="mt-0.5 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                                      title={childExpanded ? '세부항목 접기' : '세부항목 펼치기'}
                                    >
                                      {childExpanded ? '▼' : '▶'} {items.length}
                                    </button>
                                  )}
                                  <div
                                    onClick={() => {
                                      setSelectedCardId(child.id);
                                      if (items.length > 0) toggleExpandChild(child.id);
                                    }}
                                    className="cursor-pointer"
                                  >
                                    <div className="font-semibold text-slate-800">
                                      {child.card_no}{' '}
                                      {items.length > 0 && (
                                        <span className="ml-1 text-blue-600">
                                          ({doneCount}/{items.length})
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-slate-500">{child.description}</div>
                                    <div className="mt-0.5 flex flex-wrap gap-2 text-[11px] font-medium text-emerald-700">
                                      <span>공정: {childStage}</span>
                                      {child.sta && <span>· {child.sta}</span>}
                                      {child.assignee && <span>· 담당: {child.assignee}</span>}
                                    </div>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleToggleInlineItemForm(child)}
                                    className={`rounded px-2 py-1 text-[11px] font-semibold transition ${
                                      isAddingChildItemHere
                                        ? 'bg-slate-200 text-slate-800'
                                        : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                    }`}
                                  >
                                    {isAddingChildItemHere ? '닫기' : '+ 세부항목 추가'}
                                  </button>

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
                              </div>

                              {/* 하위카드에 바로 열리는 세부항목 추가 입력창 */}
                              {isAddingChildItemHere && (
                                <form
                                  onSubmit={(e) => handleCreateInlineChecklistItem(e, child)}
                                  className="mt-2 flex flex-wrap items-center gap-1.5 rounded border border-emerald-200 bg-emerald-50/80 p-2 text-xs"
                                >
                                  <span className="font-bold text-emerald-800">
                                    {child.card_no} 세부항목:
                                  </span>
                                  <input
                                    type="text"
                                    value={inlineItemTitle}
                                    onChange={(e) => setInlineItemTitle(e.target.value)}
                                    placeholder="예: 홀 가공 / 패스너 체결 / Sealant 도포"
                                    className="min-w-[180px] flex-1 rounded border border-slate-300 bg-white px-2 py-1"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setAddingItemCardId(null)}
                                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700"
                                  >
                                    닫기
                                  </button>
                                  <button
                                    type="submit"
                                    className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                                  >
                                    항목 추가
                                  </button>
                                </form>
                              )}

                              {/* 하위카드에 등록된 세부항목(체크리스트) */}
                              {items.length > 0 && childExpanded && (
                                <div className="mt-2 space-y-1 rounded border border-emerald-100 bg-white px-2.5 py-1.5 text-xs">
                                  {items.map((item) => (
                                    <label
                                      key={item.id}
                                      className="flex cursor-pointer items-center gap-2 py-0.5"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={!!item.is_done}
                                        onChange={() => handleToggleChecklistItem(child, item)}
                                      />
                                      <span
                                        className={
                                          item.is_done
                                            ? 'line-through text-slate-400'
                                            : 'text-slate-800'
                                        }
                                      >
                                        {item.title}
                                      </span>
                                    </label>
                                  ))}
                                </div>
                              )}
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
              <h2 className="mb-2 text-sm font-bold">체크리스트 & 상세 정보 ({activeAircraft})</h2>
              {!selectedCard ? (
                <p className="text-xs text-slate-500">
                  카드를 클릭하면 체크리스트, 작업공정, 일정/지연사유/담당자/메모를 관리할 수 있습니다.
                </p>
              ) : (
                <div className="space-y-3">
                  <div>
                    <div className="text-xs font-bold text-blue-600">{selectedCard.card_no}</div>
                    <div className="text-xs text-slate-700">{selectedCard.description}</div>
                  </div>

                  <div className="rounded-lg border border-blue-100 bg-blue-50/70 p-2.5">
                    <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                      <span>{selectedStageLabel}</span>
                      <span className="text-blue-700">{selectedPct}%</span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="h-full bg-blue-600 transition-all duration-200"
                        style={{ width: `${selectedPct}%` }}
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    {selectedChecklistItems.map((item) => (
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

                  <form
                    onSubmit={handleSaveCardDetails}
                    className="space-y-2 border-t border-slate-200 pt-3 text-xs"
                  >
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block font-semibold text-slate-600">담당자</label>
                        <input
                          type="text"
                          value={editForm.assignee}
                          onChange={(e) => setEditForm((p) => ({ ...p, assignee: e.target.value }))}
                          className="w-full rounded border border-slate-300 px-2 py-1"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-semibold text-slate-600">Zone</label>
                        <select
                          value={editForm.zone}
                          onChange={(e) => setEditForm((p) => ({ ...p, zone: e.target.value }))}
                          className="w-full rounded border border-slate-300 px-2 py-1"
                        >
                          {CARD_ZONE_OPTIONS.map((z) => (
                            <option key={z} value={z}>
                              {z}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block font-semibold text-slate-600">STA</label>
                        <input
                          type="text"
                          value={editForm.sta}
                          onChange={(e) => setEditForm((p) => ({ ...p, sta: e.target.value }))}
                          className="w-full rounded border border-slate-300 px-2 py-1"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-semibold text-slate-600">BL</label>
                        <input
                          type="text"
                          value={editForm.bl}
                          onChange={(e) => setEditForm((p) => ({ ...p, bl: e.target.value }))}
                          className="w-full rounded border border-slate-300 px-2 py-1"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block font-semibold text-slate-600">지연사유</label>
                        <select
                          value={editForm.delay_tag}
                          onChange={(e) => setEditForm((p) => ({ ...p, delay_tag: e.target.value }))}
                          className="w-full rounded border border-slate-300 px-2 py-1"
                        >
                          {DELAY_TAG_OPTIONS.map((tag) => (
                            <option key={tag} value={tag}>
                              {tag}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block font-semibold text-slate-600">지연 세부</label>
                        <input
                          type="text"
                          value={editForm.delay_sub}
                          onChange={(e) => setEditForm((p) => ({ ...p, delay_sub: e.target.value }))}
                          className="w-full rounded border border-slate-300 px-2 py-1"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block font-semibold text-slate-600">계획 시작</label>
                        <input
                          type="date"
                          value={editForm.plan_start}
                          onChange={(e) => setEditForm((p) => ({ ...p, plan_start: e.target.value }))}
                          className="w-full rounded border border-slate-300 px-2 py-1"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-semibold text-slate-600">계획 종료</label>
                        <input
                          type="date"
                          value={editForm.plan_end}
                          onChange={(e) => setEditForm((p) => ({ ...p, plan_end: e.target.value }))}
                          className="w-full rounded border border-slate-300 px-2 py-1"
                        />
                      </div>
                    </div>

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
                      <label className="mb-1 block font-semibold text-slate-600">현장 메모</label>
                      <textarea
                        rows={3}
                        value={editForm.note}
                        onChange={(e) => setEditForm((p) => ({ ...p, note: e.target.value }))}
                        className="w-full rounded border border-slate-300 p-2"
                      />
                    </div>

                    <button
                      type="submit"
                      className="w-full rounded-lg bg-blue-600 py-1.5 font-semibold text-white hover:bg-blue-700"
                    >
                      상세 정보 저장
                    </button>
                  </form>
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