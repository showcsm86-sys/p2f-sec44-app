import React, { useEffect, useMemo, useState } from 'react';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
const supabase =
  SUPABASE_URL && SUPABASE_ANON_KEY
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
    : null;

const STATUS_LIST = ['대기', '진행중', 'Hold', 'QA대기', 'Closed'];
const HOLD_REASONS = [
  '엔지니어링(CDF/NRC/EO)',
  '자재/부품 대기',
  '치구/장비 대기',
  'NDT/검사 대기',
  '타팀/선행작업 대기',
  '기타',
];

const NDT_KEYWORDS = ['PT', 'HFEC', 'NDT', 'UT', 'ET', 'MT', 'RT'];

const DEFAULT_ASSIGNEES = [
  '차성민',
  '작업자A',
  '작업자B',
  '인스펙터',
  '엔지니어',
];

function nowIso() {
  return new Date().toISOString();
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function makeId(prefix = 'card') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeStatus(st) {
  if (!st) return '대기';
  const lower = String(st).toLowerCase();
  if (lower === 'closed' || st === '종결' || st === '완료') return 'Closed';
  if (lower === 'hold' || st === '보류') return 'Hold';
  if (st.includes('QA')) return 'QA대기';
  if (st === '진행중' || lower === 'in progress' || lower === 'wip') return '진행중';
  return '대기';
}

function detectCardType(card) {
  if (card.card_type) return card.card_type;
  if (card.cdf_no || String(card.card_no || '').toUpperCase().startsWith('CDF')) {
    return 'CDF';
  }
  if (/-R0?\d+/i.test(String(card.card_no || ''))) {
    return 'R';
  }
  return 'SM';
}

function hasNdtBadge(card) {
  const text = `${card.card_no || ''} ${card.title || ''} ${card.notes || ''} ${(
    card.checklist || []
  )
    .map((i) => i.text || '')
    .join(' ')}`.toUpperCase();
  return NDT_KEYWORDS.some((kw) => new RegExp(`\\b${kw}\\b`).test(text));
}

function calcProgress(card) {
  const list = card.checklist || [];
  if (list.length > 0) {
    const done = list.filter((i) => i.done).length;
    return Math.round((done / list.length) * 100);
  }
  if (typeof card.progress === 'number') return card.progress;
  if (card.status === 'Closed') return 100;
  if (card.status === '진행중') return 40;
  if (card.status === 'QA대기') return 85;
  return 0;
}

function seedCards(aircraft = '1호기') {
  const sm1Id = `${aircraft}-sm-1`;
  const cdf1Id = `${aircraft}-cdf-1`;
  return [
    {
      id: sm1Id,
      aircraft,
      card_no: '777-53-40-FB609-001-SM',
      card_type: 'SM',
      parent_card_id: null,
      cdf_no: '',
      title: 'INSTL - LONGITUDINAL BEAM, LBL96, SEC 44',
      zone: 'SEC 44',
      sta: 'STA 520',
      bl: 'LBL 96',
      opr: '010-990',
      status: '진행중',
      hold_reason: '',
      assignee: '차성민',
      actual_start: todayStr(),
      next_ac_improve: false,
      notes: 'Op. 970 검사 전 CDF/R카드 종결 여부 확인 필요',
      sort_order: 1,
      deleted_at: null,
      checklist: [
        { id: makeId('chk'), text: '기존 브라켓/패스너 탈거 및 홀 상태 점검', done: true },
        { id: makeId('chk'), text: 'Longitudinal Beam 가조립 및 엣지 마진 확인', done: true },
        { id: makeId('chk'), text: 'HFEC / NDT 점검 및 실링 마감', done: false },
        { id: makeId('chk'), text: 'Op. 970 Discrepancy 확인 및 Op. 990 Close', done: false },
      ],
    },
    {
      id: cdf1Id,
      aircraft,
      card_no: 'CDF-26042',
      card_type: 'CDF',
      parent_card_id: sm1Id,
      cdf_no: 'CDF-26042',
      title: '스킨/프레임 간섭 발생에 따른 CDF 발행 및 트림 조치',
      zone: 'SEC 44',
      sta: 'STA 520',
      bl: 'LBL 96',
      opr: '010-990',
      status: '진행중',
      hold_reason: '',
      assignee: '차성민',
      actual_start: todayStr(),
      next_ac_improve: true,
      notes: 'R01 작업카드와 연계 수행 중',
      sort_order: 2,
      deleted_at: null,
      checklist: [
        { id: makeId('chk'), text: 'CDF 이슈 등록 및 엔지니어링 처분 확인', done: true },
        { id: makeId('chk'), text: '연계 R01 카드 수행 및 종결 확인', done: false },
      ],
    },
    {
      id: `${aircraft}-r-1`,
      aircraft,
      card_no: '777-53-40-FB609-001-R01',
      card_type: 'R',
      parent_card_id: cdf1Id,
      cdf_no: '',
      title: '간섭부 트림 및 보강 플레이트 설치 (R01)',
      zone: 'SEC 44',
      sta: 'STA 520',
      bl: 'LBL 96',
      opr: '010-990',
      status: '진행중',
      hold_reason: '',
      assignee: '작업자A',
      actual_start: todayStr(),
      next_ac_improve: false,
      notes: 'CDF-26042 연계 작업카드',
      sort_order: 3,
      deleted_at: null,
      checklist: [
        { id: makeId('chk'), text: '간섭부 트림 및 표면 프라이머 도포', done: true },
        { id: makeId('chk'), text: '보강 플레이트 체결 및 검사', done: false },
      ],
    },
  ];
}

export default function App() {
  const isGanttView = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('view') === 'gantt';
  }, []);

  const [aircraft, setAircraft] = useState('1호기');
  const [cards, setCards] = useState([]);
  const [logs, setLogs] = useState([]);
  const [assignees, setAssignees] = useState(DEFAULT_ASSIGNEES);
  const [newAssignee, setNewAssignee] = useState('');
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState('');

  // 필터 및 펼침 상태
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [onlyOpenCdf, setOnlyOpenCdf] = useState(false);
  const [expandedCardIds, setExpandedCardIds] = useState({});
  const [showTrash, setShowTrash] = useState(false);
  const [showBulkBox, setShowBulkBox] = useState(false);
  const [bulkInput, setBulkInput] = useState('');
  const [bulkPreview, setBulkPreview] = useState([]);

  // CDF 생성 모달 상태
  const [cdfModalOpen, setCdfModalOpen] = useState(false);
  const [cdfTargetParentId, setCdfTargetParentId] = useState('');
  const [cdfNoInput, setCdfNoInput] = useState('');
  const [cdfTitleInput, setCdfTitleInput] = useState('');
  const [cdfAssigneeInput, setCdfAssigneeInput] = useState('차성민');

  // 하위 카드(R01/R02 또는 일반 하위카드) 등록 모달 상태
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [subParentCard, setSubParentCard] = useState(null);
  const [subCardNoInput, setSubCardNoInput] = useState('');
  const [subTitleInput, setSubTitleInput] = useState('');
  const [subTypeInput, setSubTypeInput] = useState('R');
  const [subAssigneeInput, setSubAssigneeInput] = useState('작업자A');

  // Hold 사유 모달 상태
  const [holdModal, setHoldModal] = useState(null); // { cardId, reason, detail }

  // Op. 970 / Closed 종결 확인 모달 상태
  const [closeGuardModal, setCloseGuardModal] = useState(null);
  // { cardId, nextStatus, unclosedItems: [], cdfNumbers: [] }

  // 체크리스트 새 항목 입력
  const [newChecklistText, setNewChecklistText] = useState({});

  const showToast = (msg) => {
    setToast(msg);
    window.clearTimeout(window.__p2fToastTimer);
    window.__p2fToastTimer = window.setTimeout(() => setToast(''), 2800);
  };

  const writeLog = async (targetCard, actionType, detail) => {
    const entry = {
      id: makeId('log'),
      aircraft: targetCard?.aircraft || aircraft,
      card_id: targetCard?.id || null,
      card_no: targetCard?.card_no || '',
      action_type: actionType,
      detail,
      actor: targetCard?.assignee || '차성민',
      created_at: nowIso(),
    };
    setLogs((prev) => [entry, ...prev]);

    if (supabase) {
      try {
        await supabase.from('activity_logs').insert([entry]);
      } catch {
        // DB 테이블 미구성 시 로컬 상태 유지
      }
    }
  };

  // 초기 데이터 로드
  useEffect(() => {
    let active = true;
    async function loadAll() {
      setLoading(true);
      const localKey = `p2f_cards_${aircraft}`;
      const logKey = `p2f_logs_${aircraft}`;

      if (supabase) {
        try {
          const { data: dbCards, error } = await supabase
            .from('job_cards')
            .select('*')
            .eq('aircraft', aircraft)
            .order('sort_order', { ascending: true });

          if (!error && dbCards && dbCards.length > 0) {
            let checklistMap = {};
            try {
              const { data: chkRows } = await supabase
                .from('card_checklist_items')
                .select('*');
              if (chkRows) {
                for (const row of chkRows) {
                  checklistMap[row.card_id] = checklistMap[row.card_id] || [];
                  checklistMap[row.card_id].push({
                    id: row.id,
                    text: row.title || row.text || '',
                    done: Boolean(row.is_done ?? row.done),
                  });
                }
              }
            } catch {
              // 체크리스트 테이블 생략 가능
            }

            if (active) {
              const merged = dbCards.map((c) => ({
                ...c,
                status: normalizeStatus(c.status),
                card_type: detectCardType(c),
                checklist: checklistMap[c.id] || c.checklist || [],
              }));
              setCards(merged);
              setLoading(false);
              return;
            }
          }
        } catch {
          // 폴백으로 진행
        }
      }

      if (active) {
        const saved = localStorage.getItem(localKey);
        if (saved) {
          try {
            setCards(JSON.parse(saved));
          } catch {
            setCards(seedCards(aircraft));
          }
        } else {
          setCards(seedCards(aircraft));
        }

        const savedLogs = localStorage.getItem(logKey);
        if (savedLogs) {
          try {
            setLogs(JSON.parse(savedLogs));
          } catch {
            setLogs([]);
          }
        }
        setLoading(false);
      }
    }

    loadAll();
    return () => {
      active = false;
    };
  }, [aircraft]);

  // 로컬 백업 동기화
  useEffect(() => {
    if (!loading) {
      localStorage.setItem(`p2f_cards_${aircraft}`, JSON.stringify(cards));
    }
  }, [cards, aircraft, loading]);

  useEffect(() => {
    if (!loading) {
      localStorage.setItem(`p2f_logs_${aircraft}`, JSON.stringify(logs));
    }
  }, [logs, aircraft, loading]);

  // 크로스 탭/간트뷰 동기화
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === `p2f_cards_${aircraft}` && e.newValue) {
        try {
          setCards(JSON.parse(e.newValue));
        } catch {
          // 무시
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [aircraft]);

  const activeCards = useMemo(
    () =>
      cards
        .filter((c) => !c.deleted_at)
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)),
    [cards]
  );

  const trashedCards = useMemo(
    () => cards.filter((c) => Boolean(c.deleted_at)),
    [cards]
  );

  // 특정 카드의 자손(하위 CDF, R01/R02 등) 수집
  const getDescendants = (parentId) => {
    const result = [];
    const direct = activeCards.filter((c) => c.parent_card_id === parentId);
    for (const child of direct) {
      result.push(child);
      result.push(...getDescendants(child.id));
    }
    return result;
  };

  // 특정 카드에 연결된 CDF 목록 조회
  const getLinkedCdfs = (card) => {
    const list = [];
    if (detectCardType(card) === 'CDF') {
      list.push(card);
    }
    for (const desc of getDescendants(card.id)) {
      if (detectCardType(desc) === 'CDF') {
        list.push(desc);
      }
    }
    return list;
  };

  // Op. 970 기입용 CDF 번호 문자열 생성
  const getOp970CdfNumbers = (card) => {
    const cdfs = getLinkedCdfs(card);
    return cdfs
      .map((c) => (c.cdf_no || c.card_no || '').trim())
      .filter(Boolean);
  };

  // 미종결 하위 CDF / R카드 확인
  const getUnclosedDescendants = (cardId) => {
    return getDescendants(cardId).filter((d) => d.status !== 'Closed');
  };

  // 최상위(루트) 카드: SM 카드이거나, 부모가 없는 R/CDF 카드
  const rootCards = useMemo(() => {
    const idSet = new Set(activeCards.map((c) => c.id));
    return activeCards.filter(
      (c) => !c.parent_card_id || !idSet.has(c.parent_card_id)
    );
  }, [activeCards]);

  // 검색/필터 적용
  const filteredRootCards = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return rootCards.filter((root) => {
      const descList = getDescendants(root.id);
      const group = [root, ...descList];

      if (onlyOpenCdf) {
        const hasOpenCdf = group.some(
          (item) => detectCardType(item) === 'CDF' && item.status !== 'Closed'
        );
        if (!hasOpenCdf) return false;
      }

      if (statusFilter !== 'ALL') {
        const matchesStatus = group.some((item) => item.status === statusFilter);
        if (!matchesStatus) return false;
      }

      if (q) {
        const hay = group
          .map(
            (item) =>
              `${item.card_no || ''} ${item.cdf_no || ''} ${item.title || ''} ${
                item.zone || ''
              } ${item.sta || ''} ${item.bl || ''} ${item.assignee || ''} ${
                item.notes || ''
              }`
          )
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [rootCards, activeCards, searchText, statusFilter, onlyOpenCdf]);

  const persistCardUpsert = async (cardObj) => {
    if (!supabase) return;
    try {
      const payload = {
        id: cardObj.id,
        aircraft: cardObj.aircraft,
        card_no: cardObj.card_no,
        card_type: cardObj.card_type || detectCardType(cardObj),
        parent_card_id: cardObj.parent_card_id || null,
        cdf_no: cardObj.cdf_no || '',
        title: cardObj.title,
        zone: cardObj.zone || '',
        sta: cardObj.sta || '',
        bl: cardObj.bl || '',
        opr: cardObj.opr || '',
        status: cardObj.status,
        hold_reason: cardObj.hold_reason || '',
        assignee: cardObj.assignee || '',
        actual_start: cardObj.actual_start || null,
        next_ac_improve: Boolean(cardObj.next_ac_improve),
        notes: cardObj.notes || '',
        sort_order: cardObj.sort_order ?? 0,
        deleted_at: cardObj.deleted_at || null,
      };
      await supabase.from('job_cards').upsert([payload]);
    } catch {
      // 추가 컬럼 미존재 시 기본 컬럼으로 재시도
      try {
        await supabase.from('job_cards').upsert([
          {
            id: cardObj.id,
            aircraft: cardObj.aircraft,
            card_no: cardObj.card_no,
            title: cardObj.title,
            status: cardObj.status,
            assignee: cardObj.assignee || '',
            notes: cardObj.notes || '',
            sort_order: cardObj.sort_order ?? 0,
            deleted_at: cardObj.deleted_at || null,
          },
        ]);
      } catch {
        // 무시
      }
    }
  };

  // CDF 생성 모달 열기
  const openCreateCdfModal = (parentId = '') => {
    const defaultParent =
      parentId || (rootCards[0] ? rootCards[0].id : '');
    setCdfTargetParentId(defaultParent);
    setCdfNoInput('');
    setCdfTitleInput('');
    setCdfAssigneeInput('차성민');
    setCdfModalOpen(true);
  };

  // CDF 하위 카드 생성
  const handleCreateCdf = async (e) => {
    e.preventDefault();
    if (!cdfTargetParentId) {
      showToast('연계할 원본 카드를 선택해 주세요.');
      return;
    }
    const parent = activeCards.find((c) => c.id === cdfTargetParentId);
    const cleanNo =
      cdfNoInput.trim() || `CDF-${Math.floor(10000 + Math.random() * 90000)}`;
    const cleanTitle =
      cdfTitleInput.trim() || `${cleanNo} 이슈 조치 및 종결 확인`;

    const maxOrder = cards.reduce((m, c) => Math.max(m, c.sort_order ?? 0), 0);
    const newCdfCard = {
      id: makeId('cdf'),
      aircraft,
      card_no: cleanNo,
      card_type: 'CDF',
      parent_card_id: cdfTargetParentId,
      cdf_no: cleanNo,
      title: cleanTitle,
      zone: parent?.zone || '',
      sta: parent?.sta || '',
      bl: parent?.bl || '',
      opr: parent?.opr || '010-990',
      status: '진행중',
      hold_reason: '',
      assignee: cdfAssigneeInput || '차성민',
      actual_start: todayStr(),
      next_ac_improve: false,
      notes: `연계 원본카드: ${parent?.card_no || cdfTargetParentId}`,
      sort_order: maxOrder + 1,
      deleted_at: null,
      checklist: [
        { id: makeId('chk'), text: `${cleanNo} 발행 확인 및 조치 수행`, done: false },
        { id: makeId('chk'), text: '연계 R카드(R01/R02) 및 CDF 종결 확인', done: false },
      ],
    };

    setCards((prev) => [...prev, newCdfCard]);
    setExpandedCardIds((prev) => ({
      ...prev,
      [cdfTargetParentId]: true,
      [newCdfCard.id]: true,
    }));
    setCdfModalOpen(false);
    await persistCardUpsert(newCdfCard);
    await writeLog(
      parent || newCdfCard,
      'CDF_CREATE',
      `[${parent?.card_no || ''}] 연계 ${cleanNo} 하위 카드 생성: ${cleanTitle}`
    );
    showToast(`${cleanNo} 하위 CDF 카드가 생성되었습니다.`);
  };

  // 하위 카드(CDF 하위의 R01/R02 또는 원본 카드 하위의 초기 R01/하위카드) 모달 열기
  const openCreateSubModal = (parentCard, suggestedType = 'R') => {
    setSubParentCard(parentCard);
    setSubTypeInput(suggestedType);
    const baseCode = (parentCard.card_no || '').replace(/-CDF.*$/i, '');
    const siblingCount = activeCards.filter(
      (c) => c.parent_card_id === parentCard.id
    ).length;
    setSubCardNoInput(
      suggestedType === 'R'
        ? `${baseCode}-R0${siblingCount + 1}`
        : `${baseCode}-SM${siblingCount + 1}`
    );
    setSubTitleInput('');
    setSubAssigneeInput('작업자A');
    setSubModalOpen(true);
  };

  // 하위 카드 등록 처리
  const handleCreateSubCard = async (e) => {
    e.preventDefault();
    if (!subParentCard) return;
    const code =
      subCardNoInput.trim() ||
      `${subParentCard.card_no}-R0${
        activeCards.filter((c) => c.parent_card_id === subParentCard.id).length +
        1
      }`;
    const title = subTitleInput.trim() || '하위 작업카드 수행';
    const maxOrder = cards.reduce((m, c) => Math.max(m, c.sort_order ?? 0), 0);

    const newSub = {
      id: makeId('sub'),
      aircraft,
      card_no: code,
      card_type: subTypeInput,
      parent_card_id: subParentCard.id,
      cdf_no: '',
      title,
      zone: subParentCard.zone || '',
      sta: subParentCard.sta || '',
      bl: subParentCard.bl || '',
      opr: subParentCard.opr || '',
      status: '진행중',
      hold_reason: '',
      assignee: subAssigneeInput || '작업자A',
      actual_start: todayStr(),
      next_ac_improve: false,
      notes: `상위카드(${subParentCard.card_no}) 하위 등록`,
      sort_order: maxOrder + 1,
      deleted_at: null,
      checklist: [],
    };

    setCards((prev) => [...prev, newSub]);
    setExpandedCardIds((prev) => ({
      ...prev,
      [subParentCard.id]: true,
    }));
    setSubModalOpen(false);
    await persistCardUpsert(newSub);
    await writeLog(
      subParentCard,
      'SUBCARD_CREATE',
      `[${subParentCard.card_no}] 하위에 ${code} 카드 등록: ${title}`
    );
    showToast(`${code} 하위 카드가 등록되었습니다.`);
  };

  const applyStatusChange = async (cardId, nextStatus, holdReason = '') => {
    const target = activeCards.find((c) => c.id === cardId);
    if (!target) return;

    const updated = {
      ...target,
      status: nextStatus,
      hold_reason: nextStatus === 'Hold' ? holdReason : '',
      actual_start:
        nextStatus === '진행중' && !target.actual_start
          ? todayStr()
          : target.actual_start,
    };

    setCards((prev) => prev.map((c) => (c.id === cardId ? updated : c)));
    await persistCardUpsert(updated);
    await writeLog(
      updated,
      'STATUS_CHANGE',
      `상태 변경: ${target.status} → ${nextStatus}${
        holdReason ? ` (${holdReason})` : ''
      }`
    );
    showToast(`${target.card_no} 상태가 [${nextStatus}]로 변경되었습니다.`);
  };

  // 상태 변경 요청 (Hold 사유 및 Op. 970 / 미종결 하위 CDF·R카드 확인)
  const handleRequestStatusChange = (cardId, nextStatus) => {
    const target = activeCards.find((c) => c.id === cardId);
    if (!target || target.status === nextStatus) return;

    if (nextStatus === 'Hold') {
      setHoldModal({
        cardId,
        reason: target.hold_reason || HOLD_REASONS[0],
        detail: '',
      });
      return;
    }

    if (nextStatus === 'Closed') {
      const unclosed = getUnclosedDescendants(cardId);
      const cdfNums = getOp970CdfNumbers(target);
      if (unclosed.length > 0 || cdfNums.length > 0) {
        setCloseGuardModal({
          cardId,
          cardNo: target.card_no,
          nextStatus,
          unclosedItems: unclosed.map(
            (u) => `[${detectCardType(u)}] ${u.card_no} (${u.status})`
          ),
          cdfNumbers: cdfNums,
        });
        return;
      }
    }

    applyStatusChange(cardId, nextStatus);
  };

  // 체크리스트 토글
  const toggleChecklistItem = async (cardId, itemId) => {
    const target = activeCards.find((c) => c.id === cardId);
    if (!target) return;
    let toggledItem = null;
    const nextList = (target.checklist || []).map((item) => {
      if (item.id === itemId) {
        toggledItem = { ...item, done: !item.done };
        return toggledItem;
      }
      return item;
    });

    const updated = { ...target, checklist: nextList };
    setCards((prev) => prev.map((c) => (c.id === cardId ? updated : c)));
    if (toggledItem) {
      await writeLog(
        updated,
        'CHECKLIST',
        `${toggledItem.done ? '체크 완료' : '체크 해제'}: ${toggledItem.text}`
      );
    }
  };

  const addChecklistItem = async (cardId) => {
    const text = (newChecklistText[cardId] || '').trim();
    if (!text) return;
    const target = activeCards.find((c) => c.id === cardId);
    if (!target) return;
    const nextList = [
      ...(target.checklist || []),
      { id: makeId('chk'), text, done: false },
    ];
    const updated = { ...target, checklist: nextList };
    setCards((prev) => prev.map((c) => (c.id === cardId ? updated : c)));
    setNewChecklistText((prev) => ({ ...prev, [cardId]: '' }));
    await writeLog(updated, 'CHECKLIST_ADD', `체크 항목 추가: ${text}`);
  };

  const toggleNextAcImprove = async (cardId) => {
    const target = activeCards.find((c) => c.id === cardId);
    if (!target) return;
    const updated = {
      ...target,
      next_ac_improve: !target.next_ac_improve,
    };
    setCards((prev) => prev.map((c) => (c.id === cardId ? updated : c)));
    await persistCardUpsert(updated);
    await writeLog(
      updated,
      'IMPROVE_FLAG',
      `차기 호기 개선 반영: ${updated.next_ac_improve ? 'ON' : 'OFF'}`
    );
  };

  // 카드 순서 이동 (▲/▼)
  const moveCardOrder = async (cardId, dir) => {
    const idx = activeCards.findIndex((c) => c.id === cardId);
    const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= activeCards.length) return;

    const a = { ...activeCards[idx] };
    const b = { ...activeCards[swapIdx] };
    const tempOrder = a.sort_order ?? idx;
    a.sort_order = b.sort_order ?? swapIdx;
    b.sort_order = tempOrder;

    setCards((prev) =>
      prev.map((c) => (c.id === a.id ? a : c.id === b.id ? b : c))
    );
    await persistCardUpsert(a);
    await persistCardUpsert(b);
  };

  // 소프트 삭제(휴지통 이동) 및 복구
  const softDeleteCard = async (cardId) => {
    const target = cards.find((c) => c.id === cardId);
    if (!target) return;
    const updated = { ...target, deleted_at: nowIso() };
    setCards((prev) => prev.map((c) => (c.id === cardId ? updated : c)));
    await persistCardUpsert(updated);
    await writeLog(updated, 'DELETE', `휴지통 이동: ${target.card_no}`);
    showToast(`${target.card_no} 카드가 휴지통으로 이동했습니다.`);
  };

  const restoreCard = async (cardId) => {
    const target = cards.find((c) => c.id === cardId);
    if (!target) return;
    const updated = { ...target, deleted_at: null };
    setCards((prev) => prev.map((c) => (c.id === cardId ? updated : c)));
    await persistCardUpsert(updated);
    await writeLog(updated, 'RESTORE', `카드 복구: ${target.card_no}`);
    showToast(`${target.card_no} 카드가 복구되었습니다.`);
  };

  // 8열 파이프(|) 일괄등록 파싱 및 등록
  const parseBulkLines = (raw) => {
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, idx) => {
        const cols = line.split('|').map((s) => s.trim());
        const [
          cardNo = '',
          kind = 'SM',
          parentCode = '',
          zone = '',
          sta = '',
          bl = '',
          opr = '',
          title = '',
        ] = cols;
        return {
          idx,
          card_no: cardNo || `CARD-${idx + 1}`,
          kind: kind || 'SM',
          parentCode,
          zone,
          sta,
          bl,
          opr,
          title: title || cardNo || `작업카드 ${idx + 1}`,
        };
      });
  };

  const handlePreviewBulk = () => {
    setBulkPreview(parseBulkLines(bulkInput));
  };

  const handleConfirmBulk = async () => {
    const rows = bulkPreview.length > 0 ? bulkPreview : parseBulkLines(bulkInput);
    if (rows.length === 0) return;

    const maxOrder = cards.reduce((m, c) => Math.max(m, c.sort_order ?? 0), 0);
    const createdList = [];

    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      const matchedParent = r.parentCode
        ? [...activeCards, ...createdList].find(
            (c) =>
              String(c.card_no).toLowerCase() === r.parentCode.toLowerCase()
          )
        : null;

      const isCdf =
        r.kind.toUpperCase() === 'CDF' ||
        r.card_no.toUpperCase().startsWith('CDF');
      const isR =
        r.kind.toUpperCase().startsWith('R') ||
        /-R0?\d+/i.test(r.card_no);

      createdList.push({
        id: makeId('bulk'),
        aircraft,
        card_no: r.card_no,
        card_type: isCdf ? 'CDF' : isR ? 'R' : 'SM',
        parent_card_id: matchedParent ? matchedParent.id : null,
        cdf_no: isCdf ? r.card_no : '',
        title: r.title,
        zone: r.zone,
        sta: r.sta,
        bl: r.bl,
        opr: r.opr,
        status: '대기',
        hold_reason: '',
        assignee: '차성민',
        actual_start: '',
        next_ac_improve: false,
        notes: r.opr ? `Opr: ${r.opr}` : '',
        sort_order: maxOrder + i + 1,
        deleted_at: null,
        checklist: [],
      });
    }

    setCards((prev) => [...prev, ...createdList]);
    setBulkInput('');
    setBulkPreview([]);
    setShowBulkBox(false);
    for (const item of createdList) {
      await persistCardUpsert(item);
    }
    await writeLog(
      createdList[0],
      'BULK_ADD',
      `일괄등록 ${createdList.length}건 추가`
    );
    showToast(`${createdList.length}건의 카드가 등록되었습니다.`);
  };

  // 간트차트 팝업 뷰 (?view=gantt)
  if (isGanttView) {
    return (
      <div style={{ padding: 20, fontFamily: 'sans-serif', background: '#f8fafc', minHeight: '100vh' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div>
            <h2 style={{ margin: 0 }}>P2F Sec 44-45 간트 / 진행 현황 ({aircraft})</h2>
            <p style={{ margin: '4px 0 0', color: '#64748b', fontSize: 13 }}>
              메인 화면과 실시간 동기화됩니다.
            </p>
          </div>
          <select value={aircraft} onChange={(e) => setAircraft(e.target.value)} style={{ padding: 6 }}>
            <option value="1호기">1호기</option>
            <option value="2호기">2호기</option>
          </select>
        </div>

        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          {activeCards.map((c) => {
            const pct = calcProgress(c);
            const cType = detectCardType(c);
            return (
              <div
                key={c.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '240px 1fr 90px',
                  alignItems: 'center',
                  gap: 12,
                  padding: '8px 4px',
                  borderBottom: '1px solid #f1f5f9',
                  paddingLeft: c.parent_card_id ? 24 : 4,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  {c.parent_card_id ? '└ ' : ''}
                  {c.card_no}{' '}
                  <span style={{ fontSize: 11, color: '#2563eb' }}>[{cType}]</span>
                </div>
                <div style={{ background: '#e2e8f0', height: 14, borderRadius: 999, overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${pct}%`,
                      height: '100%',
                      background: c.status === 'Closed' ? '#16a34a' : c.status === 'Hold' ? '#d97706' : '#2563eb',
                    }}
                  />
                </div>
                <div style={{ fontSize: 12, textAlign: 'right', fontWeight: 600 }}>
                  {pct}% ({c.status})
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // 계층형 카드 렌더링 (원본 SM -> 하위 CDF -> 하위 R01/R02 또는 직속 R01)
  const renderCardTree = (card, depth = 0) => {
    const children = activeCards.filter((c) => c.parent_card_id === card.id);
    const linkedCdfs = getLinkedCdfs(card);
    const openCdfCount = linkedCdfs.filter((c) => c.status !== 'Closed').length;
    const op970Nums = getOp970CdfNumbers(card);
    const cardType = detectCardType(card);
    const isExpanded = Boolean(expandedCardIds[card.id]);
    const pct = calcProgress(card);
    const ndt = hasNdtBadge(card);

    return (
      <div
        key={card.id}
        style={{
          marginLeft: depth > 0 ? 22 : 0,
          marginTop: depth > 0 ? 8 : 10,
          paddingLeft: depth > 0 ? 12 : 16,
          paddingRight: 16,
          paddingTop: 12,
          paddingBottom: 12,
          borderLeft: depth > 0 ? '2px solid #cbd5e1' : '1px solid #e2e8f0',
          borderTop: depth === 0 ? '1px solid #e2e8f0' : '1px solid #e2e8f0',
          borderRight: depth === 0 ? '1px solid #e2e8f0' : '1px solid #e2e8f0',
          borderBottom: depth === 0 ? '1px solid #e2e8f0' : '1px solid #e2e8f0',
          borderRadius: 10,
          background: depth === 0 ? '#ffffff' : cardType === 'CDF' ? '#fff8f8' : '#f8fafc',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ flex: '1 1 380px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              {children.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setExpandedCardIds((prev) => ({
                      ...prev,
                      [card.id]: !prev[card.id],
                    }))
                  }
                  style={{
                    border: '1px solid #cbd5e1',
                    background: '#fff',
                    borderRadius: 6,
                    padding: '1px 6px',
                    cursor: 'pointer',
                    fontSize: 12,
                  }}
                >
                  {isExpanded ? '▼' : '▶'} {children.length}
                </button>
              )}

              <span style={{ fontWeight: 700, fontSize: 14, color: '#0f172a' }}>
                {card.card_no}
              </span>

              {cardType === 'CDF' && (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background: '#fee2e2',
                    color: '#b91c1c',
                    border: '1px solid #fca5a5',
                  }}
                >
                  CDF
                </span>
              )}

              {cardType === 'R' && (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background: '#e0e7ff',
                    color: '#3730a3',
                    border: '1px solid #a5b4fc',
                  }}
                >
                  R카드
                </span>
              )}

              {linkedCdfs.length > 0 && depth === 0 && (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: openCdfCount > 0 ? '#fef2f2' : '#f0fdf4',
                    color: openCdfCount > 0 ? '#dc2626' : '#15803d',
                    border: `1px solid ${openCdfCount > 0 ? '#fca5a5' : '#86efac'}`,
                  }}
                >
                  CDF {linkedCdfs.length}건 (미결 {openCdfCount})
                </span>
              )}

              {ndt && (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background: '#fef3c7',
                    color: '#92400e',
                    border: '1px solid #fcd34d',
                  }}
                >
                  ⚠️ NDT
                </span>
              )}

              <span style={{ fontSize: 12, color: '#475569', fontWeight: 600 }}>
                [{pct}%]
              </span>
            </div>

            <div style={{ fontSize: 13, color: '#334155', marginTop: 4 }}>
              {card.title}
            </div>

            <div style={{ fontSize: 11, color: '#64748b', marginTop: 4 }}>
              {[card.zone, card.sta, card.bl, card.opr ? `Opr ${card.opr}` : '']
                .filter(Boolean)
                .join(' · ')}{' '}
              {card.assignee ? `| 담당: ${card.assignee}` : ''}{' '}
              {card.hold_reason ? `| 보류사유: ${card.hold_reason}` : ''}
            </div>

            {op970Nums.length > 0 && depth === 0 && (
              <div
                style={{
                  marginTop: 6,
                  fontSize: 11,
                  color: '#334155',
                  background: '#f1f5f9',
                  padding: '4px 8px',
                  borderRadius: 6,
                  display: 'inline-block',
                }}
              >
                Op. 970 CDF 기입: <b>{op970Nums.join(' ; ')}</b>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              onClick={() =>
                setExpandedCardIds((prev) => ({
                  ...prev,
                  [card.id]: !prev[card.id],
                }))
              }
              style={{
                border: '1px solid #cbd5e1',
                background: '#fff',
                borderRadius: 7,
                padding: '5px 9px',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              상세·체크
            </button>

            {depth === 0 && (
              <button
                type="button"
                onClick={() => openCreateCdfModal(card.id)}
                style={{
                  border: '1px solid #fca5a5',
                  background: '#fff5f5',
                  color: '#b91c1c',
                  borderRadius: 7,
                  padding: '5px 9px',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                + CDF 생성
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                openCreateSubModal(card, cardType === 'CDF' ? 'R' : 'R')
              }
              style={{
                border: '1px solid #cbd5e1',
                background: '#fff',
                borderRadius: 7,
                padding: '5px 9px',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              + {cardType === 'CDF' ? 'R01/R02 등록' : '하위카드'}
            </button>

            <select
              value={card.status}
              onChange={(e) => handleRequestStatusChange(card.id, e.target.value)}
              style={{
                padding: '5px 8px',
                borderRadius: 7,
                border: '1px solid #cbd5e1',
                fontSize: 12,
                fontWeight: 600,
                background: card.status === 'Closed' ? '#dcfce7' : '#fff',
              }}
            >
              {STATUS_LIST.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => moveCardOrder(card.id, 'up')}
              title="위로 이동"
              style={{ border: '1px solid #e2e8f0', background: '#fff', borderRadius: 6, padding: '4px 6px', fontSize: 11, cursor: 'pointer' }}
            >
              ▲
            </button>
            <button
              type="button"
              onClick={() => moveCardOrder(card.id, 'down')}
              title="아래로 이동"
              style={{ border: '1px solid #e2e8f0', background: '#fff', borderRadius: 6, padding: '4px 6px', fontSize: 11, cursor: 'pointer' }}
            >
              ▼
            </button>
            <button
              type="button"
              onClick={() => softDeleteCard(card.id)}
              title="휴지통으로 이동"
              style={{ border: '1px solid #fecaca', background: '#fff', color: '#dc2626', borderRadius: 6, padding: '4px 7px', fontSize: 11, cursor: 'pointer' }}
            >
              삭제
            </button>
          </div>
        </div>

        {/* 상세 & 체크리스트 영역 */}
        {isExpanded && (
          <div
            style={{
              marginTop: 10,
              paddingTop: 10,
              borderTop: '1px dashed #e2e8f0',
              fontSize: 12,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                담당자:
                <select
                  value={card.assignee || ''}
                  onChange={async (e) => {
                    const updated = { ...card, assignee: e.target.value };
                    setCards((prev) =>
                      prev.map((c) => (c.id === card.id ? updated : c))
                    );
                    await persistCardUpsert(updated);
                  }}
                  style={{ padding: '3px 6px', borderRadius: 6, border: '1px solid #cbd5e1' }}
                >
                  <option value="">미지정</option>
                  {assignees.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={Boolean(card.next_ac_improve)}
                  onChange={() => toggleNextAcImprove(card.id)}
                />
                차기 호기 개선 반영 (`next_ac_improve`)
              </label>
            </div>

            <div style={{ marginBottom: 8 }}>
              {(card.checklist || []).map((item) => (
                <div
                  key={item.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '3px 0',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(item.done)}
                    onChange={() => toggleChecklistItem(card.id, item.id)}
                  />
                  <span
                    style={{
                      textDecoration: item.done ? 'line-through' : 'none',
                      color: item.done ? '#94a3b8' : '#1e293b',
                    }}
                  >
                    {item.text}
                  </span>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                placeholder="체크리스트 항목 추가..."
                value={newChecklistText[card.id] || ''}
                onChange={(e) =>
                  setNewChecklistText((prev) => ({
                    ...prev,
                    [card.id]: e.target.value,
                  }))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addChecklistItem(card.id);
                  }
                }}
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  borderRadius: 6,
                  border: '1px solid #cbd5e1',
                  fontSize: 12,
                }}
              />
              <button
                type="button"
                onClick={() => addChecklistItem(card.id)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 6,
                  border: '1px solid #cbd5e1',
                  background: '#f8fafc',
                  cursor: 'pointer',
                  fontSize: 12,
                }}
              >
                추가
              </button>
            </div>
          </div>
        )}

        {/* 하위 카드(CDF, R01/R02 등) */}
        {children.length > 0 && (
          <div style={{ marginTop: 6 }}>
            {children.map((ch) => renderCardTree(ch, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#f1f5f9',
        color: '#0f172a',
        padding: 18,
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif',
      }}
    >
      <div style={{ maxWidth: 1060, margin: '0 auto' }}>
        {toast && (
          <div
            style={{
              position: 'fixed',
              bottom: 20,
              right: 20,
              background: '#0f172a',
              color: '#fff',
              padding: '10px 14px',
              borderRadius: 10,
              fontSize: 13,
              zIndex: 99,
              boxShadow: '0 10px 25px rgba(0,0,0,0.2)',
            }}
          >
            {toast}
          </div>
        )}

        {/* 상단 헤더 */}
        <div
          style={{
            background: '#fff',
            border: '1px solid #e2e8f0',
            borderRadius: 12,
            padding: 16,
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            marginBottom: 14,
          }}
        >
          <div>
            <h1 style={{ margin: 0, fontSize: 18 }}>
              P2F Sec 44-45 공정 &amp; CDF / R카드 관리
            </h1>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: '#64748b' }}>
              CDF 생성 → 하위 CDF 카드 &amp; R01/R02 연계 → Op. 970 종결 점검
            </p>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <select
              value={aircraft}
              onChange={(e) => setAircraft(e.target.value)}
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                fontWeight: 700,
              }}
            >
              <option value="1호기">1호기</option>
              <option value="2호기">2호기</option>
            </select>

            <button
              type="button"
              onClick={() => openCreateCdfModal('')}
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                border: '1px solid #dc2626',
                background: '#dc2626',
                color: '#fff',
                fontWeight: 700,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              + CDF 생성
            </button>

            <button
              type="button"
              onClick={() => setShowBulkBox((v) => !v)}
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                background: '#fff',
                fontWeight: 600,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              일괄등록(8열)
            </button>

            <button
              type="button"
              onClick={() =>
                window.open(
                  `${window.location.pathname}?view=gantt`,
                  'p2f_gantt',
                  'width=1100,height=700'
                )
              }
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                background: '#fff',
                fontWeight: 600,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              간트차트
            </button>

            <button
              type="button"
              onClick={() => setShowTrash((v) => !v)}
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                background: showTrash ? '#fef2f2' : '#fff',
                fontWeight: 600,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              휴지통 ({trashedCards.length})
            </button>
          </div>
        </div>

        {/* 8열 파이프(|) 일괄등록 영역 */}
        {showBulkBox && (
          <div
            style={{
              background: '#fff',
              border: '1px solid #cbd5e1',
              borderRadius: 12,
              padding: 14,
              marginBottom: 14,
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
              일괄등록 (형식: 카드번호 | 구분(SM/CDF/R) | 상위카드번호 | Zone | STA | BL | Opr | 작업명)
            </div>
            <textarea
              rows={4}
              value={bulkInput}
              onChange={(e) => setBulkInput(e.target.value)}
              placeholder="예: 777-53-40-FB609-002-SM | SM | | SEC 44 | STA 530 | LBL 96 | 010-990 | INSTL - BEAM"
              style={{
                width: '100%',
                padding: 8,
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                fontSize: 12,
              }}
            />
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button
                type="button"
                onClick={handlePreviewBulk}
                style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid #cbd5e1', background: '#f8fafc', cursor: 'pointer', fontSize: 12 }}
              >
                미리보기
              </button>
              <button
                type="button"
                onClick={handleConfirmBulk}
                style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid #2563eb', background: '#2563eb', color: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}
              >
                일괄 등록 실행
              </button>
            </div>
            {bulkPreview.length > 0 && (
              <div style={{ marginTop: 10, fontSize: 12, color: '#334155' }}>
                미리보기 {bulkPreview.length}건:{" "}
                {bulkPreview.map((p) => `${p.card_no}(${p.kind})`).join(', ')}
              </div>
            )}
          </div>
        )}

        {/* 검색 및 필터 바 */}
        <div
          style={{
            background: '#fff',
            border: '1px solid #e2e8f0',
            borderRadius: 12,
            padding: 12,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
            marginBottom: 14,
          }}
        >
          <input
            type="text"
            placeholder="카드번호, CDF 번호, 작업명, 담당자 검색..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            style={{
              flex: '1 1 240px',
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid #cbd5e1',
              fontSize: 13,
            }}
          />

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
          >
            <option value="ALL">전체 상태</option>
            {STATUS_LIST.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 13, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={onlyOpenCdf}
              onChange={(e) => setOnlyOpenCdf(e.target.checked)}
            />
            미결 CDF 보유 건만 보기
          </label>
        </div>

        {/* 휴지통 목록 */}
        {showTrash && (
          <div
            style={{
              background: '#fff5f5',
              border: '1px solid #fecaca',
              borderRadius: 12,
              padding: 14,
              marginBottom: 14,
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8 }}>
              삭제된 카드(휴지통)
            </div>
            {trashedCards.length === 0 ? (
              <div style={{ fontSize: 12, color: '#64748b' }}>휴지통이 비어 있습니다.</div>
            ) : (
              trashedCards.map((t) => (
                <div
                  key={t.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '6px 0',
                    borderBottom: '1px solid #fee2e2',
                    fontSize: 12,
                  }}
                >
                  <span>
                    <b>{t.card_no}</b> — {t.title}
                  </span>
                  <button
                    type="button"
                    onClick={() => restoreCard(t.id)}
                    style={{
                      padding: '4px 9px',
                      borderRadius: 6,
                      border: '1px solid #cbd5e1',
                      background: '#fff',
                      cursor: 'pointer',
                    }}
                  >
                    복구
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {/* 메인 카드 리스트 */}
        {loading ? (
          <div style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>
            불러오는 중...
          </div>
        ) : filteredRootCards.length === 0 ? (
          <div
            style={{
              background: '#fff',
              border: '1px solid #e2e8f0',
              borderRadius: 12,
              padding: 24,
              textAlign: 'center',
              color: '#64748b',
              fontSize: 13,
            }}
          >
            조건에 맞는 작업카드가 없습니다.
          </div>
        ) : (
          filteredRootCards.map((root) => renderCardTree(root, 0))
        )}

        {/* 담당자 관리 & 최근 활동 로그 */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: 14,
            marginTop: 18,
          }}
        >
          <div
            style={{
              background: '#fff',
              border: '1px solid #e2e8f0',
              borderRadius: 12,
              padding: 14,
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8 }}>
              담당자 목록 관리
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {assignees.map((person) => (
                <span
                  key={person}
                  style={{
                    fontSize: 12,
                    background: '#f1f5f9',
                    padding: '3px 8px',
                    borderRadius: 999,
                  }}
                >
                  {person}
                </span>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                placeholder="담당자 이름 추가"
                value={newAssignee}
                onChange={(e) => setNewAssignee(e.target.value)}
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  borderRadius: 7,
                  border: '1px solid #cbd5e1',
                  fontSize: 12,
                }}
              />
              <button
                type="button"
                onClick={() => {
                  const name = newAssignee.trim();
                  if (!name || assignees.includes(name)) return;
                  setAssignees((prev) => [...prev, name]);
                  setNewAssignee('');
                }}
                style={{
                  padding: '5px 10px',
                  borderRadius: 7,
                  border: '1px solid #cbd5e1',
                  background: '#f8fafc',
                  cursor: 'pointer',
                  fontSize: 12,
                }}
              >
                등록
              </button>
            </div>
          </div>

          <div
            style={{
              background: '#fff',
              border: '1px solid #e2e8f0',
              borderRadius: 12,
              padding: 14,
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8 }}>
              최근 작업 / CDF 로그 ({aircraft})
            </div>
            <div style={{ maxHeight: 180, overflowY: 'auto', fontSize: 12 }}>
              {logs.length === 0 ? (
                <div style={{ color: '#64748b' }}>아직 기록된 로그가 없습니다.</div>
              ) : (
                logs.slice(0, 20).map((lg) => (
                  <div
                    key={lg.id}
                    style={{
                      padding: '5px 0',
                      borderBottom: '1px solid #f1f5f9',
                    }}
                  >
                    <span style={{ color: '#64748b', fontSize: 11 }}>
                      {lg.created_at.slice(11, 19)}
                    </span>{' '}
                    <b>{lg.card_no}</b> — {lg.detail}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* CDF 생성 모달 */}
      {cdfModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15,23,42,0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            zIndex: 60,
          }}
        >
          <form
            onSubmit={handleCreateCdf}
            style={{
              background: '#fff',
              borderRadius: 12,
              padding: 20,
              width: '100%',
              maxWidth: 440,
            }}
          >
            <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>+ CDF 생성</h3>

            <div style={{ marginBottom: 10 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                연계 원본 카드
              </label>
              <select
                value={cdfTargetParentId}
                onChange={(e) => setCdfTargetParentId(e.target.value)}
                style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
              >
                {rootCards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.card_no} — {c.title}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ marginBottom: 10 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                CDF 번호
              </label>
              <input
                type="text"
                value={cdfNoInput}
                onChange={(e) => setCdfNoInput(e.target.value)}
                placeholder="예: CDF-26043"
                style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
              />
            </div>

            <div style={{ marginBottom: 10 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                CDF 내용 / 이슈 요약
              </label>
              <textarea
                rows={2}
                value={cdfTitleInput}
                onChange={(e) => setCdfTitleInput(e.target.value)}
                placeholder="예: 브라켓 홀 얼라인 불일치로 CDF 발행"
                style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
              />
            </div>

            <div style={{ marginBottom: 14 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                담당자
              </label>
              <select
                value={cdfAssigneeInput}
                onChange={(e) => setCdfAssigneeInput(e.target.value)}
                style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
              >
                {assignees.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                onClick={() => setCdfModalOpen(false)}
                style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}
              >
                취소
              </button>
              <button
                type="submit"
                style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid #dc2626', background: '#dc2626', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
              >
                CDF 하위 카드 생성
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 하위 카드(R01/R02 또는 일반 하위카드) 등록 모달 */}
      {subModalOpen && subParentCard && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15,23,42,0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            zIndex: 60,
          }}
        >
          <form
            onSubmit={handleCreateSubCard}
            style={{
              background: '#fff',
              borderRadius: 12,
              padding: 20,
              width: '100%',
              maxWidth: 440,
            }}
          >
            <h3 style={{ margin: '0 0 10px', fontSize: 16 }}>
              + 하위 카드 등록 ({subParentCard.card_no})
            </h3>

            <div style={{ marginBottom: 10 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                카드 구분
              </label>
              <select
                value={subTypeInput}
                onChange={(e) => setSubTypeInput(e.target.value)}
                style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
              >
                <option value="R">R카드 (R01 / R02 등)</option>
                <option value="SM">일반 하위 작업카드 (SM1 / SM2 등)</option>
              </select>
            </div>

            <div style={{ marginBottom: 10 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                카드 번호
              </label>
              <input
                type="text"
                value={subCardNoInput}
                onChange={(e) => setSubCardNoInput(e.target.value)}
                style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
              />
            </div>

            <div style={{ marginBottom: 10 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                작업 내용
              </label>
              <textarea
                rows={2}
                value={subTitleInput}
                onChange={(e) => setSubTitleInput(e.target.value)}
                placeholder="예: R01 보강 플레이트 제작 및 설치"
                style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
              />
            </div>

            <div style={{ marginBottom: 14 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                담당자
              </label>
              <select
                value={subAssigneeInput}
                onChange={(e) => setSubAssigneeInput(e.target.value)}
                style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
              >
                {assignees.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                onClick={() => setSubModalOpen(false)}
                style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}
              >
                취소
              </button>
              <button
                type="submit"
                style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid #2563eb', background: '#2563eb', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
              >
                하위 카드 추가
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Hold 사유 선택 모달 */}
      {holdModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15,23,42,0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            zIndex: 60,
          }}
        >
          <div
            style={{
              background: '#fff',
              borderRadius: 12,
              padding: 20,
              width: '100%',
              maxWidth: 400,
            }}
          >
            <h3 style={{ margin: '0 0 10px', fontSize: 16 }}>Hold 사유 선택</h3>
            <select
              value={holdModal.reason}
              onChange={(e) =>
                setHoldModal((prev) => ({ ...prev, reason: e.target.value }))
              }
              style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1', marginBottom: 14 }}
            >
              {HOLD_REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                onClick={() => setHoldModal(null)}
                style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}
              >
                취소
              </button>
              <button
                type="button"
                onClick={async () => {
                  const { cardId, reason } = holdModal;
                  setHoldModal(null);
                  await applyStatusChange(cardId, 'Hold', reason);
                }}
                style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid #d97706', background: '#d97706', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
              >
                Hold 확정
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Op. 970 / Closed 종결 확인 모달 */}
      {closeGuardModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15,23,42,0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            zIndex: 60,
          }}
        >
          <div
            style={{
              background: '#fff',
              borderRadius: 12,
              padding: 20,
              width: '100%',
              maxWidth: 460,
            }}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: 16 }}>
              ⚠️ Op. 970 / Closed 종결 확인 ({closeGuardModal.cardNo})
            </h3>

            {closeGuardModal.unclosedItems.length > 0 ? (
              <div
                style={{
                  background: '#fffbeb',
                  border: '1px solid #fcd34d',
                  borderRadius: 8,
                  padding: 10,
                  marginBottom: 10,
                  fontSize: 12,
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: 4 }}>
                  아직 Closed 되지 않은 하위 CDF / R카드:
                </div>
                {closeGuardModal.unclosedItems.map((item, idx) => (
                  <div key={idx}>• {item}</div>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: '#15803d', marginBottom: 10 }}>
                하위 CDF / R카드는 모두 Closed 상태입니다.
              </div>
            )}

            {closeGuardModal.cdfNumbers.length > 0 && (
              <div
                style={{
                  background: '#f1f5f9',
                  borderRadius: 8,
                  padding: 10,
                  marginBottom: 14,
                  fontSize: 12,
                }}
              >
                <b>Op. 970 종이카드 기입용 CDF 번호:</b>{' '}
                {closeGuardModal.cdfNumbers.join(' ; ')}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                onClick={() => setCloseGuardModal(null)}
                style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}
              >
                취소
              </button>
              <button
                type="button"
                onClick={async () => {
                  const { cardId, nextStatus } = closeGuardModal;
                  setCloseGuardModal(null);
                  await applyStatusChange(cardId, nextStatus);
                }}
                style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid #16a34a', background: '#16a34a', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
              >
                확인 후 Closed 변경
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}