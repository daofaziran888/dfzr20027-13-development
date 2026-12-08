/**
 * 过秤联结归还核销 —— 50 袋两车验收情景的完整不变量测试。
 * 直接驱动 domain 纯函数与 api/return-service 持久化动作。
 */
import { describe, expect, it } from 'vitest'

import * as flow from '../src/domain/return-flow'
import * as svc from '../src/api/return-service'
import { listRows } from '../src/data/local-store'
import type { FlowState } from '../src/domain/return-flow'

const REF = flow.SCENARIO_CALL_REF // AP-20260821-50，调用 50 袋
const NEW = flow.SCENARIO_NEW_CALL_REF // AP-20260822-51，另一笔调用
const SPEC = flow.SCENARIO_SPEC // 50kg编织袋
const CAR1 = flow.SCENARIO_CAR1
const CAR2 = flow.SCENARIO_CAR2
const SLIP2 = flow.SCENARIO_SLIP2
const R1 = flow.SCENARIO_RECEIPT1
const R2 = flow.SCENARIO_RECEIPT2

function freshState(): FlowState {
  return flow.buildScenarioRows()
}

function trip(state: FlowState, no: string) {
  return state.giveback.find((row) => flow.text(row['车次编号']) === no)!
}

describe('验收情景：50袋两车过秤归还核销', () => {
  it('初始态：第一车20袋已入库；第二车26袋凭据已签、4袋待复秤且台账不能先结清', () => {
    const s = freshState()

    const car1 = trip(s, CAR1)
    expect(flow.num(car1['已入库数量'])).toBe(20)
    expect(flow.text(car1['装备规格'])).toBe(SPEC)

    const car2 = trip(s, CAR2)
    expect(flow.num(car2['过秤原数'])).toBe(30) // 过秤原数保留
    expect(flow.num(car2['实收数量'])).toBe(26)
    expect(flow.num(car2['待复秤数量'])).toBe(4)
    expect(flow.text(car2['实物接收确认'])).toBe('否')

    const receipt2 = s.receipt.find((r) => flow.text(r['凭据编号']) === R2)!
    expect(flow.text(receipt2['凭据状态'])).toBe('已签')
    expect(flow.num(receipt2['实收数量'])).toBe(26)

    const ledger = flow.ledgerForCall(s.apply, s.giveback, s.damage, REF)!
    expect(ledger.调用数量).toBe(50)
    expect(ledger.签收数量).toBe(46) // 第一车20 + 第二车26
    expect(ledger.待核数量).toBe(4)
    expect(ledger.已核对结清数量).toBe(20) // 仅第一车完成实物接收核对
    expect(ledger.未结数量).toBe(30)
    expect(ledger.可结清).toBe(false)

    // 旧调用不能把未确认的 4 袋先结清
    const blocked = flow.settleCall(s.apply, s.giveback, s.damage, REF)
    expect(blocked.ok).toBe(false)
    expect(blocked.message).toContain('4')
  })

  it('先在归还登记确认实物接收：26袋纳入可用料，重复确认不重复入库', () => {
    let s = freshState()
    const result = flow.confirmPhysicalReceipt(s.receipt, s.giveback, { 车次编号: CAR2, 接收人: '王强' })
    expect(result.ok).toBe(true)
    s = { ...s, receipt: result.data!.receipts, giveback: result.data!.trips }

    expect(flow.num(trip(s, CAR2)['已入库数量'])).toBe(26)
    expect(flow.text(trip(s, CAR2)['核销状态'])).toBe(flow.TRIP_STATUS.实物已接收)

    const again = flow.confirmPhysicalReceipt(s.receipt, s.giveback, { 车次编号: CAR2 })
    expect(again.ok).toBe(true)
    expect(again.duplicate).toBe(true)
    s = { ...s, receipt: again.data!.receipts, giveback: again.data!.trips }
    expect(flow.num(trip(s, CAR2)['已入库数量'])).toBe(26) // 绝对值回写，不翻倍

    const ledger = flow.ledgerForCall(s.apply, s.giveback, s.damage, REF)!
    expect(ledger.已核对结清数量).toBe(46)
    expect(ledger.待核数量).toBe(4)
    expect(ledger.未结数量).toBe(4)
    expect(ledger.可结清).toBe(false) // 4袋仍在复秤，调用仍不能结清

    // 只有签收且确认入库的批次形成可用料
    const batches = flow.stockBatches(s.giveback, s.allocation)
    const b2 = batches.find((b) => b.签收凭据号 === R2)!
    expect(b2.已入库数量).toBe(26)
    expect(b2.可用数量).toBe(26)
  })

  it('仓库凭26袋签认为另一笔调用发放，并可追溯新旧调用关联；超额/重复发放被拦', () => {
    let s = freshState()
    const confirmed = flow.confirmPhysicalReceipt(s.receipt, s.giveback, { 车次编号: CAR2 })
    s = { ...s, receipt: confirmed.data!.receipts, giveback: confirmed.data!.trips }

    const issue = flow.issueToAnotherCall(s.apply, s.giveback, s.allocation, {
      源签收凭据号: R2,
      目标调用编号: NEW,
      发放数量: 26,
      发放人: '王强',
    })
    expect(issue.ok).toBe(true)
    s = { ...s, allocation: issue.allocations, giveback: issue.trips }

    const allocation = issue.data!.allocation
    expect(flow.text(allocation['源调用编号'])).toBe(REF)
    expect(flow.text(allocation['源车次编号'])).toBe(CAR2)
    expect(flow.text(allocation['目标调用编号'])).toBe(NEW)
    expect(flow.num(allocation['发放数量'])).toBe(26)
    expect(flow.text(allocation['装备规格'])).toBe(SPEC)
    expect(flow.num(trip(s, CAR2)['已分配数量'])).toBe(26)

    // 新调用视角能查到旧调用链
    const traceNew = flow.traceCallLinks(s, NEW)
    expect(traceNew.chains).toHaveLength(1)
    expect(traceNew.chains[0]).toMatchObject({
      旧调用编号: REF,
      车次编号: CAR2,
      签收凭据号: R2,
      新调用编号: NEW,
      发放数量: 26,
    })
    expect(traceNew.关联调用).toContain(REF)

    // 旧调用视角同样能查到流出链
    const traceOld = flow.traceCallLinks(s, REF)
    expect(traceOld.chains.some((c) => c.新调用编号 === NEW)).toBe(true)

    // 26袋已全部分配，再发 1 袋（含试图动用未确认件）必须拒绝
    const over = flow.issueToAnotherCall(s.apply, s.giveback, s.allocation, {
      源签收凭据号: R2,
      目标调用编号: NEW,
      发放数量: 1,
    })
    expect(over.ok).toBe(false)
    expect(over.message).toContain('可用')

    // 同一发放幂等键重复提交只算一次
    const dup = flow.issueToAnotherCall(s.apply, s.giveback, s.allocation, {
      源签收凭据号: R2,
      目标调用编号: NEW,
      发放数量: 26,
      幂等键: flow.allocationKey(R2, NEW, 26),
    })
    expect(dup.duplicate).toBe(true)
    expect(s.allocation).toHaveLength(1)
  })

  it('第二车手机重启重送过秤联：重复只计一次实物，过秤原数与凭据不重复', () => {
    let s = freshState()
    const resend = flow.ingestWeighingSlip(s.weighing, s.giveback, {
      过秤联号: SLIP2,
      车次编号: CAR2,
      调用编号: REF,
      装备规格: SPEC,
      过秤原数: 30,
      幂等键: flow.slipKey(SLIP2, CAR2),
    })
    expect(resend.ok).toBe(true)
    expect(resend.duplicate).toBe(true)
    s = { ...s, weighing: resend.slips }

    const slip2Rows = s.weighing.filter((w) => flow.text(w['过秤联号']) === SLIP2)
    expect(slip2Rows).toHaveLength(1)
    expect(flow.num(slip2Rows[0]['重送次数'])).toBe(1)
    expect(s.receipt.filter((r) => flow.text(r['车次编号']) === CAR2)).toHaveLength(1)
    expect(flow.num(trip(s, CAR2)['过秤原数'])).toBe(30)
    expect(flow.num(trip(s, CAR2)['实收数量'])).toBe(26)
  })

  it('复秤认定4袋损耗后，缺损登记只为该车补一次4袋，重送/重复补登不产生第二条', () => {
    let s = freshState()

    const rw = flow.recordReweighResult(s.reweigh, s.giveback, {
      车次编号: CAR2,
      认定损耗数量: 4,
      核对人: '王强',
      核对时间: '2026-08-22 09:00',
    })
    expect(rw.ok).toBe(true)
    expect(rw.duplicate).toBeFalsy()
    s = { ...s, reweigh: rw.reweighs, giveback: rw.trips }
    expect(flow.num(trip(s, CAR2)['复秤认定损耗'])).toBe(4)
    expect(flow.num(trip(s, CAR2)['待复秤数量'])).toBe(0)
    expect(flow.text(trip(s, CAR2)['核销状态'])).toBe(flow.TRIP_STATUS.复秤完成)

    // 同一复秤结论重复录入幂等
    const rwAgain = flow.recordReweighResult(s.reweigh, s.giveback, {
      车次编号: CAR2,
      认定损耗数量: 4,
      核对人: '王强',
    })
    expect(rwAgain.duplicate).toBe(true)
    expect(s.reweigh).toHaveLength(1)

    // 手机再次重送过秤联（重启场景）不影响复秤/缺损
    const resend = flow.ingestWeighingSlip(s.weighing, s.giveback, {
      过秤联号: SLIP2,
      车次编号: CAR2,
      调用编号: REF,
      装备规格: SPEC,
      过秤原数: 30,
      幂等键: flow.slipKey(SLIP2, CAR2),
    })
    expect(resend.duplicate).toBe(true)
    s = { ...s, weighing: resend.slips }

    const loss1 = flow.registerVehicleLossDamage(s.apply, s.damage, s.giveback, { 车次编号: CAR2 })
    expect(loss1.ok).toBe(true)
    s = { ...s, damage: loss1.damageRows, giveback: loss1.trips }
    const damage = loss1.data!.damage
    expect(flow.num(damage['缺损数量'])).toBe(4)
    expect(flow.text(damage['关联车次编号'])).toBe(CAR2)
    expect(flow.text(damage['关联调用编号'])).toBe(REF)
    expect(flow.text(damage['装备规格'])).toBe(SPEC)
    expect(flow.text(damage['核对依据'])).toBe(flow.LOSS_SOURCE_REWEIGH)

    // 重复补登（含重送驱动）只返回既有单据
    const loss2 = flow.registerVehicleLossDamage(s.apply, s.damage, s.giveback, { 车次编号: CAR2 })
    expect(loss2.ok).toBe(true)
    expect(loss2.duplicate).toBe(true)
    s = { ...s, damage: loss2.damageRows, giveback: loss2.trips }

    const car2Damage = s.damage.filter(
      (d) => flow.text(d['关联车次编号']) === CAR2 && flow.text(d['核对依据']) === flow.LOSS_SOURCE_REWEIGH,
    )
    expect(car2Damage).toHaveLength(1)
    expect(car2Damage.reduce((sum, d) => sum + flow.num(d['缺损数量']), 0)).toBe(4)
  })

  it('损耗更正引用实际车次与领取规格：规格不符拒绝，且不借用同调用另一车富余冲销', () => {
    // 规格不一致必须报错
    const s = freshState()
    const wrongSpecApply = s.apply.map((a) =>
      flow.text(a['调用编号']) === REF ? { ...a, 领取规格: '25kg编织袋' } : a,
    )
    const rw = flow.recordReweighResult(s.reweigh, s.giveback, {
      车次编号: CAR2,
      认定损耗数量: 4,
      核对人: '王强',
    })
    let s2: FlowState = { ...s, reweigh: rw.reweighs, giveback: rw.trips }
    const bad = flow.registerVehicleLossDamage(wrongSpecApply, s2.damage, s2.giveback, { 车次编号: CAR2 })
    expect(bad.ok).toBe(false)
    expect(bad.message).toContain('规格')

    // 同调用下第一车有富余件数，也不能用来冲销第二车的 4 袋损耗
    const offsetState: FlowState = {
      apply: [
        { id: 1, status: '已确认', pending: false, abnormal: false, 调用编号: 'C-OFF', 调用装备: SPEC, 领取规格: SPEC, 调用数量: 40 },
      ],
      giveback: [
        {
          id: 1, status: '已确认', pending: false, abnormal: false, 调用编号: 'C-OFF', 车次编号: 'CAR-A',
          装备规格: SPEC, 过秤原数: 20, 签收凭据号: 'QS-A', 实收数量: 24, 待复秤数量: 0,
          复秤认定损耗: 0, 已入库数量: 24, 实物接收确认: '是', 核销状态: flow.TRIP_STATUS.已结清,
        },
        {
          id: 2, status: '待确认', pending: true, abnormal: true, 调用编号: 'C-OFF', 车次编号: 'CAR-B',
          装备规格: SPEC, 过秤原数: 20, 签收凭据号: 'QS-B', 实收数量: 16, 待复秤数量: 4,
          复秤认定损耗: 4, 已入库数量: 16, 实物接收确认: '是', 核销状态: flow.TRIP_STATUS.复秤完成,
        },
      ],
      weighing: [],
      receipt: [],
      reweigh: [],
      damage: [],
      allocation: [],
    }
    const loss = flow.registerVehicleLossDamage(offsetState.apply, offsetState.damage, offsetState.giveback, {
      车次编号: 'CAR-B',
    })
    expect(loss.ok).toBe(true)
    expect(flow.num(loss.data!.damage['缺损数量'])).toBe(4) // 仍是本车实际争议的 4 袋
    expect(flow.text(loss.data!.damage['关联车次编号'])).toBe('CAR-B')
    expect(loss.damageRows.filter((d) => flow.text(d['关联车次编号']) === 'CAR-A')).toHaveLength(0)

    // 台账按来源车次分别归集，不跨车净额冲销
    const ledger = flow.ledgerForCall(offsetState.apply, offsetState.giveback, loss.damageRows, 'C-OFF')!
    const lineB = ledger.车次.find((l) => l.车次编号 === 'CAR-B')!
    expect(lineB.签收实收).toBe(16)
    expect(lineB.认定损耗).toBe(4)
    expect(lineB.可结清数量).toBe(20)
    expect(lineB.未结数量).toBe(0)
  })

  it('台账只归集来源调用编号对得上的车次', () => {
    const s: FlowState = {
      apply: [
        { id: 1, status: '已确认', pending: false, abnormal: false, 调用编号: 'CALL-A', 调用装备: SPEC, 领取规格: SPEC, 调用数量: 10 },
        { id: 2, status: '已确认', pending: false, abnormal: false, 调用编号: 'CALL-B', 调用装备: SPEC, 领取规格: SPEC, 调用数量: 10 },
      ],
      giveback: [
        {
          id: 1, status: '已确认', pending: false, abnormal: false, 调用编号: 'CALL-B', 车次编号: 'TB',
          装备规格: SPEC, 过秤原数: 10, 签收凭据号: 'QB', 实收数量: 10, 待复秤数量: 0,
          复秤认定损耗: 0, 已入库数量: 10, 实物接收确认: '是', 核销状态: flow.TRIP_STATUS.已结清,
        },
      ],
      weighing: [], receipt: [], reweigh: [], damage: [], allocation: [],
    }
    const ledgers = flow.projectCallLedger(s.apply, s.giveback, s.damage)
    // 没有来源车次的调用不进入归还核销台账
    expect(ledgers.find((l) => l.调用编号 === 'CALL-A')).toBeUndefined()
    const b = ledgers.find((l) => l.调用编号 === 'CALL-B')!
    expect(b.车次).toHaveLength(1)
    expect(b.已核对结清数量).toBe(10)
  })

  it('全流程走完：回写后 AP-50 50袋按匹配车次结清，第一车规格不变，验收清单全通过', () => {
    let s = freshState()

    // 1) 归还登记确认第二车实物接收
    const confirmed = flow.confirmPhysicalReceipt(s.receipt, s.giveback, { 车次编号: CAR2 })
    s = { ...s, receipt: confirmed.data!.receipts, giveback: confirmed.data!.trips }

    // 2) 26袋发放给新调用并建立关联
    const issue = flow.issueToAnotherCall(s.apply, s.giveback, s.allocation, {
      源签收凭据号: R2, 目标调用编号: NEW, 发放数量: 26,
    })
    s = { ...s, allocation: issue.allocations, giveback: issue.trips }

    // 3) 手机重启重送过秤联（幂等）
    const resend = flow.ingestWeighingSlip(s.weighing, s.giveback, {
      过秤联号: SLIP2, 车次编号: CAR2, 调用编号: REF, 装备规格: SPEC, 过秤原数: 30,
      幂等键: flow.slipKey(SLIP2, CAR2),
    })
    s = { ...s, weighing: resend.slips }

    // 4) 复秤认定 4 袋损耗
    const rw = flow.recordReweighResult(s.reweigh, s.giveback, { 车次编号: CAR2, 认定损耗数量: 4, 核对人: '王强' })
    s = { ...s, reweigh: rw.reweighs, giveback: rw.trips }

    // 5) 缺损补登一次 4 袋
    const loss = flow.registerVehicleLossDamage(s.apply, s.damage, s.giveback, { 车次编号: CAR2 })
    s = { ...s, damage: loss.damageRows, giveback: loss.trips }

    // 6) 回写台账
    const wb = flow.writebackLedger(s.apply, s.giveback, s.damage)
    s = { ...s, apply: wb.applyRows, giveback: wb.trips }
    const ledgerBeforeSettle = flow.ledgerForCall(s.apply, s.giveback, s.damage, REF)!
    expect(ledgerBeforeSettle.已核对结清数量).toBe(50) // 46 签收好件 + 4 登记损耗
    expect(ledgerBeforeSettle.待核数量).toBe(0)
    expect(ledgerBeforeSettle.可结清).toBe(true)

    // 7) 办结旧调用
    const settle = flow.settleCall(s.apply, s.giveback, s.damage, REF)
    expect(settle.ok).toBe(true)
    s = { ...s, apply: settle.data!.applyRows, giveback: settle.data!.trips }
    expect(flow.text(s.apply.find((a) => flow.text(a['调用编号']) === REF)?.['台账状态'])).toBe('已结清')

    // 第一车记录保持原规格与原数量
    const car1After = trip(s, CAR1)
    expect(flow.text(car1After['装备规格'])).toBe(SPEC)
    expect(flow.num(car1After['已入库数量'])).toBe(20)
    expect(flow.num(car1After['实收数量'])).toBe(20)

    // 验收核对清单全部通过
    const checks = flow.acceptanceChecks(s)
    const failed = checks.filter((c) => !c.pass)
    expect(failed.map((c) => `${c.id}:${c.detail}`)).toEqual([])
    expect(checks.length).toBeGreaterThanOrEqual(10)
  })
})

describe('本地服务层：动作落盘与幂等串联', () => {
  it('通过 return-service 走完整情景后，存储中的过秤重送次数与缺损单均唯一', () => {
    svc.loadAcceptanceScenario()

    expect(svc.confirmPhysicalReceipt({ 车次编号: CAR2 }).ok).toBe(true)
    expect(
      svc.issueToAnotherCall({ 源签收凭据号: R2, 目标调用编号: NEW, 发放数量: 26 }).ok,
    ).toBe(true)
    expect(svc.resendWeighingSlip(SLIP2).duplicate).toBe(true)
    expect(
      svc.recordReweigh({ 车次编号: CAR2, 认定损耗数量: 4, 核对人: '王强' }).ok,
    ).toBe(true)

    const loss1 = svc.registerVehicleLoss(CAR2)
    expect(loss1.ok).toBe(true)
    const loss2 = svc.registerVehicleLoss(CAR2)
    expect(loss2.duplicate).toBe(true)

    expect(svc.syncLedger().ok).toBe(true)
    const settle = svc.settleCall(REF)
    expect(settle.ok).toBe(true)

    const weighingRows = listRows('weighing')
    const slip2 = weighingRows.find((r) => flow.text(r['过秤联号']) === SLIP2)!
    expect(flow.num(slip2['重送次数'])).toBe(1)
    expect(weighingRows.filter((r) => flow.text(r['过秤联号']) === SLIP2)).toHaveLength(1)

    const damageRows = listRows('damage')
    const car2Loss = damageRows.filter(
      (d) => flow.text(d['关联车次编号']) === CAR2 && flow.text(d['核对依据']) === flow.LOSS_SOURCE_REWEIGH,
    )
    expect(car2Loss).toHaveLength(1)
    expect(flow.num(car2Loss[0]['缺损数量'])).toBe(4)

    const checks = svc.acceptanceChecksView()
    expect(checks.every((c) => c.pass)).toBe(true)
  })

  it('重置情景后回到第二车26签/4待复秤的初始交接态', () => {
    svc.loadAcceptanceScenario()
    const state = svc.getFlowState()
    const car2 = state.giveback.find((r) => flow.text(r['车次编号']) === CAR2)!
    expect(flow.num(car2['实收数量'])).toBe(26)
    expect(flow.num(car2['待复秤数量'])).toBe(4)
    expect(flow.text(car2['实物接收确认'])).toBe('否')
    expect(flow.text(state.apply.find((a) => flow.text(a['调用编号']) === REF)?.['台账状态'])).toBe('未回写')
  })
})

describe('一键验收编排与别名入口', () => {
  it('runAcceptanceWalkthrough 按规定顺序走完全程，事件全部成功且验收清单全通过', () => {
    const result = flow.runAcceptanceWalkthrough()
    expect(result.events.map((e) => e.step)).toEqual([
      'confirm-physical-receipt',
      'issue-to-new-call',
      'resend-weighing-slip',
      'record-reweigh',
      'register-loss-damage',
      'writeback-ledger',
      'settle-call',
    ])
    expect(result.events.every((e) => e.ok)).toBe(true)
    expect(result.events.some((e) => e.duplicate)).toBe(true) // 手机重启重送命中幂等
    const failed = result.checks.filter((c) => !c.pass)
    expect(failed.map((c) => c.id)).toEqual([])

    // 别名入口与主实现同一函数
    expect(flow.submitWeighingSlip).toBe(flow.ingestWeighingSlip)
    expect(flow.signReceiptCredential).toBe(flow.signActualReceipt)
    expect(flow.registerLossForReturnVehicle).toBe(flow.registerVehicleLossDamage)
    expect(flow.traceOldNewCallLinks).toBe(flow.traceCallLinks)
  })

  it('通过 giveback 模块命名空间也能调用新车次流程（兼容既有测试入口）', async () => {
    const giveback = await import('../src/domain/giveback')
    expect(typeof giveback.runAcceptanceWalkthrough).toBe('function')
    expect(typeof giveback.ingestWeighingSlip).toBe('function')
    expect(typeof giveback.registerVehicleLossDamage).toBe('function')
    const result = giveback.runAcceptanceWalkthrough()
    expect(result.checks.every((c) => c.pass)).toBe(true)
    // 既有流程函数保持不变
    const legacy = giveback.applyGivebackFlow(
      [{ id: 1, status: '已确认', pending: false, abnormal: false, 调用装备: '编织沙袋50kg', 调用数量: 500 }],
      [{ id: 1, status: '已确认', pending: false, abnormal: false, 调用编号: '编织沙袋50kg', 归还数量: 480, 损耗数量: 20 }],
    )
    expect(legacy[0].completed).toBe(true)
  })
})
