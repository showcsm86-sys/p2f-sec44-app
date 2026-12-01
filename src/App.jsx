import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from './lib/supabase';
import { MASTER_S4_SM_CARDS } from './data/masterS4Cards';

const DEFAULT_AIRCRAFTS = ['1호기', '2호기'];
const STATUS_OPTIONS = ['대기', '진행중', 'Hold', 'QA대기', 'Closed'];
const ZONE_OPTIONS = ['전체', 'Center Tank', 'Pressure Deck', 'Wheel Well'];
const STORAGE_AIRCRAFT_KEY = 'p2f_sec44_aircraft_list_v1';

export default function App() {
  // 저장된 호기 목록 불러오기 (기본 1호기, 2호기 + 3호기, 4호기 등 추가된 호기)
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
  const [errorMsg, setErrorMsg] = useState('');
  const [newChecklistTitle, setNewChecklistTitle] = useState('');
  const [newChildForm, setNewChildForm] = useState({
    parent_id: '',
    card_no: '',
    description: '',
    zone: 'Center Tank',
    sta: '',
    bl: '',
  });

  // 호기 목록을 브라우저에 저장하고, DB에 이미 존재하는 호기도 자동 합치기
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

  // 새 호기(3호기, 4호기 등) 창 추가
  const handleAddAircraft = (e) => {
    e.preventDefault();
    const name = newAircraftName.trim();
    if (!name) return;

    const updated = Array.from(new Set([...aircraftList, name]));
    saveAircraftList(updated);
    setActiveAircraft(name);
    setNewAircraftName('');
  };

  // 현재 선택된 호기로 활동 로그 기록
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

  // 현재 선택된 호기 전용 창 데이터만 조회
  const loadAircraftWorkspace = useCallback(async (aircraftNo) => {
    setLoading(true);
    setErrorMsg('');
    setSelectedCardId(null);

    try {
      // DB에 등록된 다른 호기 번호들도 목록에 자동 반영
      const { data: allAircraftRows } = await supabase
        .from('job_cards')
        .select('aircraft_no');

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

  // 현재 호기 창에 S4 정기 -SM 마스터 카드 86건 일괄 등록
  const handleBulkSeedMasterCards = async () => {
    if (seeding) return;
    setSeeding(true);
    setErrorMsg('');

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

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      {/* 상단 호기 전용 창 전환 + 새 호기(3호기, 4호기...) 추가 헤더 */}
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

            {/* 새 호기(예: 3호기, 4호기) 바로 추가하는 입력창 */}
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
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-4 p-4">
        {errorMsg && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {errorMsg}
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
          </aside>
        </div>
      </main>
    </div>
  );
}