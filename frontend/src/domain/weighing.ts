import type { EntryRow } from '@/data/types'

export const MODULE = 'weighing'
export const ENTITY = '过秤联'
export const NAME = '过秤联'
export const OPERATION_TERM = '提交过秤联'
export const FIELDS = ["过秤联号", "车次编号", "调用编号", "装备规格", "过秤原数", "过秤重量", "提交设备", "提交时间", "重送次数", "幂等键"]
export const REQUIRED_FIELDS = ["过秤联号", "车次编号", "调用编号", "过秤原数"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = { "提交确认": "待确认", "提交过秤联": "已确认", "撤回记录": "已撤回" }

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const original = parseInt(values["过秤原数"] || "0", 10)
  if (isNaN(original) || original <= 0) {
    missing.push("过秤原数必须大于0")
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
    totalOriginal: rows.reduce((sum, r) => sum + (Number(r["过秤原数"]) || 0), 0),
    resendCount: rows.reduce((sum, r) => sum + (Number(r["重送次数"]) || 0), 0),
    byStatus: Object.fromEntries(STATUS_ORDER.map((s) => [s, rows.filter((r) => r.status === s).length])),
  }
}
