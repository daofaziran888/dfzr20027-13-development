/**
 * 过秤联结归还核销 —— 本地持久化服务。
 * 领域规则全部在 `@/domain/return-flow` 纯函数中；这里只负责读取/落盘各集合，
 * 并把一次动作涉及的集合统一写回 localStorage（flood-control-patrol:entries）。
 */
import { listRows, resetRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import * as flow from '@/domain/return-flow'

export type FlowState = flow.FlowState
export type CollectionKey = flow.CollectionKey

export interface FlowActionResult<T = undefined> {
  ok: boolean
  message: string
  duplicate?: boolean
  state: FlowState
  data?: T
}

export function getFlowState(): FlowState {
  return {
    apply: listRows('apply'),
    giveback: listRows('giveback'),
    weighing: listRows('weighing'),
    receipt: listRows('receipt'),
    reweigh: listRows('reweigh'),
    damage: listRows('damage'),
    allocation: listRows('allocation'),
  }
}

function persist(state: FlowState, keys: CollectionKey[]): void {
  for (const key of keys) {
    saveRows(key, state[key] as EntryRow[])
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('flow-data-changed'))
  }
}

function fail(message: string, state: FlowState): FlowActionResult<never> {
  return { ok: false, message, state }
}

/** 重置为内置的 50 袋两车验收情景（同时恢复各集合种子）。 */
export function loadAcceptanceScenario(): FlowState {
  for (const key of flow.COLLECTIONS) {
    resetRows(key)
  }
  const state = getFlowState()
  persist(state, [...flow.COLLECTIONS])
  return state
}

/** 仅重置车次级流程集合（保留通用种子中的其他登记）。 */
export function resetFlowCollections(): FlowState {
  for (const key of flow.COLLECTIONS) {
    resetRows(key)
  }
  return getFlowState()
}

/** 动作 1：提交/重送手机过秤联（同一联号或幂等键重复时只累加重送次数）。 */
export function submitWeighing(input: flow.WeighingInput): FlowActionResult<{ slip: EntryRow; trip: EntryRow }> {
  const state = getFlowState()
  const result = flow.ingestWeighingSlip(state.weighing, state.giveback, input)
  if (!result.ok) return fail(result.message, state)
  const next: FlowState = { ...state, weighing: result.slips, giveback: result.trips }
  persist(next, ['weighing', 'giveback'])
  return { ok: true, message: result.message, duplicate: result.duplicate, state: next, data: result.data }
}

/** 模拟手机重启后重送指定过秤联：携带原幂等键走同一入口。 */
export function resendWeighingSlip(SlipNo: string): FlowActionResult<{ slip: EntryRow; trip: EntryRow }> {
  const state = getFlowState()
  const slip = state.weighing.find((r) => flow.text(r['过秤联号']) === SlipNo)
  if (!slip) return fail(`找不到过秤联「${SlipNo}」`, state)
  return submitWeighing({
    过秤联号: flow.text(slip['过秤联号']),
    车次编号: flow.text(slip['车次编号']),
    调用编号: flow.text(slip['调用编号']),
    装备规格: flow.text(slip['装备规格']),
    过秤原数: flow.num(slip['过秤原数']),
    过秤重量: flow.num(slip['过秤重量']),
    提交设备: flow.text(slip['提交设备']),
    提交时间: new Date().toLocaleString('zh-CN'),
    幂等键: flow.text(slip['幂等键']),
  })
}

/** 动作 2：现场签独立实收凭据。 */
export function signReceipt(input: flow.ReceiptInput): FlowActionResult<{ receipt: EntryRow; trip: EntryRow }> {
  const state = getFlowState()
  const result = flow.signActualReceipt(state.receipt, state.giveback, state.weighing, input)
  if (!result.ok) return fail(result.message, state)
  const next: FlowState = { ...state, receipt: result.receipts, giveback: result.trips }
  persist(next, ['receipt', 'giveback'])
  return { ok: true, message: result.message, duplicate: result.duplicate, state: next, data: result.data }
}

/** 动作 3：在归还登记确认实物接收，签收实收件数纳入可用料（幂等）。 */
export function confirmPhysicalReceipt(input: flow.ConfirmReceiptInput): FlowActionResult<{ receipts: EntryRow[]; trips: EntryRow[] }> {
  const state = getFlowState()
  const result = flow.confirmPhysicalReceipt(state.receipt, state.giveback, input)
  if (!result.ok || !result.data) return fail(result.message, state)
  const next: FlowState = { ...state, receipt: result.data.receipts, giveback: result.data.trips }
  persist(next, ['receipt', 'giveback'])
  return { ok: true, message: result.message, duplicate: result.duplicate, state: next, data: result.data }
}

/** 动作 4：录入复秤结论。 */
export function recordReweigh(input: flow.ReweighInput): FlowActionResult<{ record: EntryRow; trip: EntryRow }> {
  const state = getFlowState()
  const result = flow.recordReweighResult(state.reweigh, state.giveback, input)
  if (!result.ok) return fail(result.message, state)
  const next: FlowState = { ...state, reweigh: result.reweighs, giveback: result.trips }
  persist(next, ['reweigh', 'giveback'])
  return { ok: true, message: result.message, duplicate: result.duplicate, state: next, data: result.data }
}

/** 从原签收联退回复秤。 */
export function reopenReweigh(tripNo: string): FlowActionResult<{ trips: EntryRow[] }> {
  const state = getFlowState()
  const result = flow.reopenReweigh(state.giveback, tripNo)
  if (!result.ok || !result.data) return fail(result.message, state)
  const next: FlowState = { ...state, giveback: result.data.trips }
  persist(next, ['giveback'])
  return { ok: true, message: result.message, state: next, data: result.data }
}

/** 动作 5：按实际车次与领取规格补登缺损（同车次同结果只开一次）。 */
export function registerVehicleLoss(
  tripNo: string,
  extra: Omit<flow.LossDamageInput, '车次编号'> = {},
): FlowActionResult<{ damage: EntryRow; trip: EntryRow }> {
  const state = getFlowState()
  const result = flow.registerVehicleLossDamage(state.apply, state.damage, state.giveback, {
    车次编号: tripNo,
    ...extra,
  })
  if (!result.ok) return fail(result.message, state)
  const next: FlowState = { ...state, damage: result.damageRows, giveback: result.trips }
  persist(next, ['damage', 'giveback'])
  return { ok: true, message: result.message, duplicate: result.duplicate, state: next, data: result.data }
}

/** 动作 6：核销结果回写装备调用台账。 */
export function syncLedger(): FlowActionResult<{ ledgers: flow.CallLedger[] }> {
  const state = getFlowState()
  const result = flow.writebackLedger(state.apply, state.giveback, state.damage)
  const next: FlowState = { ...state, apply: result.applyRows, giveback: result.trips }
  persist(next, ['apply', 'giveback'])
  return { ok: true, message: result.message, state: next, data: { ledgers: result.ledgers } }
}

/** 办结调用；存在待复秤/未确认件数时领域层拒绝。 */
export function settleCall(callRef: string): FlowActionResult<{ ledger?: flow.CallLedger }> {
  const state = getFlowState()
  const result = flow.settleCall(state.apply, state.giveback, state.damage, callRef)
  if (!result.ok || !result.data) return fail(result.message, state)
  const next: FlowState = { ...state, apply: result.data.applyRows, giveback: result.data.trips }
  persist(next, ['apply', 'giveback'])
  return { ok: true, message: result.message, state: next, data: { ledger: result.data.ledger } }
}

/** 动作 7：凭已签实收凭据为另一笔调用发放已收实物。 */
export function issueToAnotherCall(input: flow.IssueInput): FlowActionResult<{ allocation: EntryRow }> {
  const state = getFlowState()
  const result = flow.issueToAnotherCall(state.apply, state.giveback, state.allocation, input)
  if (!result.ok) return fail(result.message, state)
  const next: FlowState = { ...state, allocation: result.allocations, giveback: result.trips }
  persist(next, ['allocation', 'giveback'])
  return { ok: true, message: result.message, duplicate: result.duplicate, state: next, data: result.data }
}

/** 登记一笔新的装备调用（车次级台账使用显式调用编号与领取规格）。 */
export function createCall(input: {
  调用编号: string
  调用装备: string
  调用数量: number
  装备规格: string
  调用目的?: string
  调用单位?: string
  申请人?: string
  审批人?: string
  调用日期?: string
}): FlowActionResult<{ call: EntryRow }> {
  const state = getFlowState()
  const ref = flow.text(input.调用编号)
  if (!ref) return fail('调用编号不能为空', state)
  if (flow.findRow(state.apply, '调用编号', ref)) {
    return fail(`调用编号「${ref}」已存在`, state)
  }
  const qty = flow.num(input.调用数量)
  if (qty <= 0) return fail('调用数量必须大于0', state)
  const call: EntryRow = {
    id: flow.nextId(state.apply),
    status: '已确认',
    pending: false,
    abnormal: false,
    调用编号: ref,
    调用装备: flow.text(input.调用装备) || flow.text(input.装备规格),
    领取规格: flow.text(input.装备规格),
    调用数量: qty,
    调用目的: flow.text(input.调用目的),
    调用单位: flow.text(input.调用单位),
    申请人: flow.text(input.申请人),
    审批人: flow.text(input.审批人) || '刘建国',
    调用日期: flow.text(input.调用日期) || new Date().toISOString().slice(0, 10),
    台账状态: '待发放',
  }
  const next: FlowState = { ...state, apply: [...state.apply, call] }
  persist(next, ['apply'])
  return { ok: true, message: `新调用「${ref}」已登记（${qty} 袋 ${flow.text(input.装备规格)}）`, state: next, data: { call } }
}

/** 只读投影：台账、可用批次、关联链、验收清单。 */
export function ledgerView(): flow.CallLedger[] {
  const state = getFlowState()
  return flow.projectCallLedger(state.apply, state.giveback, state.damage)
}

export function stockView(): flow.StockBatch[] {
  const state = getFlowState()
  return flow.stockBatches(state.giveback, state.allocation)
}

export function traceView(callRef: string): flow.CallLinkTrace {
  return flow.traceCallLinks(getFlowState(), callRef)
}

export function acceptanceChecksView(): flow.AcceptanceCheck[] {
  return flow.acceptanceChecks(getFlowState())
}
