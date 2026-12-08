import type { EntryRow } from '@/data/types'

export const MODULE = 'receipt'
export const ENTITY = '签收凭据'
export const NAME = '签收凭据'
export const OPERATION_TERM = '确认签收凭据'
export const FIELDS = ["凭据编号", "车次编号", "过秤联号", "调用编号", "装备规格", "实收数量", "签收人", "签收时间", "凭据状态", "幂等键"]
export const REQUIRED_FIELDS = ["凭据编号", "车次编号", "实收数量", "签收人"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = { "提交确认": "待确认", "确认签收凭据": "已确认", "撤回记录": "已撤回" }

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const actual = parseInt(values["实收数量"] || "0", 10)
  if (isNaN(actual) || actual <= 0) {
    missing.push("实收数量必须大于0")
  }
  return missing
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE, entity: ENTITY, artifact: `${ENTITY}凭据`,
    count: rows.length, abnormal: rows.filter((r) => r.abnormal).length,
    totalActual: rows.reduce((sum, r) => sum + (Number(r["实收数量"]) || 0), 0),
    signed: rows.filter((r) => r["凭据状态"] === "已签").length,
    byStatus: Object.fromEntries(STATUS_ORDER.map((s) => [s, rows.filter((r) => r.status === s).length])),
  }
}
