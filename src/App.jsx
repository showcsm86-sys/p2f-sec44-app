{pendingSeedCards.length > 0 && (
  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
    <div>
      <strong>{activeAircraft}</strong>에 누락된 S4 마스터 카드{' '}
      <strong>{pendingSeedCards.length}건</strong>을 추가 등록하시겠습니까? (기존 카드 데이터는 유지됩니다.)
    </div>
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={() => setPendingSeedCards([])}
        className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-100"
      >
        취소
      </button>
      <button
        type="button"
        onClick={handleConfirmBulkSeed}
        disabled={seeding}
        className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
      >
        {seeding ? '등록 중...' : '확인 후 등록'}
      </button>
    </div>
  </div>
)}