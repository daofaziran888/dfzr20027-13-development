import type { EntryRow } from '@/data/types'

export const MODULE = 'reweigh'
export const ENTITY = '复秤记录'
export const NAME = '复秤记录'
export const OPERATION_TERM = '提交复秤结论'
export const FIELDS = ["复秤记录号", "车次编号", "调用编号", "装备规格", "待复秤数量", "复秤数量", "认定损耗数量", "复秤确认收回数量", "核对人", "核对时间", "结论", "幂等键"]
export const REQUIRED_FIELDS = ["复秤记录号", "车次编号", "认定损耗数量", "核对人"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = { "提交确认": "待确认", "提交复秤结论": "已确认", "撤回记录": "已撤回" }

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const loss = parseInt(values["认定损耗数量"] || "0", 10)
  if (isNaN(loss) || loss < 0) {
    missing.push("认定损耗数量不能为负数")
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
    totalLoss: rows.reduce((sum, r) => sum + (Number(r["认定损耗数量"]) || 0), 0),
    byStatus: Object.fromEntries(STATUS_ORDER.map((s) => [s, rows.filter((r) => r.status === s).length])),
  }
}
