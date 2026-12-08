import type { EntryRow } from '@/data/types'

export const MODULE = 'giveback'
export const ENTITY = '归还记录'
export const NAME = '归还登记'
export const OPERATION_TERM = "提交确认"
// 车次级过秤联结字段：在原有归还汇总字段上扩展车次、过秤原数、签收实收与复秤核销。
export const FIELDS = ["调用编号", "车次编号", "装备规格", "过秤联号", "过秤原数", "归还数量", "实收数量", "签收凭据号", "待复秤数量", "复秤认定损耗", "损耗数量", "已入库数量", "核销状态", "归还日期", "归还人", "接收人", "备注"]
export const REQUIRED_FIELDS = ["调用编号", "归还数量", "归还日期"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"提交确认": "待确认", "提交归还记录": "已确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const returned = parseInt(values["归还数量"] || "0")
  if (isNaN(returned) || returned < 0) {
    missing.push("归还数量不能为负数")
  }
  return missing
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/** 计算装备调用流程完整度：调用->归还 */
export function applyGivebackFlow(
  applyRows: EntryRow[],
  givebackRows: EntryRow[],
): { callId: string; applied: number; returned: number; lost: number; completed: boolean }[] {
  const flow: { callId: string; applied: number; returned: number; lost: number; completed: boolean }[] = []
  for (const app of applyRows) {
    if (app.status !== "已确认") continue
    const callId = String(app["调用装备"] || "")
    const related = givebackRows.filter((r) => String(r["调用编号"] || "").includes(callId) && r.status === "已确认")
    const returned = related.reduce((sum, r) => sum + (Number(r["归还数量"]) || 0), 0)
    const lost = related.reduce((sum, r) => sum + (Number(r["损耗数量"]) || 0), 0)
    const applied = Number(app["调用数量"]) || 0
    flow.push({
      callId,
      applied,
      returned,
      lost,
      completed: (returned + lost) >= applied,
    })
  }
  return flow
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE, entity: ENTITY, artifact: `${ENTITY}状态记录`,
    count: rows.length, abnormal: rows.filter((r) => r.abnormal).length,
    totalReturned: rows.reduce((sum, r) => sum + (Number(r["归还数量"]) || 0), 0),
    totalLost: rows.reduce((sum, r) => sum + (Number(r["损耗数量"]) || 0), 0),
    byStatus: Object.fromEntries(STATUS_ORDER.map((s) => [s, rows.filter((r) => r.status === s).length])),
  }
}

// 过秤联结归还核销的车次级流程核心（过秤联 / 签收凭据 / 复秤 / 台账回写 / 跨调用发放）。
export * from './return-flow'