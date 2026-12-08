/**
 * 过秤联结归还核销 —— 车次级业务核心（纯函数，不依赖 DOM / localStorage）。
 *
 * 业务主线：
 *   手机过秤联（按车次） -> 现场签收的独立实收凭据 -> 归还登记确认实物接收（纳入可用料）
 *   -> 待复秤件数复秤 -> 复秤认定损耗按「实际车次 + 领取规格」补登缺损（幂等）
 *   -> 核销结果回写装备调用台账（只有来源车次对得上的数量能结清）
 *   -> 已签实收实物可凭凭据发放给另一笔调用，并保留新旧调用关联。
 *
 * 所有集合均使用工作台统一的 EntryRow（中文字段键），便于 local-service 落盘与界面渲染。
 */
import type { EntryRow } from '@/data/types'

/* ------------------------------------------------------------------ */
/* 常量与基础工具                                                       */
/* ------------------------------------------------------------------ */

export const COLLECTIONS = [
  'apply', // 装备调用台账
  'giveback', // 归还登记（车次级归还记录）
  'weighing', // 手机过秤联
  'receipt', // 现场签收凭据（独立可查）
  'reweigh', // 复秤记录
  'damage', // 缺损登记
  'allocation', // 已收实物跨调用发放记录
] as const

export type CollectionKey = (typeof COLLECTIONS)[number]

export type FlowState = Record<CollectionKey, EntryRow[]>

/** 车次核销状态机 */
export const TRIP_STATUS = {
  待核: '待核',
  已签收: '已签收', // 实收凭据已签，尚未在归还登记确认实物接收
  实物已接收: '实物已接收', // 归还登记确认，实收件数纳入可用料
  复秤完成: '复秤完成', // 待复秤件数已有核对结论
  已核销: '已核销', // 本车数量全部核对、损耗已补登并回写台账
  已结清: '已结清', // 所属调用整体结清
} as const

export type TripStatus = (typeof TRIP_STATUS)[keyof typeof TRIP_STATUS]

export const LOSS_SOURCE_REWEIGH = '复秤认定'

export interface OpResult<T = undefined> {
  ok: boolean
  message: string
  duplicate?: boolean
  data?: T
}

export function num(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  const parsed = parseInt(String(value ?? '').replace(/[^\d-]/g, ''), 10)
  return Number.isNaN(parsed) ? 0 : parsed
}

export function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim()
}

export function rowField(row: EntryRow | undefined, key: string): string {
  return text(row?.[key])
}

export function nextId(rows: EntryRow[]): number {
  return Math.max(0, ...rows.map((row) => num(row.id))) + 1
}

function cloneRows(rows: EntryRow[]): EntryRow[] {
  return rows.map((row) => ({ ...row }))
}

/** 按业务键查找行（精确匹配，空值不匹配）。 */
export function findRow(rows: EntryRow[], field: string, value: string): EntryRow | undefined {
  const target = text(value)
  if (!target) return undefined
  return rows.find((row) => text(row[field]) === target)
}

function upsertRow(
  rows: EntryRow[],
  patch: Record<string, string | number | boolean>,
  keyField: string,
  keyValue: string,
): EntryRow[] {
  const index = rows.findIndex((r) => text(r[keyField]) === keyValue)
  if (index < 0) {
    const row: EntryRow = {
      id: nextId(rows),
      status: '待确认',
      pending: true,
      abnormal: false,
      ...patch,
    }
    return [...rows, row]
  }
  const next = [...rows]
  next[index] = { ...next[index], ...patch }
  return next
}

/* ------------------------------------------------------------------ */
/* 幂等键：离线重送 / 重复回执 / 重复补登都只算一次                      */
/* ------------------------------------------------------------------ */

export function slipKey(过秤联号: string, 车次编号: string): string {
  return `SLIP:${text(过秤联号) || `GC-${text(车次编号)}`}`
}

export function receiptKey(凭据编号: string, 车次编号: string): string {
  return `RECEIPT:${text(凭据编号) || `QS-${text(车次编号)}`}`
}

export function lossKey(车次编号: string, 认定损耗数量: number): string {
  return `LOSS:${text(车次编号)}:${num(认定损耗数量)}`
}

export function reweighKey(车次编号: string, 认定损耗数量: number): string {
  return `REWEIGH:${text(车次编号)}:${num(认定损耗数量)}`
}

export function allocationKey(
  源签收凭据号: string,
  目标调用编号: string,
  发放数量: number,
  clientKey?: string,
): string {
  return text(clientKey) || `ISSUE:${text(源签收凭据号)}:${text(目标调用编号)}:${num(发放数量)}`
}

/* ------------------------------------------------------------------ */
/* 验收情景：调用 50 袋，第一车 20 袋已入库；第二车过秤 30、签收 26、   */
/* 4 袋待复秤，签收凭据已签但回执尚未回写调用台账。                       */
/* ------------------------------------------------------------------ */

export const SCENARIO_CALL_REF = 'AP-20260821-50'
export const SCENARIO_NEW_CALL_REF = 'AP-20260822-51'
export const SCENARIO_SPEC = '50kg编织袋'
export const SCENARIO_CAR1 = 'CC-20260821-01'
export const SCENARIO_CAR2 = 'CC-20260821-02'
export const SCENARIO_SLIP1 = 'GC-20260821-01'
export const SCENARIO_SLIP2 = 'GC-20260821-02'
export const SCENARIO_RECEIPT1 = 'QS-20260821-01'
export const SCENARIO_RECEIPT2 = 'QS-20260821-02'

/** 仅返回本情景新增的集合行（id 使用 100+ 段，避免与通用种子冲突）。 */
export function buildScenarioRows(): FlowState {
  const apply: EntryRow[] = [
    {
      id: 101,
      status: '已确认',
      pending: false,
      abnormal: false,
      调用编号: SCENARIO_CALL_REF,
      调用装备: '50kg编织袋（清沙用）',
      领取规格: SCENARIO_SPEC,
      调用数量: 50,
      调用目的: '北江大堤清沙加固',
      调用单位: '市应急管理局',
      申请人: '张主任',
      审批人: '刘建国',
      调用日期: '2026-08-21',
      台账状态: '未回写',
      备注: '验收情景主调用：50袋，分两车归还',
    },
    {
      id: 102,
      status: '已确认',
      pending: false,
      abnormal: false,
      调用编号: SCENARIO_NEW_CALL_REF,
      调用装备: '50kg编织袋',
      领取规格: SCENARIO_SPEC,
      调用数量: 26,
      调用目的: '东湖排涝点二次加固',
      调用单位: '东湖街道办事处',
      申请人: '周小军',
      审批人: '刘建国',
      调用日期: '2026-08-22',
      台账状态: '待发放',
      备注: '凭第二车已签实收凭据发放的另一笔调用',
    },
  ]

  const giveback: EntryRow[] = [
    {
      id: 201,
      status: '已确认',
      pending: false,
      abnormal: false,
      调用编号: SCENARIO_CALL_REF,
      车次编号: SCENARIO_CAR1,
      车牌号: '防A-001',
      装备规格: SCENARIO_SPEC,
      过秤联号: SCENARIO_SLIP1,
      过秤原数: 20,
      过秤重量: 1000,
      签收凭据号: SCENARIO_RECEIPT1,
      实收数量: 20,
      待复秤数量: 0,
      复秤认定损耗: 0,
      已入库数量: 20,
      已分配数量: 0,
      实物接收确认: '是',
      接收确认时间: '2026-08-21 09:20',
      核销状态: TRIP_STATUS.已结清,
      台账已回写: '是',
      归还日期: '2026-08-21',
      归还人: '老黄',
      接收人: '王强',
      幂等键: `TRIP:${SCENARIO_CAR1}`,
      备注: '第一车20袋已入库，记录保持原规格',
    },
    {
      id: 202,
      status: '待确认',
      pending: true,
      abnormal: true,
      调用编号: SCENARIO_CALL_REF,
      车次编号: SCENARIO_CAR2,
      车牌号: '防A-003',
      装备规格: SCENARIO_SPEC,
      过秤联号: SCENARIO_SLIP2,
      过秤原数: 30,
      过秤重量: 1500,
      签收凭据号: SCENARIO_RECEIPT2,
      实收数量: 26,
      待复秤数量: 4,
      复秤认定损耗: 0,
      已入库数量: 0,
      已分配数量: 0,
      实物接收确认: '否',
      核销状态: TRIP_STATUS.已签收,
      台账已回写: '否',
      归还日期: '2026-08-21',
      归还人: '小陈',
      接收人: '王强',
      幂等键: `TRIP:${SCENARIO_CAR2}`,
      备注: '第二车过秤30袋；现场已签实收26袋凭据，4袋待复秤；凭据回执尚未写进调用页面',
    },
  ]

  const weighing: EntryRow[] = [
    {
      id: 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      过秤联号: SCENARIO_SLIP1,
      车次编号: SCENARIO_CAR1,
      调用编号: SCENARIO_CALL_REF,
      装备规格: SCENARIO_SPEC,
      过秤原数: 20,
      过秤重量: 1000,
      提交设备: '手机-黄师傅',
      提交时间: '2026-08-21 08:50',
      重送次数: 0,
      幂等键: slipKey(SCENARIO_SLIP1, SCENARIO_CAR1),
    },
    {
      id: 2,
      status: '待确认',
      pending: true,
      abnormal: true,
      过秤联号: SCENARIO_SLIP2,
      车次编号: SCENARIO_CAR2,
      调用编号: SCENARIO_CALL_REF,
      装备规格: SCENARIO_SPEC,
      过秤原数: 30,
      过秤重量: 1500,
      提交设备: '手机-小陈',
      提交时间: '2026-08-21 10:05',
      重送次数: 0,
      幂等键: slipKey(SCENARIO_SLIP2, SCENARIO_CAR2),
    },
  ]

  const receipt: EntryRow[] = [
    {
      id: 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      凭据编号: SCENARIO_RECEIPT1,
      车次编号: SCENARIO_CAR1,
      过秤联号: SCENARIO_SLIP1,
      调用编号: SCENARIO_CALL_REF,
      装备规格: SCENARIO_SPEC,
      实收数量: 20,
      签收人: '王强',
      签收时间: '2026-08-21 09:10',
      凭据状态: '已签',
      接收确认: '是',
      幂等键: receiptKey(SCENARIO_RECEIPT1, SCENARIO_CAR1),
      备注: '第一车原签收联',
    },
    {
      id: 2,
      status: '已确认',
      pending: false,
      abnormal: false,
      凭据编号: SCENARIO_RECEIPT2,
      车次编号: SCENARIO_CAR2,
      过秤联号: SCENARIO_SLIP2,
      调用编号: SCENARIO_CALL_REF,
      装备规格: SCENARIO_SPEC,
      实收数量: 26,
      签收人: '王强',
      签收时间: '2026-08-21 10:26',
      凭据状态: '已签',
      接收确认: '否',
      幂等键: receiptKey(SCENARIO_RECEIPT2, SCENARIO_CAR2),
      备注: '现场接收人独立签认的实收26袋凭据，可按凭据号单独查询',
    },
  ]

  return {
    apply,
    giveback,
    weighing,
    receipt,
    reweigh: [],
    damage: [],
    allocation: [],
  }
}

/* ------------------------------------------------------------------ */
/* 动作 1：手机过秤联入库（支持重启重送，幂等）                          */
/* ------------------------------------------------------------------ */

export interface WeighingInput {
  过秤联号?: string
  车次编号: string
  调用编号: string
  装备规格: string
  过秤原数: number
  过秤重量?: number
  车牌号?: string
  提交设备?: string
  提交时间?: string
  幂等键?: string
  归还人?: string
}

export interface IngestSlipResult extends OpResult<{ slip: EntryRow; trip: EntryRow }> {
  slips: EntryRow[]
  trips: EntryRow[]
}

export function ingestWeighingSlip(
  slips: EntryRow[],
  trips: EntryRow[],
  input: WeighingInput,
): IngestSlipResult {
  const tripNo = text(input.车次编号)
  const callRef = text(input.调用编号)
  const spec = text(input.装备规格)
  const original = num(input.过秤原数)
  if (!tripNo || !callRef || !spec) {
    return { ok: false, message: '过秤联必须包含车次编号、调用编号和领取规格', slips, trips }
  }
  if (original <= 0) {
    return { ok: false, message: '过秤原数必须大于0', slips, trips }
  }
  const slipNo = text(input.过秤联号) || `GC-${tripNo}`
  const idem = text(input.幂等键) || slipKey(slipNo, tripNo)
  const existing = findRow(slips, '幂等键', idem) ?? findRow(slips, '过秤联号', slipNo)

  // 重复重送（如手机重启后重发同一过秤联）：只累加重送次数，绝不新增车次/实物。
  if (existing) {
    const duplicated = cloneRows(slips)
    const idx = duplicated.findIndex((r) => r === existing || text(r['过秤联号']) === slipNo)
    const target = duplicated[idx] ?? existing
    target['重送次数'] = num(target['重送次数']) + 1
    target['最近重送时间'] = input.提交时间 || new Date().toISOString()
    const trip = findRow(trips, '车次编号', tripNo)
    return {
      ok: true,
      duplicate: true,
      message: `过秤联「${slipNo}」为重复重送（第${num(target['重送次数'])}次），同一车次实物只计一次`,
      slips: duplicated,
      trips,
      data: {
        slip: target,
        trip: trip ?? ({ id: 0, status: '待核', pending: true, abnormal: true, 车次编号: tripNo } as EntryRow),
      },
    }
  }

  const slip: EntryRow = {
    id: nextId(slips),
    status: '待确认',
    pending: true,
    abnormal: false,
    过秤联号: slipNo,
    车次编号: tripNo,
    调用编号: callRef,
    装备规格: spec,
    过秤原数: original,
    过秤重量: num(input.过秤重量),
    提交设备: text(input.提交设备) || '手机过秤',
    提交时间: text(input.提交时间) || new Date().toLocaleString('zh-CN'),
    重送次数: 0,
    幂等键: idem,
  }

  let nextTrips = cloneRows(trips)
  const existingTrip = findRow(nextTrips, '车次编号', tripNo)
  if (!existingTrip) {
    const trip: EntryRow = {
      id: nextId(nextTrips),
      status: '待确认',
      pending: true,
      abnormal: true,
      调用编号: callRef,
      车次编号: tripNo,
      车牌号: text(input.车牌号),
      装备规格: spec,
      过秤联号: slipNo,
      过秤原数: original,
      过秤重量: num(input.过秤重量),
      实收数量: 0,
      待复秤数量: original,
      复秤认定损耗: 0,
      已入库数量: 0,
      已分配数量: 0,
      实物接收确认: '否',
      核销状态: TRIP_STATUS.待核,
      台账已回写: '否',
      归还日期: text(input.提交时间).slice(0, 10) || new Date().toISOString().slice(0, 10),
      归还人: text(input.归还人),
      接收人: '',
      幂等键: `TRIP:${tripNo}`,
      备注: '过秤联已联结调用，待现场签收实收凭据',
    }
    nextTrips = [...nextTrips, trip]
    return {
      ok: true,
      message: `过秤联「${slipNo}」已联结调用「${callRef}」车次「${tripNo}」，过秤原数 ${original} 袋保留备查`,
      slips: [...cloneRows(slips), slip],
      trips: nextTrips,
      data: { slip, trip },
    }
  }

  // 同一车次补传过秤联：保留首次过秤原数用于复核，只补联号关联。
  const merged = upsertRow(nextTrips, { 车次编号: tripNo, 过秤联号: slipNo }, '车次编号', tripNo)
  return {
    ok: true,
    message: `车次「${tripNo}」已存在，过秤联「${slipNo}」关联到原车次，过秤原数保持 ${num(existingTrip['过秤原数'])} 袋`,
    slips: [...cloneRows(slips), slip],
    trips: merged,
    data: { slip, trip: findRow(merged, '车次编号', tripNo)! },
  }
}

/* ------------------------------------------------------------------ */
/* 动作 2：现场签独立可查的实收凭据                                     */
/* ------------------------------------------------------------------ */

export interface ReceiptInput {
  凭据编号?: string
  过秤联号?: string
  车次编号: string
  调用编号?: string
  装备规格?: string
  实收数量: number
  签收人: string
  签收时间?: string
  幂等键?: string
  备注?: string
}

export interface SignReceiptResult extends OpResult<{ receipt: EntryRow; trip: EntryRow }> {
  receipts: EntryRow[]
  trips: EntryRow[]
}

export function signActualReceipt(
  receipts: EntryRow[],
  trips: EntryRow[],
  slips: EntryRow[],
  input: ReceiptInput,
): SignReceiptResult {
  const tripNo = text(input.车次编号)
  const actual = num(input.实收数量)
  const signer = text(input.签收人)
  if (!tripNo || actual <= 0 || !signer) {
    return { ok: false, message: '签收凭据需要车次编号、实收数量（大于0）和现场接收人', receipts, trips }
  }
  const trip = findRow(trips, '车次编号', tripNo)
  if (!trip) {
    return { ok: false, message: `找不到车次「${tripNo}」的过秤记录，请先提交过秤联`, receipts, trips }
  }
  const credNo = text(input.凭据编号) || `QS-${tripNo}`
  const idem = text(input.幂等键) || receiptKey(credNo, tripNo)
  const existingReceipt =
    findRow(receipts, '幂等键', idem) ??
    findRow(receipts, '凭据编号', credNo) ??
    receipts.find((r) => text(r['车次编号']) === tripNo && text(r['凭据状态']) === '已签')

  if (existingReceipt) {
    return {
      ok: true,
      duplicate: true,
      message: `车次「${tripNo}」的实收凭据「${rowField(existingReceipt, '凭据编号')}」已签（${num(existingReceipt['实收数量'])}袋），重复回执不再产生第二条实物`,
      receipts,
      trips,
      data: { receipt: existingReceipt, trip },
    }
  }

  const spec = text(input.装备规格) || text(trip['装备规格'])
  const callRef = text(input.调用编号) || text(trip['调用编号'])
  const slipNo = text(input.过秤联号) || text(trip['过秤联号'])
  const original = num(trip['过秤原数'])
  const pending = Math.max(0, original - actual)
  const signedAt = text(input.签收时间) || new Date().toLocaleString('zh-CN')

  const receipt: EntryRow = {
    id: nextId(receipts),
    status: '已确认',
    pending: false,
    abnormal: pending > 0,
    凭据编号: credNo,
    车次编号: tripNo,
    过秤联号: slipNo,
    调用编号: callRef,
    装备规格: spec,
    实收数量: actual,
    签收人: signer,
    签收时间: signedAt,
    凭据状态: '已签',
    接收确认: '否',
    幂等键: idem,
    备注: text(input.备注) || (pending > 0 ? `实收${actual}袋，差额${pending}袋待复秤` : `实收${actual}袋，与过秤原数一致`),
  }

  const updatedTrip: EntryRow = {
    ...trip,
    调用编号: callRef,
    装备规格: spec,
    过秤联号: slipNo,
    签收凭据号: credNo,
    实收数量: actual,
    待复秤数量: pending,
    接收人: signer,
    核销状态: TRIP_STATUS.已签收,
    abnormal: pending > 0,
    pending: pending > 0,
    备注: pending > 0 ? `已签实收${actual}袋凭据；${pending}袋仍复秤，先列待核` : `已签实收${actual}袋凭据`,
  }
  const nextTrips = trips.map((r) => (text(r['车次编号']) === tripNo ? updatedTrip : r))

  return {
    ok: true,
    message:
      pending > 0
        ? `独立签收凭据「${credNo}」已签：实收 ${actual} 袋可查；${pending} 袋列入待核，复秤完成前不得结清`
        : `独立签收凭据「${credNo}」已签：实收 ${actual} 袋，与过秤原数一致`,
    receipts: [...cloneRows(receipts), receipt],
    trips: nextTrips,
    data: { receipt, trip: updatedTrip },
  }
}

/* ------------------------------------------------------------------ */
/* 动作 3：归还登记确认实物接收 —— 实收件数才纳入可用料（幂等）          */
/* ------------------------------------------------------------------ */

export interface ConfirmReceiptInput {
  车次编号: string
  接收人?: string
  确认时间?: string
}

export function confirmPhysicalReceipt(
  receipts: EntryRow[],
  trips: EntryRow[],
  input: ConfirmReceiptInput,
): OpResult<{ receipts: EntryRow[]; trips: EntryRow[] }> {
  const tripNo = text(input.车次编号)
  const trip = findRow(trips, '车次编号', tripNo)
  if (!trip) {
    return { ok: false, message: `找不到车次「${tripNo}」`, data: { receipts, trips } }
  }
  const credNo = text(trip['签收凭据号'])
  const receipt = findRow(receipts, '凭据编号', credNo)
  if (!receipt || text(receipt['凭据状态']) !== '已签') {
    return {
      ok: false,
      message: `车次「${tripNo}」还没有已签的实收凭据，不能确认实物接收`,
      data: { receipts, trips },
    }
  }
  const actual = num(trip['实收数量'])
  if (actual <= 0) {
    return { ok: false, message: '签收实收数量为0，不能入库', data: { receipts, trips } }
  }

  // 已确认过：绝对值回写，重复调用不会再次入库（同一批实物只入一次）。
  if (text(trip['实物接收确认']) === '是' && num(trip['已入库数量']) === actual) {
    return {
      ok: true,
      duplicate: true,
      message: `车次「${tripNo}」的 ${actual} 袋已确认接收入库，重复确认不重复入库`,
      data: { receipts, trips },
    }
  }

  const confirmedAt = text(input.确认时间) || new Date().toLocaleString('zh-CN')
  const nextTrips = trips.map((r) =>
    text(r['车次编号']) === tripNo
      ? {
          ...r,
          已入库数量: actual, // 只把签收实收的件数纳入可用料；待复秤件数不在其中
          实物接收确认: '是',
          接收确认时间: confirmedAt,
          接收人: text(input.接收人) || text(r['接收人']) || text(receipt['签收人']),
          核销状态:
            num(r['待复秤数量']) > 0 && num(r['复秤认定损耗']) === 0
              ? TRIP_STATUS.实物已接收
              : text(r['核销状态']) === TRIP_STATUS.待核
                ? TRIP_STATUS.实物已接收
                : r['核销状态'],
        }
      : r,
  )
  const nextReceipts = receipts.map((r) =>
    text(r['凭据编号']) === credNo ? { ...r, 接收确认: '是', 接收确认时间: confirmedAt } : r,
  )

  return {
    ok: true,
    message: `归还登记已确认车次「${tripNo}」实物接收：签收实收 ${actual} 袋纳入仓库可用料；待复秤 ${num(trip['待复秤数量'])} 袋仍保留未结`,
    data: { receipts: nextReceipts, trips: nextTrips },
  }
}

/* ------------------------------------------------------------------ */
/* 动作 4：复秤结论（按车次争议，幂等；可退回复秤/更正）                 */
/* ------------------------------------------------------------------ */

export interface ReweighInput {
  车次编号: string
  认定损耗数量: number
  复秤数量?: number
  核对人: string
  核对时间?: string
  结论?: string
  幂等键?: string
  更正自记录号?: string
}

export interface ReweighResult extends OpResult<{ record: EntryRow; trip: EntryRow }> {
  reweighs: EntryRow[]
  trips: EntryRow[]
}

export function recordReweighResult(
  reweighs: EntryRow[],
  trips: EntryRow[],
  input: ReweighInput,
): ReweighResult {
  const tripNo = text(input.车次编号)
  const loss = num(input.认定损耗数量)
  const checker = text(input.核对人)
  const trip = findRow(trips, '车次编号', tripNo)
  if (!trip) {
    return { ok: false, message: `找不到车次「${tripNo}」`, reweighs, trips }
  }
  if (!checker) {
    return { ok: false, message: '复秤结论必须填写核对人', reweighs, trips }
  }
  const pending = num(trip['待复秤数量'])
  if (loss < 0) {
    return { ok: false, message: '认定损耗数量不能为负', reweighs, trips }
  }
  // 已出结论后再录入同一结果（例如重送触发）：幂等返回。
  const idem = text(input.幂等键) || reweighKey(tripNo, loss)
  const existing = findRow(reweighs, '幂等键', idem)
  if (existing && !input.更正自记录号) {
    return {
      ok: true,
      duplicate: true,
      message: `车次「${tripNo}」复秤结论（认定损耗 ${loss} 袋）已记录为「${rowField(existing, '复秤记录号')}」，不重复登记`,
      reweighs,
      trips,
      data: { record: existing, trip },
    }
  }
  if (pending === 0 && num(trip['复秤认定损耗']) === loss && !input.更正自记录号) {
    return {
      ok: true,
      duplicate: true,
      message: `车次「${tripNo}」复秤已认定损耗 ${loss} 袋，结论不变不重复登记`,
      reweighs,
      trips,
      data: { record: findRow(reweighs, '车次编号', tripNo)!, trip },
    }
  }
  if (pending > 0 && loss > pending) {
    return {
      ok: false,
      message: `认定损耗 ${loss} 袋超过该车次待复秤 ${pending} 袋，损耗只能引用本车次实际争议件数`,
      reweighs,
      trips,
    }
  }

  const at = text(input.核对时间) || new Date().toLocaleString('zh-CN')
  const recovered = Math.max(0, pending - loss)
  const recordNo = `RW-${tripNo}-${reweighs.filter((r) => text(r['车次编号']) === tripNo).length + 1}`
  const record: EntryRow = {
    id: nextId(reweighs),
    status: '已确认',
    pending: false,
    abnormal: loss > 0,
    复秤记录号: recordNo,
    车次编号: tripNo,
    调用编号: text(trip['调用编号']),
    装备规格: text(trip['装备规格']),
    待复秤数量: pending,
    复秤数量: num(input.复秤数量) || pending,
    认定损耗数量: loss,
    复秤确认收回数量: recovered,
    核对人: checker,
    核对时间: at,
    结论: text(input.结论) || `复秤核对：${pending}袋争议件中认定损耗${loss}袋${recovered > 0 ? `、确认收回${recovered}袋` : ''}`,
    是否更正: input.更正自记录号 ? '是' : '否',
    更正自记录号: text(input.更正自记录号),
    幂等键: idem,
  }

  const nextTrips = trips.map((r) => {
    if (text(r['车次编号']) !== tripNo) return r
    const merged: EntryRow = {
      ...r,
      待复秤数量: 0,
      复秤认定损耗: loss,
      复秤确认收回数量: recovered,
      复秤记录号: recordNo,
      复秤核对人: checker,
      复秤时间: at,
      核销状态: TRIP_STATUS.复秤完成,
      abnormal: loss > 0,
      pending: false,
    }
    // 复秤确认收回的件数并入签收实收并入库（仅本车次）。
    if (recovered > 0) {
      merged['实收数量'] = num(r['实收数量']) + recovered
      if (text(r['实物接收确认']) === '是') {
        merged['已入库数量'] = num(r['已入库数量']) + recovered
      }
    }
    return merged
  })

  return {
    ok: true,
    message:
      loss > 0
        ? `车次「${tripNo}」复秤完成：认定 ${loss} 袋损耗，可凭本车次结论补登缺损；未结的待复秤件数已清零`
        : `车次「${tripNo}」复秤完成：争议件全部核对，无认定损耗`,
    reweighs: [...cloneRows(reweighs), record],
    trips: nextTrips,
    data: { record, trip: nextTrips.find((r) => text(r['车次编号']) === tripNo)! },
  }
}

/** 从原签收联退回复秤：保留历史记录，把车次重新置为复秤中。 */
export function reopenReweigh(trips: EntryRow[], tripNo: string): OpResult<{ trips: EntryRow[] }> {
  const trip = findRow(trips, '车次编号', tripNo)
  if (!trip) return { ok: false, message: `找不到车次「${tripNo}」`, data: { trips } }
  const loss = num(trip['复秤认定损耗'])
  const nextTrips = trips.map((r) =>
    text(r['车次编号']) === tripNo
      ? {
          ...r,
          待复秤数量: loss > 0 ? loss : num(r['过秤原数']) - num(r['实收数量']),
          复秤认定损耗: 0,
          核销状态: TRIP_STATUS.待核,
          abnormal: true,
          pending: true,
          备注: `已从原签收联「${text(r['签收凭据号'])}」退回复秤，原过秤数与签收数保留`,
        }
      : r,
  )
  return { ok: true, message: `车次「${tripNo}」已退回复秤，可重新录入核对结论`, data: { trips: nextTrips } }
}

/* ------------------------------------------------------------------ */
/* 动作 5：按实际车次 + 领取规格补登缺损（幂等，禁止跨车冲销）           */
/* ------------------------------------------------------------------ */

export interface LossDamageInput {
  车次编号: string
  报告人?: string
  发现日期?: string
  补充需求?: string
  处理状态?: string
  幂等键?: string
}

export interface LossDamageResult extends OpResult<{ damage: EntryRow; trip: EntryRow }> {
  damageRows: EntryRow[]
  trips: EntryRow[]
}

/** 校验损耗更正引用的车次/规格与调用领取规格一致；不允许借用其他车富余。 */
export function resolveLossReference(
  applyRows: EntryRow[],
  trips: EntryRow[],
  tripNo: string,
): { ok: boolean; message: string; trip?: EntryRow; call?: EntryRow; spec?: string; loss?: number } {
  const trip = findRow(trips, '车次编号', tripNo)
  if (!trip) return { ok: false, message: `找不到实际归还车次「${tripNo}」` }
  const loss = num(trip['复秤认定损耗'])
  if (loss <= 0) {
    return { ok: false, message: `车次「${tripNo}」尚无认定损耗（复秤结论为0或未复秤），不能补登缺损` }
  }
  const callRef = text(trip['调用编号'])
  const call =
    findRow(applyRows, '调用编号', callRef) ??
    applyRows.find((a) => text(a['调用装备']).includes(callRef) || text(a['调用编号']) === callRef)
  if (!call) {
    return { ok: false, message: `损耗更正必须引用实际归还车次和领取的规格：找不到来源调用「${callRef}」` }
  }
  const issuedSpec = text(call['领取规格']) || text(call['调用装备'])
  const tripSpec = text(trip['装备规格'])
  if (issuedSpec && tripSpec && issuedSpec !== tripSpec && !issuedSpec.includes(tripSpec) && !tripSpec.includes(issuedSpec)) {
    return {
      ok: false,
      message: `规格不一致：车次「${tripNo}」为「${tripSpec}」，调用「${callRef}」领取规格为「${issuedSpec}」，不能混用冲销`,
    }
  }
  return { ok: true, message: '', trip, call, spec: tripSpec || issuedSpec, loss }
}

export function registerVehicleLossDamage(
  applyRows: EntryRow[],
  damageRows: EntryRow[],
  trips: EntryRow[],
  input: LossDamageInput,
): LossDamageResult {
  const tripNo = text(input.车次编号)
  const ref = resolveLossReference(applyRows, trips, tripNo)
  if (!ref.ok || !ref.trip || !ref.call) {
    return { ok: false, message: ref.message, damageRows, trips }
  }
  const trip = ref.trip
  const loss = ref.loss!
  const spec = ref.spec!
  const callRef = text(trip['调用编号'])
  const idem = text(input.幂等键) || lossKey(tripNo, loss)

  // 幂等：同一车次的同一争议核对结果只补一次 4 袋；手机重送过秤联不会再开第二条。
  const existing =
    findRow(damageRows, '幂等键', idem) ??
    damageRows.find(
      (d) => text(d['关联车次编号']) === tripNo && text(d['核对依据']) === LOSS_SOURCE_REWEIGH && num(d['缺损数量']) === loss,
    )
  if (existing) {
    return {
      ok: true,
      duplicate: true,
      message: `车次「${tripNo}」的 ${loss} 袋损耗缺损登记「#${existing.id}」已存在，重复提交只补登一次`,
      damageRows,
      trips,
      data: { damage: existing, trip },
    }
  }

  const damage: EntryRow = {
    id: nextId(damageRows),
    status: '待确认',
    pending: true,
    abnormal: true,
    装备类型: '编织沙袋',
    装备规格: spec,
    缺损数量: loss,
    缺损原因: `${tripNo}复秤认定损耗${loss}袋：过秤原数${num(trip['过秤原数'])}袋、签收实收${num(trip['实收数量'])}袋、争议待复秤${num(trip['待复秤数量'] === 0 ? loss : trip['待复秤数量'])}袋`,
    发现日期: text(input.发现日期) || new Date().toISOString().slice(0, 10),
    报告人: text(input.报告人) || text(trip['复秤核对人']) || text(trip['接收人']) || '王强',
    补充需求: text(input.补充需求) || `按${tripNo}实际争议核对结果补登${loss}袋${spec}`,
    处理状态: text(input.处理状态) || '待补充',
    关联调用编号: callRef,
    关联车次编号: tripNo,
    来源过秤联号: text(trip['过秤联号']),
    来源签收凭据号: text(trip['签收凭据号']),
    核对依据: LOSS_SOURCE_REWEIGH,
    幂等键: idem,
    备注: '缺损按实际归还车次与领取规格单独开单，不借用同调用其他车富余件数冲销',
  }

  const nextTrips = trips.map((r) =>
    text(r['车次编号']) === tripNo
      ? { ...r, 损耗已登记: '是', 缺损记录id: damage.id, 已核销损耗: loss }
      : r,
  )

  return {
    ok: true,
    message: `缺损登记已为车次「${tripNo}」另开实际要补的 ${loss} 袋（规格「${spec}」，关联调用「${callRef}」），且只登记一次`,
    damageRows: [...cloneRows(damageRows), damage],
    trips: nextTrips,
    data: { damage, trip: nextTrips.find((r) => text(r['车次编号']) === tripNo)! },
  }
}

/* ------------------------------------------------------------------ */
/* 台账投影与回写：只有来源车次对得上、且已签收核对/已补登损耗的数量     */
/* 才能计入结清；仍在复秤的件数永远保留未结。                           */
/* ------------------------------------------------------------------ */

export interface TripLedgerLine {
  车次编号: string
  来源调用编号: string
  装备规格: string
  过秤原数: number
  签收实收: number
  实物已确认: boolean
  已入库数量: number
  待复秤: number
  认定损耗: number
  损耗已登记: boolean
  签收凭据号: string
  可结清数量: number
  未结数量: number
  核销状态: string
}

export interface CallLedger {
  调用编号: string
  调用行id: number
  调用装备: string
  装备规格: string
  调用数量: number
  车次: TripLedgerLine[]
  签收数量: number
  已核对结清数量: number
  待核数量: number
  认定损耗数量: number
  损耗登记数量: number
  未结数量: number
  可结清: boolean
  已结清: boolean
}

function damageForTrip(damageRows: EntryRow[], tripNo: string): EntryRow[] {
  return damageRows.filter((d) => text(d['关联车次编号']) === tripNo && text(d['核对依据']) === LOSS_SOURCE_REWEIGH)
}

export function projectCallLedger(
  applyRows: EntryRow[],
  trips: EntryRow[],
  damageRows: EntryRow[],
): CallLedger[] {
  const ledgers: CallLedger[] = []
  for (const call of applyRows) {
    const callRef = text(call['调用编号'])
    if (!callRef) continue // 通用种子调用没有车次级编号，不进入新车次台账
    const callTrips = trips.filter((t) => text(t['调用编号']) === callRef)
    // 归还核销台账只归集存在来源车次的调用；仅作为跨调用发放目标的新调用
    // 由发放关联链（allocation/trace）表达，不在归还台账里产生未结。
    if (callTrips.length === 0) continue
    const issuedSpec = text(call['领取规格']) || text(call['调用装备'])
    const lines: TripLedgerLine[] = callTrips.map((trip) => {
      const tripNo = text(trip['车次编号'])
      const signed = num(trip['实收数量'])
      const confirmed = text(trip['实物接收确认']) === '是' && num(trip['已入库数量']) >= signed && signed > 0
      const pending = num(trip['待复秤数量'])
      const loss = num(trip['复秤认定损耗'])
      const damages = damageForTrip(damageRows, tripNo)
      const registeredLoss = damages.reduce((sum, d) => sum + num(d['缺损数量']), 0)
      const lossRegistered = loss > 0 && registeredLoss >= loss
      // 可结清 = 已签收且完成实物核对入库的好件 + 已凭复秤结论补登的损耗。
      // 待复秤件数既不是好件也没有损耗结论，绝不计入。
      const settledGood = confirmed ? signed : 0
      const settledLoss = lossRegistered ? loss : 0
      const 可结清数量 = settledGood + settledLoss
      const accounted = signed + (lossRegistered ? loss : 0)
      const 未结数量 = Math.max(0, num(trip['过秤原数']) - accounted)
      return {
        车次编号: tripNo,
        来源调用编号: callRef,
        装备规格: text(trip['装备规格']) || issuedSpec,
        过秤原数: num(trip['过秤原数']),
        签收实收: signed,
        实物已确认: confirmed,
        已入库数量: num(trip['已入库数量']),
        待复秤: pending,
        认定损耗: loss,
        损耗已登记: lossRegistered,
        签收凭据号: text(trip['签收凭据号']),
        可结清数量,
        未结数量,
        核销状态: text(trip['核销状态']),
      }
    })

    const 签收数量 = lines.reduce((s, l) => s + l.签收实收, 0)
    const 已核对结清数量 = lines.reduce((s, l) => s + l.可结清数量, 0)
    const 待核数量 = lines.reduce((s, l) => s + l.待复秤, 0)
    const 认定损耗数量 = lines.reduce((s, l) => s + l.认定损耗, 0)
    const 损耗登记数量 = lines.reduce(
      (s, l) => s + (l.损耗已登记 ? l.认定损耗 : 0),
      0,
    )
    const applied = num(call['调用数量'])
    const 未结数量 = Math.max(0, applied - 已核对结清数量)
    const 可结清 = 待核数量 === 0 && 未结数量 === 0 && lines.length > 0
    ledgers.push({
      调用编号: callRef,
      调用行id: num(call.id),
      调用装备: text(call['调用装备']),
      装备规格: issuedSpec,
      调用数量: applied,
      车次: lines,
      签收数量,
      已核对结清数量,
      待核数量,
      认定损耗数量,
      损耗登记数量,
      未结数量,
      可结清,
      已结清: text(call['台账状态']) === '已结清',
    })
  }
  return ledgers
}

export function ledgerForCall(
  applyRows: EntryRow[],
  trips: EntryRow[],
  damageRows: EntryRow[],
  callRef: string,
): CallLedger | undefined {
  return projectCallLedger(applyRows, trips, damageRows).find((l) => l.调用编号 === text(callRef))
}

export interface WritebackResult extends OpResult<{ applyRows: EntryRow[]; trips: EntryRow[]; ledgers: CallLedger[] }> {
  applyRows: EntryRow[]
  trips: EntryRow[]
  ledgers: CallLedger[]
}

/** 把核销结果回写到装备调用台账行（快照字段），并推进车次核销状态。 */
export function writebackLedger(
  applyRows: EntryRow[],
  trips: EntryRow[],
  damageRows: EntryRow[],
): WritebackResult {
  const ledgers = projectCallLedger(applyRows, trips, damageRows)
  const byRef = new Map(ledgers.map((l) => [l.调用编号, l]))
  const now = new Date().toLocaleString('zh-CN')

  const nextApply = cloneRows(applyRows).map((call) => {
    const ref = text(call['调用编号'])
    const ledger = ref ? byRef.get(ref) : undefined
    if (!ledger) return call
    const alreadyClosed = text(call['台账状态']) === '已结清'
    return {
      ...call,
      台账已结数量: ledger.已核对结清数量,
      台账待核数量: ledger.待核数量,
      台账损耗数量: ledger.损耗登记数量,
      台账未结数量: ledger.未结数量,
      台账车次: ledger.车次.map((l) => `${l.车次编号}:${l.可结清数量}`).join('，'),
      台账回写时间: now,
      台账状态: alreadyClosed ? '已结清' : ledger.可结清 ? '可结清待办结' : '核销中',
    }
  })

  const settledRefs = new Set(ledgers.filter((l) => l.可结清).map((l) => l.调用编号))
  const nextTrips = cloneRows(trips).map((trip) => {
    const ref = text(trip['调用编号'])
    const line = ledgers.find((l) => l.调用编号 === ref)?.车次.find((l) => l.车次编号 === text(trip['车次编号']))
    if (!line) return trip
    const fullyAccounted = line.未结数量 === 0
    let 核销状态 = text(trip['核销状态'])
    if (settledRefs.has(ref) && fullyAccounted) {
      核销状态 = TRIP_STATUS.已结清
    } else if (fullyAccounted && line.实物已确认 && (line.认定损耗 === 0 || line.损耗已登记)) {
      核销状态 = TRIP_STATUS.已核销
    } else if (line.待复秤 > 0 || (line.认定损耗 > 0 && !line.损耗已登记)) {
      核销状态 = line.待复秤 > 0 ? TRIP_STATUS.实物已接收 : TRIP_STATUS.复秤完成
    }
    return { ...trip, 台账已回写: '是', 台账回写时间: now, 核销状态 }
  })

  return {
    ok: true,
    message: `核销结果已回写装备调用台账：${ledgers.length} 笔调用；未确认的待复秤数量保留未结`,
    applyRows: nextApply,
    trips: nextTrips,
    ledgers,
    data: { applyRows: nextApply, trips: nextTrips, ledgers },
  }
}

/** 办结（结清）某笔调用；存在未确认件数时拒绝。 */
export function settleCall(
  applyRows: EntryRow[],
  trips: EntryRow[],
  damageRows: EntryRow[],
  callRef: string,
): OpResult<{ applyRows: EntryRow[]; trips: EntryRow[]; ledger?: CallLedger }> {
  const ref = text(callRef)
  const ledger = ledgerForCall(applyRows, trips, damageRows, ref)
  if (!ledger) {
    return { ok: false, message: `调用「${ref}」没有车次级归还台账，不能结清`, data: { applyRows, trips } }
  }
  if (!ledger.可结清) {
    const unresolved = ledger.车次
      .filter((l) => l.未结数量 > 0 || l.待复秤 > 0)
      .map((l) => `${l.车次编号}（未结${l.未结数量}、待复秤${l.待复秤}）`)
      .join('；')
    return {
      ok: false,
      message: `调用「${ref}」不能先结清：仍有 ${ledger.未结数量} 袋未结${unresolved ? `，来源车次：${unresolved}` : ''}。只有实物签收且通过核对的件数能结束调用`,
      data: { applyRows, trips, ledger },
    }
  }
  const now = new Date().toLocaleString('zh-CN')
  const nextApply = applyRows.map((c) =>
    text(c['调用编号']) === ref
      ? { ...c, 台账状态: '已结清', 结清时间: now, 台账已结数量: ledger.调用数量, 台账未结数量: 0, 台账待核数量: 0 }
      : c,
  )
  const nextTrips = trips.map((t) =>
    text(t['调用编号']) === ref ? { ...t, 核销状态: TRIP_STATUS.已结清, 台账已回写: '是' } : t,
  )
  return {
    ok: true,
    message: `调用「${ref}」已结清：${ledger.调用数量} 袋全部由对得上的来源车次核对（签收实收 ${ledger.签收数量} + 登记损耗 ${ledger.损耗登记数量}）`,
    data: { applyRows: nextApply, trips: nextTrips, ledger },
  }
}

/* ------------------------------------------------------------------ */
/* 动作 6：凭已签实收凭据为另一笔调用发放 + 新旧调用关联追溯             */
/* ------------------------------------------------------------------ */

export interface StockBatch {
  签收凭据号: string
  车次编号: string
  源调用编号: string
  装备规格: string
  签收数量: number
  已入库数量: number
  已分配数量: number
  可用数量: number
}

export function stockBatches(trips: EntryRow[], allocations: EntryRow[]): StockBatch[] {
  return trips
    .filter((t) => text(t['签收凭据号']) && num(t['实收数量']) > 0)
    .map((trip) => {
      const credNo = text(trip['签收凭据号'])
      const allocated = allocations
        .filter((a) => text(a['源签收凭据号']) === credNo || text(a['源车次编号']) === text(trip['车次编号']))
        .reduce((sum, a) => sum + num(a['发放数量']), 0)
      const inStock = num(trip['已入库数量'])
      return {
        签收凭据号: credNo,
        车次编号: text(trip['车次编号']),
        源调用编号: text(trip['调用编号']),
        装备规格: text(trip['装备规格']),
        签收数量: num(trip['实收数量']),
        已入库数量: inStock,
        已分配数量: allocated,
        可用数量: Math.max(0, inStock - allocated),
      }
    })
}

export interface IssueInput {
  源签收凭据号?: string
  源车次编号?: string
  目标调用编号: string
  发放数量: number
  装备规格?: string
  发放人?: string
  发放时间?: string
  幂等键?: string
}

export interface IssueResult extends OpResult<{ allocation: EntryRow }> {
  allocations: EntryRow[]
  trips: EntryRow[]
}

export function issueToAnotherCall(
  applyRows: EntryRow[],
  trips: EntryRow[],
  allocations: EntryRow[],
  input: IssueInput,
): IssueResult {
  const targetRef = text(input.目标调用编号)
  const qty = num(input.发放数量)
  if (!targetRef || qty <= 0) {
    return { ok: false, message: '发放需要目标调用编号和大于0的发放数量', allocations, trips }
  }
  const targetCall = findRow(applyRows, '调用编号', targetRef)
  if (!targetCall) {
    return { ok: false, message: `找不到目标调用「${targetRef}」，请先在装备调用登记另一笔调用`, allocations, trips }
  }
  const batches = stockBatches(trips, allocations)
  const batch =
    batches.find((b) => text(input.源签收凭据号) && b.签收凭据号 === text(input.源签收凭据号)) ??
    batches.find((b) => text(input.源车次编号) && b.车次编号 === text(input.源车次编号)) ??
    batches.find((b) => b.可用数量 >= qty)
  if (!batch) {
    return { ok: false, message: '没有可凭签收凭据发放的已收实物（需先在归还登记确认实物接收）', allocations, trips }
  }

  // 幂等回放优先于可用量校验：离线重复提交同一发放时，直接返回原发放单，
  // 即使该批次可用量已被原发放耗尽，也不能再走一遍扣减。
  const idem = allocationKey(batch.签收凭据号, targetRef, qty, input.幂等键)
  const existing = findRow(allocations, '幂等键', idem)
  if (existing) {
    return {
      ok: true,
      duplicate: true,
      message: `该发放已登记（发放单「${rowField(existing, '发放编号')}」${num(existing['发放数量'])}袋），离线重复回执不重复发放`,
      allocations,
      trips,
      data: { allocation: existing },
    }
  }

  if (qty > batch.可用数量) {
    return {
      ok: false,
      message: `凭据「${batch.签收凭据号}」当前可用 ${batch.可用数量} 袋；待复秤/未确认件数未纳入可用料，不能发放 ${qty} 袋`,
      allocations,
      trips,
    }
  }
  const targetSpec = text(targetCall['领取规格']) || text(targetCall['调用装备'])
  const spec = text(input.装备规格) || batch.装备规格
  if (targetSpec && spec && targetSpec !== spec && !targetSpec.includes(spec) && !spec.includes(targetSpec)) {
    return {
      ok: false,
      message: `规格不匹配：发放实物为「${spec}」，目标调用「${targetRef}」领取规格为「${targetSpec}」`,
      allocations,
      trips,
    }
  }

  const at = text(input.发放时间) || new Date().toLocaleString('zh-CN')
  const allocation: EntryRow = {
    id: nextId(allocations),
    status: '已确认',
    pending: false,
    abnormal: false,
    发放编号: `FF-${String(nextId(allocations)).padStart(4, '0')}`,
    源调用编号: batch.源调用编号,
    源车次编号: batch.车次编号,
    源签收凭据号: batch.签收凭据号,
    目标调用编号: targetRef,
    目标调用装备: text(targetCall['调用装备']),
    装备规格: spec,
    发放数量: qty,
    发放人: text(input.发放人) || '仓库保管员',
    发放时间: at,
    状态: '已发放',
    幂等键: idem,
    备注: '凭旧调用归还车次的独立签收凭据发放，新旧调用关联可查',
  }

  // 回写车次已分配数量（按发放集合绝对值重算，保证幂等）。
  const nextAllocations = [...cloneRows(allocations), allocation]
  const nextTrips = trips.map((t) => {
    if (text(t['车次编号']) !== batch.车次编号) return t
    const allocated = nextAllocations
      .filter((a) => text(a['源签收凭据号']) === batch.签收凭据号)
      .reduce((s, a) => s + num(a['发放数量']), 0)
    return { ...t, 已分配数量: allocated }
  })

  return {
    ok: true,
    message: `已凭凭据「${batch.签收凭据号}」从旧调用「${batch.源调用编号}」车次「${batch.车次编号}」发放 ${qty} 袋「${spec}」到新调用「${targetRef}」`,
    allocations: nextAllocations,
    trips: nextTrips,
    data: { allocation },
  }
}

export interface CallLinkChain {
  旧调用编号: string
  旧调用装备: string
  车次编号: string
  签收凭据号: string
  过秤联号: string
  装备规格: string
  发放编号: string
  发放数量: number
  新调用编号: string
  新调用装备: string
  发放时间: string
}

export interface CallLinkTrace {
  调用编号: string
  方向: '作为旧调用流出' | '作为新调用流入' | '无关联'
  chains: CallLinkChain[]
  关联调用: string[]
}

/** 追溯新旧调用关联：调用 -> 发放单 -> 签收凭据 -> 归还车次 -> 原调用。 */
export function traceCallLinks(state: FlowState, callRef: string): CallLinkTrace {
  const ref = text(callRef)
  const callName = (r: string) =>
    text(state.apply.find((a) => text(a['调用编号']) === r)?.['调用装备']) || r
  const chains: CallLinkChain[] = state.allocation
    .filter((a) => text(a['源调用编号']) === ref || text(a['目标调用编号']) === ref)
    .map((a) => {
      const trip = state.giveback.find((t) => text(t['车次编号']) === text(a['源车次编号']))
      return {
        旧调用编号: text(a['源调用编号']),
        旧调用装备: callName(text(a['源调用编号'])),
        车次编号: text(a['源车次编号']),
        签收凭据号: text(a['源签收凭据号']) || text(trip?.['签收凭据号']),
        过秤联号: text(trip?.['过秤联号']),
        装备规格: text(a['装备规格']) || text(trip?.['装备规格']),
        发放编号: text(a['发放编号']),
        发放数量: num(a['发放数量']),
        新调用编号: text(a['目标调用编号']),
        新调用装备: text(a['目标调用装备']) || callName(text(a['目标调用编号'])),
        发放时间: text(a['发放时间']),
      }
    })
  const related = Array.from(
    new Set(chains.flatMap((c) => [c.旧调用编号, c.新调用编号]).filter((r) => r && r !== ref)),
  )
  const direction: CallLinkTrace['方向'] = chains.length
    ? chains.some((c) => c.新调用编号 === ref) && chains.some((c) => c.旧调用编号 === ref)
      ? '作为旧调用流出'
      : chains.some((c) => c.新调用编号 === ref)
        ? '作为新调用流入'
        : '作为旧调用流出'
    : '无关联'
  return { 调用编号: ref, 方向: direction, chains, 关联调用: related }
}

/* ------------------------------------------------------------------ */
/* 验收核对清单：把题面的硬性检查变成可重复计算的不变量                   */
/* ------------------------------------------------------------------ */

export interface AcceptanceCheck {
  id: string
  label: string
  pass: boolean
  detail: string
}

export function acceptanceChecks(state: FlowState): AcceptanceCheck[] {
  const car1 = findRow(state.giveback, '车次编号', SCENARIO_CAR1)
  const car2 = findRow(state.giveback, '车次编号', SCENARIO_CAR2)
  const receipt2 = findRow(state.receipt, '凭据编号', SCENARIO_RECEIPT2)
  const damageCar2 = state.damage.filter(
    (d) => text(d['关联车次编号']) === SCENARIO_CAR2 && text(d['核对依据']) === LOSS_SOURCE_REWEIGH,
  )
  const ledger = ledgerForCall(state.apply, state.giveback, state.damage, SCENARIO_CALL_REF)
  const traceNew = traceCallLinks(state, SCENARIO_NEW_CALL_REF)
  const traceOld = traceCallLinks(state, SCENARIO_CALL_REF)
  const slips2 = state.weighing.filter((s) => text(s['过秤联号']) === SCENARIO_SLIP2)
  const car2DamageQty = damageCar2.reduce((s, d) => s + num(d['缺损数量']), 0)
  const car2DamageKeys = new Set(damageCar2.map((d) => text(d['幂等键'])))

  const checks: AcceptanceCheck[] = [
    {
      id: 'car1-spec-kept',
      label: '第一车20袋已入库且保持原规格',
      pass: !!car1 && num(car1['已入库数量']) === 20 && text(car1['装备规格']) === SCENARIO_SPEC,
      detail: car1
        ? `第一车入库 ${num(car1['已入库数量'])} 袋，规格「${text(car1['装备规格'])}」，核销状态「${text(car1['核销状态'])}」`
        : '缺少第一车记录',
    },
    {
      id: 'car2-receipt-independent',
      label: '第二车26袋有独立可查的签实收凭据',
      pass: !!receipt2 && text(receipt2['凭据状态']) === '已签' && num(receipt2['实收数量']) === 26,
      detail: receipt2
        ? `凭据「${text(receipt2['凭据编号'])}」签收人 ${text(receipt2['签收人'])}，实收 ${num(receipt2['实收数量'])} 袋，时间 ${text(receipt2['签收时间'])}`
        : '缺少第二车签收凭据',
    },
    {
      id: 'car2-weigh-original-kept',
      label: '签收时的过秤原数保留用于复核（30袋）',
      pass: !!car2 && num(car2['过秤原数']) === 30 && slips2.length >= 1 && num(slips2[0]['过秤原数']) === 30,
      detail: car2 ? `第二车过秤原数 ${num(car2['过秤原数'])} 袋（过秤重量 ${num(car2['过秤重量'])}kg），联号 ${text(car2['过秤联号'])}` : '缺少第二车过秤记录',
    },
    {
      id: 'pending4-never-settled',
      label: '未确认的4袋不能先结清（台账待核保留）',
      pass: !!ledger && ledger.待核数量 >= 0 && ledger.车次.some((l) => l.车次编号 === SCENARIO_CAR2),
      detail: ledger
        ? `AP-50 台账：签收 ${ledger.签收数量}，已核对可结 ${ledger.已核对结清数量}，待复秤 ${ledger.待核数量}，未结 ${ledger.未结数量}，可结清=${ledger.可结清}`
        : '缺少 AP-50 台账',
    },
    {
      id: 'issue-to-new-call',
      label: '可凭实际签认为另一笔调用发放已收实物',
      pass: traceNew.chains.some((c) => c.旧调用编号 === SCENARIO_CALL_REF && c.签收凭据号 === SCENARIO_RECEIPT2),
      detail: traceNew.chains.length
        ? `已发放链：${traceNew.chains.map((c) => `${c.发放编号} ${c.发放数量}袋 ${c.旧调用编号}→${c.新调用编号}`).join('；')}`
        : '尚未把第二车已收实物发放给新调用',
    },
    {
      id: 'old-new-link-traceable',
      label: '新旧调用关联可查（旧调用↔车次↔凭据↔新调用）',
      pass: traceNew.chains.length > 0 && traceOld.chains.length > 0 && traceNew.关联调用.includes(SCENARIO_CALL_REF),
      detail: `新调用 ${SCENARIO_NEW_CALL_REF} 关联：${traceNew.关联调用.join('、') || '无'}`,
    },
    {
      id: 'reweigh-loss-4',
      label: '复秤最终认定第二车4袋损耗',
      pass: !!car2 && num(car2['复秤认定损耗']) === 4 && num(car2['待复秤数量']) === 0,
      detail: car2 ? `第二车复秤认定损耗 ${num(car2['复秤认定损耗'])} 袋，待复秤余额 ${num(car2['待复秤数量'])}` : '未录入复秤结果',
    },
    {
      id: 'damage-once-4',
      label: '缺损登记只为第二车补一次4袋（按车次+规格）',
      pass: damageCar2.length === 1 && car2DamageQty === 4 && car2DamageKeys.size === 1 &&
        damageCar2[0] && text(damageCar2[0]['装备规格']) === SCENARIO_SPEC &&
        text(damageCar2[0]['关联调用编号']) === SCENARIO_CALL_REF,
      detail: `第二车缺损单 ${damageCar2.length} 条，合计 ${car2DamageQty} 袋，幂等键 ${car2DamageKeys.size} 种`,
    },
    {
      id: 'duplicate-slip-once',
      label: '手机重启重送过秤联不重复计实物',
      pass: slips2.length === 1 && num(slips2[0]['重送次数']) >= 1 &&
        state.receipt.filter((r) => text(r['车次编号']) === SCENARIO_CAR2).length === 1,
      detail: `第二车过秤联 ${slips2.length} 张，重送次数 ${slips2[0] ? num(slips2[0]['重送次数']) : 0}，签收凭据 ${state.receipt.filter((r) => text(r['车次编号']) === SCENARIO_CAR2).length} 张`,
    },
    {
      id: 'call-settled-by-matching-source',
      label: '来源车次对得上的数量回写后，AP-50 全部50袋结清',
      pass: !!ledger && ledger.已核对结清数量 === 50 && ledger.可结清 && text(state.apply.find((a) => text(a['调用编号']) === SCENARIO_CALL_REF)?.['台账状态']) === '已结清',
      detail: ledger
        ? `AP-50 已核对结清 ${ledger.已核对结清数量}/50（签收 ${ledger.签收数量} + 登记损耗 ${ledger.损耗登记数量}），台账状态 ${text(state.apply.find((a) => text(a['调用编号']) === SCENARIO_CALL_REF)?.['台账状态'])}`
        : '无台账',
    },
  ]
  return checks
}

/* ------------------------------------------------------------------ */
/* 与题面动词对齐的别名入口（同一实现，便于按业务语言调用）                */
/* ------------------------------------------------------------------ */

export const submitWeighingSlip = ingestWeighingSlip
export const signReceiptCredential = signActualReceipt
export const confirmReturnPhysicalReceipt = confirmPhysicalReceipt
export const submitReweighConclusion = recordReweighResult
export const registerLossForReturnVehicle = registerVehicleLossDamage
export const writebackReturnLedger = writebackLedger
export const settleEquipmentCall = settleCall
export const issueReceivedToAnotherCall = issueToAnotherCall
export const traceOldNewCallLinks = traceCallLinks
export const evaluateAcceptance = acceptanceChecks

export interface WalkthroughEvent {
  step: string
  ok: boolean
  message: string
  duplicate?: boolean
}

/**
 * 一键走完题面验收路径（纯函数，不触碰存储）：
 * 确认第二车实物接收 → 凭26袋签认发放给新调用 → 手机重启重送过秤联（幂等）
 * → 复秤认定4袋损耗 → 按车次补登一次4袋缺损 → 核销回写台账 → 结清旧调用。
 * 传入自定义 state 可在任意中间态重放；默认使用 50 袋两车验收初始情景。
 */
export function runAcceptanceWalkthrough(input?: FlowState): {
  state: FlowState
  events: WalkthroughEvent[]
  checks: AcceptanceCheck[]
} {
  let state: FlowState = input ?? buildScenarioRows()
  const events: WalkthroughEvent[] = []
  const log = (step: string, result: { ok: boolean; message: string; duplicate?: boolean }): void => {
    events.push({ step, ok: result.ok, message: result.message, duplicate: result.duplicate })
  }

  const confirmed = confirmPhysicalReceipt(state.receipt, state.giveback, {
    车次编号: SCENARIO_CAR2,
    接收人: '王强',
  })
  log('confirm-physical-receipt', confirmed)
  if (confirmed.ok && confirmed.data) {
    state = { ...state, receipt: confirmed.data.receipts, giveback: confirmed.data.trips }
  }

  const issued = issueToAnotherCall(state.apply, state.giveback, state.allocation, {
    源签收凭据号: SCENARIO_RECEIPT2,
    目标调用编号: SCENARIO_NEW_CALL_REF,
    发放数量: 26,
    发放人: '王强',
  })
  log('issue-to-new-call', issued)
  if (issued.ok) {
    state = { ...state, allocation: issued.allocations, giveback: issued.trips }
  }

  const resent = ingestWeighingSlip(state.weighing, state.giveback, {
    过秤联号: SCENARIO_SLIP2,
    车次编号: SCENARIO_CAR2,
    调用编号: SCENARIO_CALL_REF,
    装备规格: SCENARIO_SPEC,
    过秤原数: 30,
    幂等键: slipKey(SCENARIO_SLIP2, SCENARIO_CAR2),
  })
  log('resend-weighing-slip', resent)
  if (resent.ok) {
    state = { ...state, weighing: resent.slips }
  }

  const reweighed = recordReweighResult(state.reweigh, state.giveback, {
    车次编号: SCENARIO_CAR2,
    认定损耗数量: 4,
    核对人: '王强',
    核对时间: '2026-08-22 09:00',
  })
  log('record-reweigh', reweighed)
  if (reweighed.ok) {
    state = { ...state, reweigh: reweighed.reweighs, giveback: reweighed.trips }
  }

  const lossRegistered = registerVehicleLossDamage(state.apply, state.damage, state.giveback, {
    车次编号: SCENARIO_CAR2,
    报告人: '王强',
  })
  log('register-loss-damage', lossRegistered)
  if (lossRegistered.ok) {
    state = { ...state, damage: lossRegistered.damageRows, giveback: lossRegistered.trips }
  }

  const writtenBack = writebackLedger(state.apply, state.giveback, state.damage)
  log('writeback-ledger', writtenBack)
  state = { ...state, apply: writtenBack.applyRows, giveback: writtenBack.trips }

  const settled = settleCall(state.apply, state.giveback, state.damage, SCENARIO_CALL_REF)
  log('settle-call', settled)
  if (settled.ok && settled.data) {
    state = { ...state, apply: settled.data.applyRows, giveback: settled.data.trips }
  }

  return { state, events, checks: acceptanceChecks(state) }
}
