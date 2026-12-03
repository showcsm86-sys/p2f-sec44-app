const handleBulkSeedMasterCards = async () => {
    if (seeding) return;

    const existingCardNos = new Set(
      cards.map((c) => String(c.card_no || '').trim()).filter(Boolean)
    );

    const missingMasterCards = MASTER_S4_SM_CARDS.filter(
      (item) => !existingCardNos.has(String(item.card_no || '').trim())
    );

    if (missingMasterCards.length === 0) {
      setNoticeMsg(
        `${activeAircraft} 창에는 이미 S4 마스터 카드가 모두 등록되어 있습니다. (기존 데이터 보호됨)`
      );
      return;
    }

    const confirmed = window.confirm(
      `${activeAircraft} 창에 아직 없는 S4 마스터 카드 ${missingMasterCards.length}건만 추가 등록하시겠습니까?\n(기존에 등록된 카드의 상태·메모·작업일은 그대로 유지됩니다.)`
    );
    if (!confirmed) return;

    setSeeding(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const baseIndex = cards.length;
      const payload = missingMasterCards.map((item, idx) => ({
        aircraft_no: activeAircraft,
        parent_id: null,
        wbs: String(baseIndex + idx + 1),
        zone: 'Pressure Deck',
        sta: '',
        bl: '',
        assignee: '',
        delay_tag: '없음',
        delay_sub: '해당없음',
        next_ac_improve: false,
        actual_start: null,
        hold_start: null,
        close_date: null,
        card_no: item.card_no,
        description: item.description,
        status: '대기',
        note: item.area ? `Area: ${item.area}` : '',
        sort_order: item.sort_order ?? baseIndex + idx + 1,
      }));

      const { data: insertedRows, error } = await supabase
        .from('job_cards')
        .upsert(payload, {
          onConflict: 'aircraft_no,card_no',
          ignoreDuplicates: true,
        })
        .select();

      if (error) throw error;

      const addedCards = insertedRows && insertedRows.length > 0 ? insertedRows : payload;
      setCards((prev) => [...prev, ...addedCards]);

      await writeLog({
        cardNo: 'MASTER-S4-SM',
        actionType: 'STATUS',
        detail: `${activeAircraft} 전용 창에 누락된 S4 마스터 카드 ${addedCards.length}건 추가 등록 (기존 데이터 유지)`,
      });

      setNoticeMsg(
        `${activeAircraft} 창에 신규 S4 마스터 카드 ${addedCards.length}건이 추가되었습니다. (기존 카드 데이터 유지됨)`
      );
    } catch (err) {
      setErrorMsg(err.message || '마스터 카드 일괄 등록 중 오류가 발생했습니다.');
    } finally {
      setSeeding(false);
    }
  };