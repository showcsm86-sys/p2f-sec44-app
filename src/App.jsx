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

      const parsedRows = rows.map((line) => {
        const cols = splitBulkLine(line);
        const card_no = (cols[0] || '').trim();
        const card_type = (cols[1] || '마스터').trim();
        const parent_card_no = (cols[2] || '').trim();

        // 9열(작업내용 포함) vs 8열(기존 포맷) 자동 판별
        const hasDescCol = cols.length >= 9 && CARD_ZONE_OPTIONS.includes((cols[4] || '').trim());
        const custom_desc = hasDescCol ? (cols[3] || '').trim() : '';
        const offset = hasDescCol ? 1 : 0;

        const zoneRaw = (cols[3 + offset] || 'Center Tank').trim();
        const zone = CARD_ZONE_OPTIONS.includes(zoneRaw) ? zoneRaw : 'Center Tank';
        const sta = (cols[4 + offset] || '').trim();
        const bl = (cols[5 + offset] || '').trim();
        const opr = (cols[6 + offset] || '').trim();
        const step_text = cols.slice(7 + offset).join(' | ').trim();

        return { card_no, card_type, parent_card_no, custom_desc, zone, sta, bl, opr, step_text };
      });

      let orderSeq = cards.length;
      let createdCardsCount = 0;
      let updatedCardsCount = 0;

      for (const r of parsedRows) {
        if (!r.card_no || r.card_type === '하위') continue;
        const key = r.card_no.toUpperCase();
        const existing = cardMap.get(key);

        if (!existing) {
          orderSeq += 1;
          const { data: created, error } = await supabase
            .from('job_cards')
            .insert([
              {
                aircraft_no: activeAircraft,
                parent_id: null,
                wbs: String(orderSeq),
                zone: r.zone,
                sta: r.sta,
                bl: r.bl,
                assignee: '',
                card_no: r.card_no,
                description:
                  r.custom_desc ||
                  (r.card_type === '별도'
                    ? `${r.card_no} (별도 작업카드)`
                    : `${r.card_no} 작업카드`),
                status: '대기',
                delay_tag: '없음',
                delay_sub: '해당없음',
                next_ac_improve: false,
                status_history: [],
                sort_order: orderSeq,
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
          if (r.custom_desc && existing.description !== r.custom_desc) {
            patch.description = r.custom_desc;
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

        if (!existingChild) {
          const siblingCount = Array.from(cardMap.values()).filter(
            (c) => c.parent_id === parentCard?.id
          ).length;

          const { data: createdChild, error } = await supabase
            .from('job_cards')
            .insert([
              {
                aircraft_no: activeAircraft,
                parent_id: parentCard ? parentCard.id : null,
                wbs: parentCard?.wbs ? `${parentCard.wbs}.${siblingCount + 1}` : null,
                zone: r.zone || parentCard?.zone || 'Center Tank',
                sta: r.sta || parentCard?.sta || '',
                bl: r.bl || parentCard?.bl || '',
                assignee: '',
                card_no: r.card_no,
                description: r.custom_desc || `${r.card_no} 하위 작업카드`,
                status: '대기',
                sort_order: siblingCount + 1,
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
          if (r.custom_desc && existingChild.description !== r.custom_desc) {
            patch.description = r.custom_desc;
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
            .filter((r) => r.card_no && r.step_text)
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
        if (!r.card_no || !r.step_text) continue;
        const targetCard = cardMap.get(r.card_no.toUpperCase());
        if (!targetCard) continue;

        const formattedTitle = r.opr ? `[Opr. ${r.opr}] ${r.step_text}` : r.step_text;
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