import type { EntryRow } from '@/data/types'

export const MODULE = 'allocation'
export const ENTITY = '跨调用发放'
export const NAME = '跨调用发放'
export const OPERATION_TERM = '确认发放'
export const FIELDS = ["发放编号", "源调用编号", "源车次编号", "源签收凭据号", "目标调用编号", "目标调用装备", "装备规格", "发放数量", "发放人", "发放时间", "状态", "幂等键"]
export const REQUIRED_FIELDS = ["发放编号", "源调用编号", "目标调用编号", "发放数量"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = { "提交确认": "待确认", "确认发放": "已确认", "撤回记录": "已撤回" }

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const qty = parseInt(values["发放数量"] || "0", 10)
  if (isNaN(qty) || qty <= 0) {
    missing.push("发放数量必须大于0")
  }
  return missing
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE, entity: ENTITY, artifact: `${ENTITY}记录`,
    count: rows.length, abnormal: rows.filter((r) => r.abnormal).length,
    totalIssued: rows.reduce((sum, r) => sum + (Number(r["发放数量"]) || 0), 0),
    byStatus: Object.fromEntries(STATUS_ORDER.map((s) => [s, rows.filter((r) => r.status === s).length])),
  }
}
