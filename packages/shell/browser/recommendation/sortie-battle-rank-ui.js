// Reuse KC3's recorded result images; never infer ranks from battle damage or node colors.
const RANK_VALUES = new Set(['SS', 'S', 'A', 'B', 'C', 'D', 'E'])
const KC3_DATABASE_NAME = 'KC3'
const RANK_LOOKUP_STORES = ['sortie', 'battle']

let databasePromise = null
let lookupFailureReported = false
const rowRankRecords = new WeakMap()

export const recordedBattleRank = (src) => {
  const match = /\/ratings\/(SS|S|A|B|C|D|E)\.png(?:[?#].*)?$/.exec(src || '')
  return match?.[1] ?? null
}

const normalizeBattleRank = (value) => {
  const rank = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return RANK_VALUES.has(rank) ? rank : null
}

const requestValue = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'))
  })

const openKc3Database = () =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(KC3_DATABASE_NAME)
    request.onerror = () => reject(request.error || new Error('IndexedDB open failed'))
    request.onblocked = () => reject(new Error('IndexedDB open blocked'))
    request.onsuccess = () => {
      const database = request.result
      database.onversionchange = () => {
        database.close()
        databasePromise = null
      }
      database.onclose = () => {
        databasePromise = null
      }
      resolve(database)
    }
  })

const getKc3Database = () => {
  if (!databasePromise) {
    databasePromise = openKc3Database().catch((error) => {
      databasePromise = null
      throw error
    })
  }
  return databasePromise
}

const loadSortieBattleRecords = async (sortieIds) => {
  if (typeof indexedDB === 'undefined') return null
  const database = await getKc3Database()
  const transaction = database.transaction(RANK_LOOKUP_STORES, 'readonly')
  const sortieStore = transaction.objectStore('sortie')
  const battleIndex = transaction.objectStore('battle').index('sortie_id')
  const entries = await Promise.all(
    sortieIds.map(async (sortieId) => {
      const [sortie, battles] = await Promise.all([
        requestValue(sortieStore.get(sortieId)),
        requestValue(battleIndex.getAll(sortieId)),
      ])
      return [
        sortieId,
        {
          nodes: Array.isArray(sortie?.nodes) ? sortie.nodes : [],
          battles: Array.isArray(battles) ? battles : [],
        },
      ]
    }),
  )
  return new Map(entries)
}

const hasBattleData = (battle) =>
  Boolean(battle) &&
  (battle.data?.api_dock_id !== undefined ||
    battle.data?.api_deck_id !== undefined ||
    battle.yasen?.api_deck_id !== undefined)

const edgeRanksFromBattleRecords = (record, onlyBattle) => {
  const edgeNodes = onlyBattle ? [] : (record?.nodes || []).map((node) => node?.id)
  const ranks = new Map()
  let missing = 0
  for (const battle of record?.battles || []) {
    if (!hasBattleData(battle)) continue
    let edgeIndex = edgeNodes.indexOf(battle.node)
    if (edgeIndex < 0) {
      edgeIndex = edgeNodes.length
      edgeNodes.push(battle.node)
    }
    const rank = normalizeBattleRank(battle.rating)
    if (!rank) {
      missing += 1
      continue
    }
    ranks.set(edgeIndex, rank)
  }
  return { ranks, missing }
}

const applyEdgeRank = (document, edge, rank) => {
  if (!edge || edge.dataset.kcaBattleRank === rank) return false
  if (!edge.dataset.kcaNodeLabel) {
    const label = edge.textContent?.trim()
    if (label) edge.dataset.kcaNodeLabel = label
  }
  edge.dataset.kcaBattleRank = rank
  edge.querySelector('.kca-battle-rank')?.remove()
  const badge = document.createElement('span')
  badge.className = 'kca-battle-rank'
  badge.textContent = rank
  edge.append(badge)
  return true
}

const applyRecordRanks = (document, row, record, onlyBattle) => {
  const { ranks, missing } = edgeRanksFromBattleRecords(record, onlyBattle)
  let added = 0
  if (ranks.size) {
    const edges = Array.from(row.querySelectorAll('.sortie_edges .sortie_edge'))
    for (const [edgeIndex, rank] of ranks) {
      if (applyEdgeRank(document, edges[edgeIndex], rank)) added += 1
    }
  }
  return { added, missing }
}

const applyExpandedRanks = (document, row) => {
  let added = 0
  let missing = 0
  const edges = Array.from(row.querySelectorAll('.sortie_edge'))
  for (const node of row.querySelectorAll('.sortie_nodes .sortie_nodeinfo')) {
    const label = node.querySelector('.node_id')?.textContent?.trim()
    const rank = recordedBattleRank(node.querySelector('.node_rating img')?.getAttribute('src'))
    if (!rank) {
      missing += 1
      continue
    }
    const edge = edges.find(
      (element) => (element.dataset.kcaNodeLabel ?? element.textContent.trim()) === label,
    )
    if (!edge) continue
    if (applyEdgeRank(document, edge, rank)) added += 1
  }
  return { added, missing }
}

const sortieIdOf = (row) => {
  const sortieId = Number(row.querySelector('.sortie_id')?.textContent?.trim())
  return Number.isInteger(sortieId) && sortieId > 0 ? sortieId : null
}

const readOnlyBattleSetting = () => {
  try {
    if (typeof localStorage === 'undefined') return false
    const raw = localStorage.getItem('srMaps')
    return raw ? Boolean(JSON.parse(raw)?.onlyBattle) : false
  } catch {
    return false
  }
}

const sanitizedErrorMessage = (error) =>
  (error?.message || String(error)).replace(/\s+/g, ' ').slice(0, 240)

export const refreshSortieBattleRanks = async (
  root,
  report = console.info,
  loadRecords = loadSortieBattleRecords,
) => {
  const rows = Array.from(root.querySelectorAll('.tab_maps .sortie_list .sortie_box'))
  const document = root.ownerDocument
  const onlyBattle = readOnlyBattleSetting()
  let added = 0
  let missing = 0
  const idsToLoad = []
  const requested = new Set()
  for (const row of rows) {
    if (rowRankRecords.has(row)) continue
    const sortieId = sortieIdOf(row)
    if (!sortieId || requested.has(sortieId)) continue
    requested.add(sortieId)
    idsToLoad.push(sortieId)
  }
  let records = null
  if (idsToLoad.length) {
    try {
      records = await loadRecords(idsToLoad)
      lookupFailureReported = false
    } catch (error) {
      if (!lookupFailureReported) {
        report('[sortie-battle-ranks] rank lookup failed', {
          outcome: 'fallback-to-expanded-details',
          reasonCode: 'RANK_LOOKUP_FAILED',
          rowCount: rows.length,
          requestedCount: idsToLoad.length,
          error: sanitizedErrorMessage(error),
        })
        lookupFailureReported = true
      }
    }
    if (records) {
      for (const row of rows) {
        if (rowRankRecords.has(row)) continue
        const sortieId = sortieIdOf(row)
        const record = sortieId ? (records.get?.(sortieId) ?? records[sortieId]) : null
        if (record) rowRankRecords.set(row, record)
      }
    }
  }
  for (const row of rows) {
    const record = rowRankRecords.get(row)
    const result = record
      ? applyRecordRanks(document, row, record, onlyBattle)
      : applyExpandedRanks(document, row)
    added += result.added
    missing += result.missing
  }
  if (added || missing) {
    report('[sortie-battle-ranks] refreshed', {
      outcome: added ? 'recorded-results-displayed' : 'result-unavailable',
      reasonCode: missing ? 'MISSING_RECORDED_RANK' : 'RECORDED_RANK',
      rowCount: rows.length,
      addedCount: added,
      missingResultCount: missing,
    })
  }
  return { added, missing }
}

export const injectSortieBattleRanks = () => {
  if (document.getElementById('kca-sortie-battle-ranks')) return
  const style = document.createElement('style')
  style.id = 'kca-sortie-battle-ranks'
  style.textContent = `
    .tab_maps .sortie_edge[data-kca-battle-rank] { position: relative; overflow: visible; }
    .tab_maps .kca-battle-rank {
      position: absolute; right: -3px; bottom: -3px; z-index: 1;
      min-width: 14px; padding: 0 2px; border: 1px solid #fff; border-radius: 4px;
      background: #172b42; color: #fff; font: bold 10px/13px sans-serif;
      text-align: center; pointer-events: none;
    }
  `
  document.head.append(style)
  let scheduled = false
  let running = false
  let rerun = false
  const run = async () => {
    if (running) {
      rerun = true
      return
    }
    running = true
    try {
      do {
        rerun = false
        await refreshSortieBattleRanks(document.documentElement)
      } while (rerun)
    } catch (error) {
      console.error('[sortie-battle-ranks] refresh failed', {
        error: sanitizedErrorMessage(error),
      })
    } finally {
      running = false
    }
  }
  const schedule = () => {
    if (scheduled) return
    scheduled = true
    window.setTimeout(() => {
      scheduled = false
      void run()
    }, 0)
  }
  const observer = new MutationObserver(schedule)
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src'],
  })
  void run()
  window.addEventListener('pagehide', () => observer.disconnect(), { once: true })
}
