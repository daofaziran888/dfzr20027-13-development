<template>
  <section class="flow-panel" data-testid="return-flow-panel" :data-module="moduleKey">
    <div class="flow-head">
      <div>
        <h3>过秤联结 · 归还核销工作台</h3>
        <p>按车次把手机过秤联、现场签收凭据与装备调用台账串起来：先在归还登记确认实物接收，再从装备调用列表继续核销未结数量。</p>
      </div>
      <div class="flow-head-actions">
        <button class="btn primary" data-testid="flow-load-scenario" type="button" @click="loadScenario">
          载入/重置 50 袋验收情景
        </button>
        <button class="btn" data-testid="flow-refresh" type="button" @click="refresh">刷新</button>
      </div>
    </div>

    <div v-if="notice" class="flow-notice" :class="notice.ok ? 'ok' : 'err'" data-testid="flow-notice">
      {{ notice.text }}
    </div>

    <ol class="step-bar" data-testid="flow-steps">
      <li
        v-for="(step, index) in steps"
        :key="step.id"
        class="step-item"
        :class="{ done: step.done, current: !step.done && index === firstUndone }"
      >
        <button class="step-btn" type="button" :data-testid="`step-${step.id}`" @click="step.action">
          <span class="step-no">{{ step.done ? '✓' : index + 1 }}</span>
          <span class="step-label">{{ step.label }}</span>
        </button>
      </li>
    </ol>

    <div class="check-grid">
      <div class="flow-card">
        <h4>验收核对（实时不变量）</h4>
        <ul class="check-list">
          <li
            v-for="check in checks"
            :key="check.id"
            class="check-item"
            :class="check.pass ? 'pass' : 'fail'"
            :data-testid="`accept-check-${check.id}`"
            :data-pass="String(check.pass)"
          >
            <span class="check-mark">{{ check.pass ? '通过' : '待办' }}</span>
            <div class="check-body">
              <strong>{{ check.label }}</strong>
              <small>{{ check.detail }}</small>
            </div>
          </li>
        </ul>
      </div>

      <div class="flow-card">
        <h4>新旧调用关联追溯</h4>
        <label class="trace-pick">
          <span>选择调用编号</span>
          <select v-model="traceRef" data-testid="trace-call">
            <option v-for="call in callOptions" :key="String(call.id)" :value="text(call['调用编号'])">
              {{ text(call['调用编号']) }} — {{ text(call['调用装备']) }}
            </option>
          </select>
        </label>
        <div v-if="trace" class="trace-result" data-testid="trace-result" :data-direction="trace.方向">
          <p class="trace-dir">追溯方向：{{ trace.方向 }}（关联 {{ trace.关联调用.length }} 笔）</p>
          <p v-if="!trace.chains.length" class="muted">该调用还没有跨调用发放关联。</p>
          <div v-for="(chain, index) in trace.chains" :key="index" class="chain" data-testid="chain-link">
            <span class="chain-node old">
              <strong>{{ chain.旧调用编号 }}</strong>
              <small>{{ chain.旧调用装备 }}</small>
            </span>
            <span class="chain-arrow">
              车次 {{ chain.车次编号 }}<br />
              凭据 {{ chain.签收凭据号 }}<br />
              {{ chain.发放编号 }} · {{ chain.发放数量 }} 袋 · {{ chain.装备规格 }}
            </span>
            <span class="chain-node new">
              <strong>{{ chain.新调用编号 }}</strong>
              <small>{{ chain.新调用装备 }}</small>
            </span>
          </div>
        </div>
      </div>
    </div>

    <div class="flow-card">
      <h4>归还车次台账（过秤联 → 签收凭据 → 实物接收 → 复秤核销 → 回写）</h4>
      <div class="table-scroll">
        <table class="data-table flow-table">
          <thead>
            <tr>
              <th>车次</th>
              <th>来源调用</th>
              <th>规格</th>
              <th>过秤原数</th>
              <th>签收实收</th>
              <th>待复秤</th>
              <th>认定损耗</th>
              <th>已入库</th>
              <th>已分配</th>
              <th>核销状态</th>
              <th>签收凭据</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="trip in trips"
              :key="String(trip.id)"
              :data-testid="`trip-row-${text(trip['车次编号'])}`"
              :data-status="text(trip['核销状态'])"
            >
              <td>{{ text(trip['车次编号']) }}<br /><small class="muted">{{ text(trip['车牌号']) }}</small></td>
              <td>{{ text(trip['调用编号']) }}</td>
              <td>{{ text(trip['装备规格']) }}</td>
              <td class="num">{{ num(trip['过秤原数']) }}</td>
              <td class="num">{{ num(trip['实收数量']) }}</td>
              <td class="num" :class="{ warn: num(trip['待复秤数量']) > 0 }">{{ num(trip['待复秤数量']) }}</td>
              <td class="num" :class="{ danger: num(trip['复秤认定损耗']) > 0 }">{{ num(trip['复秤认定损耗']) }}</td>
              <td class="num">{{ num(trip['已入库数量']) }}</td>
              <td class="num">{{ num(trip['已分配数量']) }}</td>
              <td><span class="badge" :class="badgeClass(text(trip['核销状态']))">{{ text(trip['核销状态']) }}</span></td>
              <td>
                <button class="link" type="button" :data-testid="`view-receipt-${text(trip['车次编号'])}`" @click="openDetail(trip)">
                  {{ text(trip['签收凭据号']) || '—' }}
                </button>
              </td>
              <td class="row-actions flow-actions">
                <button
                  v-if="text(trip['实物接收确认']) !== '是'"
                  class="link"
                  type="button"
                  :data-testid="`confirm-receipt-${text(trip['车次编号'])}`"
                  @click="doConfirm(trip)"
                >
                  确认实物接收
                </button>
                <button
                  v-if="num(trip['待复秤数量']) > 0 || text(trip['核销状态']) === flow.TRIP_STATUS.待核"
                  class="link"
                  type="button"
                  :data-testid="`open-reweigh-${text(trip['车次编号'])}`"
                  @click="openReweigh(trip)"
                >
                  录入复秤结果
                </button>
                <button
                  v-if="num(trip['复秤认定损耗']) > 0"
                  class="link"
                  type="button"
                  :data-testid="`register-loss-${text(trip['车次编号'])}`"
                  @click="doRegisterLoss(trip)"
                >
                  补登本车损耗
                </button>
                <button
                  class="link"
                  type="button"
                  :data-testid="`reopen-reweigh-${text(trip['车次编号'])}`"
                  @click="doReopen(trip)"
                >
                  退回复秤
                </button>
              </td>
            </tr>
            <tr v-if="!trips.length">
              <td colspan="12" class="empty-state">暂无车次级归还记录，可先提交手机过秤联</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="flow-card">
      <h4>装备调用台账回写（只有来源车次对得上的数量能结清）</h4>
      <div class="flow-actions-bar">
        <button class="btn primary" type="button" data-testid="sync-ledger" @click="doSync">
          回写核销结果到调用台账
        </button>
        <span class="muted">回写后调用列表/财务页数字与车次级核对一致；仍在复秤的件数保留为未结。</span>
      </div>
      <div class="table-scroll">
        <table class="data-table flow-table">
          <thead>
            <tr>
              <th>调用编号</th>
              <th>装备 / 领取规格</th>
              <th>调用数</th>
              <th>签收实收</th>
              <th>已核对可结</th>
              <th>待核</th>
              <th>登记损耗</th>
              <th>未结</th>
              <th>台账状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="ledger in ledgers"
              :key="ledger.调用编号"
              :data-testid="`ledger-row-${ledger.调用编号}`"
              :data-closable="String(ledger.可结清)"
            >
              <td>{{ ledger.调用编号 }}</td>
              <td>{{ ledger.调用装备 }}<br /><small class="muted">{{ ledger.装备规格 }}</small></td>
              <td class="num">{{ ledger.调用数量 }}</td>
              <td class="num">{{ ledger.签收数量 }}</td>
              <td class="num strong">{{ ledger.已核对结清数量 }}</td>
              <td class="num" :class="{ warn: ledger.待核数量 > 0 }">{{ ledger.待核数量 }}</td>
              <td class="num" :class="{ danger: ledger.损耗登记数量 > 0 }">{{ ledger.损耗登记数量 }}</td>
              <td class="num" :class="{ warn: ledger.未结数量 > 0 }">{{ ledger.未结数量 }}</td>
              <td>
                <span class="badge" :class="ledger.已结清 ? 'ok' : ledger.可结清 ? 'info' : 'warn'">
                  {{ ledger.已结清 ? '已结清' : ledger.可结清 ? '可结清待办结' : '核销中' }}
                </span>
              </td>
              <td class="row-actions">
                <button
                  class="link"
                  type="button"
                  :data-testid="`settle-call-${ledger.调用编号}`"
                  :disabled="!ledger.可结清"
                  @click="doSettle(ledger.调用编号)"
                >
                  结清调用
                </button>
              </td>
            </tr>
            <tr v-if="!ledgers.length">
              <td colspan="10" class="empty-state">暂无带调用编号的车次级台账</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="flow-grid two">
      <div class="flow-card">
        <h4>手机过秤联（重送幂等，过秤原数保留）</h4>
        <div class="table-scroll">
          <table class="data-table flow-table compact">
            <thead>
              <tr><th>过秤联号</th><th>车次</th><th>过秤原数</th><th>重送次数</th><th>操作</th></tr>
            </thead>
            <tbody>
              <tr v-for="slip in slips" :key="String(slip.id)" :data-testid="`slip-row-${text(slip['过秤联号'])}`">
                <td>{{ text(slip['过秤联号']) }}</td>
                <td>{{ text(slip['车次编号']) }}</td>
                <td class="num">{{ num(slip['过秤原数']) }}</td>
                <td class="num">{{ num(slip['重送次数']) }}</td>
                <td>
                  <button class="link" type="button" :data-testid="`resend-slip-${text(slip['过秤联号'])}`" @click="doResend(slip)">
                    重送过秤联
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="flow-card">
        <h4>独立签收凭据（按凭据号独立可查）</h4>
        <div class="table-scroll">
          <table class="data-table flow-table compact">
            <thead>
              <tr><th>凭据编号</th><th>车次</th><th>实收</th><th>签收人</th><th>状态</th></tr>
            </thead>
            <tbody>
              <tr v-for="receipt in receipts" :key="String(receipt.id)" :data-testid="`receipt-row-${text(receipt['凭据编号'])}`">
                <td>{{ text(receipt['凭据编号']) }}</td>
                <td>{{ text(receipt['车次编号']) }}</td>
                <td class="num strong">{{ num(receipt['实收数量']) }}</td>
                <td>{{ text(receipt['签收人']) }}</td>
                <td><span class="badge ok">{{ text(receipt['凭据状态']) }}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="flow-card">
      <h4>凭已签实收实物为另一笔调用发放（仓库可继续发料）</h4>
      <div class="issue-form">
        <label class="issue-field">
          <span>来源签收凭据 / 批次</span>
          <select v-model="issueSource" data-testid="issue-source">
            <option value="">自动选择可用批次</option>
            <option v-for="batch in batches" :key="batch.签收凭据号" :value="batch.签收凭据号">
              {{ batch.签收凭据号 }}（{{ batch.车次编号 }}｜已入库 {{ batch.已入库数量 }}｜可用 {{ batch.可用数量 }}）
            </option>
          </select>
        </label>
        <label class="issue-field">
          <span>目标调用（新旧关联）</span>
          <select v-model="issueTarget" data-testid="issue-target">
            <option value="" disabled>选择另一笔调用</option>
            <option v-for="call in callOptions" :key="String(call.id)" :value="text(call['调用编号'])">
              {{ text(call['调用编号']) }} — {{ text(call['调用装备']) }}（{{ num(call['调用数量']) }} 袋）
            </option>
          </select>
        </label>
        <label class="issue-field narrow">
          <span>发放数量</span>
          <input v-model.number="issueQty" type="number" min="1" data-testid="issue-qty" />
        </label>
        <label class="issue-field narrow">
          <span>发放人</span>
          <input v-model="issuePerson" data-testid="issue-person" />
        </label>
        <button class="btn primary issue-submit-btn" type="button" data-testid="issue-submit" @click="doIssue">
          发放已收实物
        </button>
        <button class="btn ghost" type="button" data-testid="new-call-toggle" @click="showNewCall = !showNewCall">
          {{ showNewCall ? '收起新调用登记' : '登记一笔新调用' }}
        </button>
      </div>

      <div v-if="showNewCall" class="new-call-form" data-testid="new-call-form">
        <label class="issue-field"><span>新调用编号</span><input v-model="newCallRef" data-testid="new-call-ref" placeholder="AP-20260822-52" /></label>
        <label class="issue-field"><span>领取规格</span><input v-model="newCallSpec" data-testid="new-call-spec" :placeholder="flow.SCENARIO_SPEC" /></label>
        <label class="issue-field narrow"><span>调用数量</span><input v-model.number="newCallQty" type="number" min="1" data-testid="new-call-qty" /></label>
        <label class="issue-field"><span>装备名称</span><input v-model="newCallEquip" data-testid="new-call-equip" placeholder="50kg编织袋" /></label>
        <button class="btn" type="button" data-testid="new-call-submit" @click="doCreateCall">登记新调用</button>
      </div>

      <div v-if="allocations.length" class="table-scroll">
        <table class="data-table flow-table compact">
          <thead>
            <tr><th>发放单</th><th>旧调用</th><th>车次</th><th>签收凭据</th><th>新调用</th><th>规格</th><th>数量</th><th>发放时间</th></tr>
          </thead>
          <tbody>
            <tr v-for="allocation in allocations" :key="String(allocation.id)" :data-testid="`allocation-row-${text(allocation['发放编号'])}`">
              <td>{{ text(allocation['发放编号']) }}</td>
              <td>{{ text(allocation['源调用编号']) }}</td>
              <td>{{ text(allocation['源车次编号']) }}</td>
              <td>{{ text(allocation['源签收凭据号']) }}</td>
              <td>{{ text(allocation['目标调用编号']) }}</td>
              <td>{{ text(allocation['装备规格']) }}</td>
              <td class="num strong">{{ num(allocation['发放数量']) }}</td>
              <td>{{ text(allocation['发放时间']) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="flow-card">
      <h4>缺损登记联动（复秤认定损耗按实际车次 + 领取规格单独补单，只补一次）</h4>
      <div class="table-scroll">
        <table class="data-table flow-table compact">
          <thead>
            <tr><th>缺损记录</th><th>装备 / 规格</th><th>缺损数量</th><th>关联调用</th><th>关联车次</th><th>核对依据</th><th>缺损原因</th><th>状态</th></tr>
          </thead>
          <tbody>
            <tr v-for="damage in lossRows" :key="String(damage.id)" :data-testid="`loss-row-${damage.id}`">
              <td>#{{ damage.id }}</td>
              <td>{{ text(damage['装备类型']) }}<br /><small class="muted">{{ text(damage['装备规格']) || '—' }}</small></td>
              <td class="num danger strong">{{ num(damage['缺损数量']) }}</td>
              <td>{{ text(damage['关联调用编号']) || '—' }}</td>
              <td>{{ text(damage['关联车次编号']) || '—' }}</td>
              <td>{{ text(damage['核对依据']) || '手工登记' }}</td>
              <td class="reason-cell">{{ text(damage['缺损原因']) }}</td>
              <td>{{ text(damage.status) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-if="reweighTrip" class="modal-backdrop" data-testid="reweigh-modal" @click.self="reweighTrip = null">
      <form class="modal" @submit.prevent="submitReweigh">
        <h3>录入复秤结果 — {{ text(reweighTrip['车次编号']) }}</h3>
        <p class="muted">
          过秤原数 {{ num(reweighTrip['过秤原数']) }} 袋；签收实收 {{ num(reweighTrip['实收数量']) }} 袋；
          当前待复秤 {{ num(reweighTrip['待复秤数量']) }} 袋。
        </p>
        <label class="create-field">
          <span>认定损耗数量（袋，不得超过待复秤件数）</span>
          <input v-model.number="reweighLoss" type="number" min="0" :max="num(reweighTrip['待复秤数量']) || undefined" data-testid="reweigh-loss" required />
        </label>
        <label class="create-field">
          <span>复秤核对人</span>
          <input v-model="reweighChecker" data-testid="reweigh-checker" required />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="reweighTrip = null">取消</button>
          <button class="btn primary" type="submit" data-testid="submit-reweigh">提交复秤结论</button>
        </div>
      </form>
    </div>

    <div v-if="detailTrip" class="modal-backdrop" data-testid="receipt-detail-modal" @click.self="detailTrip = null">
      <div class="modal">
        <h3>原签收联 / 过秤联复核 — {{ text(detailTrip['车次编号']) }}</h3>
        <dl class="detail-dl">
          <dt>来源调用</dt>
          <dd>{{ text(detailTrip['调用编号']) }}（领取规格「{{ text(detailTrip['装备规格']) }}」）</dd>
          <dt>过秤联</dt>
          <dd>{{ text(detailTrip['过秤联号']) }}｜过秤原数 <strong>{{ num(detailTrip['过秤原数']) }}</strong> 袋 / {{ num(detailTrip['过秤重量']) }}kg（保留用于复核）</dd>
          <dt>签收凭据</dt>
          <dd>{{ text(detailTrip['签收凭据号']) }}｜实收 <strong>{{ num(detailTrip['实收数量']) }}</strong> 袋，签收人 {{ text(detailTrip['接收人']) }}</dd>
          <dt>复秤</dt>
          <dd>待复秤 {{ num(detailTrip['待复秤数量']) }} 袋 / 认定损耗 {{ num(detailTrip['复秤认定损耗']) }} 袋</dd>
          <dt>核销状态</dt>
          <dd><span class="badge" :class="badgeClass(text(detailTrip['核销状态']))">{{ text(detailTrip['核销状态']) }}</span></dd>
          <dt>备注</dt>
          <dd>{{ text(detailTrip['备注']) }}</dd>
        </dl>
        <div class="page-actions">
          <button class="btn" type="button" data-testid="detail-reopen" @click="doReopen(detailTrip); detailTrip = null">回到复秤</button>
          <button class="btn primary" type="button" data-testid="detail-continue" @click="detailTrip = null; doSync()">从该车继续核销回写</button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

import * as flow from '@/domain/return-flow'
import * as svc from '@/api/return-service'
import type { EntryRow } from '@/data/types'

defineProps<{ moduleKey: string }>()

const text = flow.text
const num = flow.num

const state = ref<flow.FlowState | null>(null)
const notice = ref<{ ok: boolean; text: string } | null>(null)

const reweighTrip = ref<EntryRow | null>(null)
const reweighLoss = ref(4)
const reweighChecker = ref('王强')
const detailTrip = ref<EntryRow | null>(null)

const issueSource = ref(flow.SCENARIO_RECEIPT2)
const issueTarget = ref(flow.SCENARIO_NEW_CALL_REF)
const issueQty = ref(26)
const issuePerson = ref('王强')
const showNewCall = ref(false)
const newCallRef = ref('')
const newCallSpec = ref(flow.SCENARIO_SPEC)
const newCallQty = ref(26)
const newCallEquip = ref(flow.SCENARIO_SPEC)
const traceRef = ref(flow.SCENARIO_CALL_REF)

async function refresh(): Promise<void> {
  state.value = svc.getFlowState()
}

function onFlowChanged(): void {
  void refresh()
}

onMounted(() => {
  void refresh()
  window.addEventListener('flow-data-changed', onFlowChanged)
})

onUnmounted(() => {
  window.removeEventListener('flow-data-changed', onFlowChanged)
})

const trips = computed<EntryRow[]>(() => state.value?.giveback.filter((row) => text(row['车次编号'])) ?? [])
const slips = computed<EntryRow[]>(() => state.value?.weighing ?? [])
const receipts = computed<EntryRow[]>(() => state.value?.receipt ?? [])
const allocations = computed<EntryRow[]>(() => state.value?.allocation ?? [])
const lossRows = computed<EntryRow[]>(() => state.value?.damage ?? [])
const callOptions = computed<EntryRow[]>(() => state.value?.apply.filter((row) => text(row['调用编号'])) ?? [])
const ledgers = computed<flow.CallLedger[]>(() =>
  state.value ? flow.projectCallLedger(state.value.apply, state.value.giveback, state.value.damage) : [],
)
const batches = computed<flow.StockBatch[]>(() =>
  state.value ? flow.stockBatches(state.value.giveback, state.value.allocation) : [],
)
const checks = computed<flow.AcceptanceCheck[]>(() =>
  state.value ? flow.acceptanceChecks(state.value) : [],
)
const trace = computed<flow.CallLinkTrace | null>(() =>
  state.value ? flow.traceCallLinks(state.value, traceRef.value) : null,
)

const car2 = computed<EntryRow | undefined>(() =>
  state.value?.giveback.find((row) => text(row['车次编号']) === flow.SCENARIO_CAR2),
)

const firstUndone = computed<number>(() => steps.value.findIndex((step) => !step.done))

const steps = computed(() => {
  const c2 = car2.value
  const hasIssue = (state.value?.allocation ?? []).some(
    (row) => text(row['源签收凭据号']) === flow.SCENARIO_RECEIPT2,
  )
  const lossCount = (state.value?.damage ?? []).filter(
    (row) => text(row['关联车次编号']) === flow.SCENARIO_CAR2 && text(row['核对依据']) === flow.LOSS_SOURCE_REWEIGH,
  ).length
  const ap50 = state.value?.apply.find((row) => text(row['调用编号']) === flow.SCENARIO_CALL_REF)
  return [
    {
      id: 'confirm',
      label: '归还登记确认第二车 26 袋实物接收',
      done: text(c2?.['实物接收确认']) === '是',
      action: () => {
        if (c2) void doConfirm(c2)
      },
    },
    {
      id: 'issue',
      label: '凭 26 袋签认发放给新调用 AP-51',
      done: hasIssue,
      action: () => doIssue(),
    },
    {
      id: 'reweigh',
      label: '录入复秤结论：4 袋认定损耗',
      done: num(c2?.['复秤认定损耗']) === 4,
      action: () => {
        if (c2) openReweigh(c2)
      },
    },
    {
      id: 'loss',
      label: '缺损登记为第二车补一次 4 袋',
      done: lossCount === 1,
      action: () => {
        if (c2) void doRegisterLoss(c2)
      },
    },
    {
      id: 'writeback',
      label: '回写台账并结清 AP-50（50 袋）',
      done: text(ap50?.['台账状态']) === '已结清',
      action: () => {
        void doSync()
        void doSettle(flow.SCENARIO_CALL_REF)
      },
    },
  ]
})

function badgeClass(status: string): string {
  if (status === '已结清' || status === flow.TRIP_STATUS.已结清) return 'ok'
  if (status === flow.TRIP_STATUS.已核销 || status === flow.TRIP_STATUS.复秤完成 || status === '可结清待办结') return 'info'
  return 'warn'
}

function flash(result: { ok: boolean; message: string; duplicate?: boolean }): void {
  notice.value = {
    ok: result.ok,
    text: result.duplicate ? `幂等拦截：${result.message}` : result.message,
  }
}

async function run<T>(
  action: () => svc.FlowActionResult<T> | Promise<svc.FlowActionResult<T>>,
): Promise<void> {
  try {
    const result = await action()
    flash(result)
  } catch (error) {
    notice.value = { ok: false, text: error instanceof Error ? error.message : '操作失败' }
  } finally {
    await refresh()
  }
}

function loadScenario(): void {
  state.value = svc.loadAcceptanceScenario()
  issueSource.value = flow.SCENARIO_RECEIPT2
  issueTarget.value = flow.SCENARIO_NEW_CALL_REF
  issueQty.value = 26
  traceRef.value = flow.SCENARIO_CALL_REF
  notice.value = {
    ok: true,
    text: '已重置为验收初始情景：AP-50 调用 50 袋；第一车 20 袋已入库并保持原规格；第二车过秤 30、现场签实收 26、4 袋待复秤，签收回执尚未回写调用台账。',
  }
}

function doConfirm(trip: EntryRow): Promise<void> {
  return run(() =>
    svc.confirmPhysicalReceipt({
      车次编号: text(trip['车次编号']),
      接收人: issuePerson.value,
    }),
  )
}

function openReweigh(trip: EntryRow): void {
  reweighTrip.value = trip
  reweighLoss.value = num(trip['待复秤数量']) || 4
  reweighChecker.value = text(trip['接收人']) || '王强'
}

function submitReweigh(): void {
  const trip = reweighTrip.value
  if (!trip) return
  const loss = Number(reweighLoss.value)
  void run(() =>
    svc.recordReweigh({
      车次编号: text(trip['车次编号']),
      认定损耗数量: loss,
      核对人: reweighChecker.value,
    }),
  ).then(() => {
    reweighTrip.value = null
  })
}

function doRegisterLoss(trip: EntryRow): Promise<void> {
  return run(() =>
    svc.registerVehicleLoss(text(trip['车次编号']), { 报告人: issuePerson.value }),
  )
}

function doReopen(trip: EntryRow): Promise<void> {
  return run(() => svc.reopenReweigh(text(trip['车次编号'])))
}

function doResend(slip: EntryRow): Promise<void> {
  return run(() => svc.resendWeighingSlip(text(slip['过秤联号'])))
}

function doSync(): Promise<void> {
  return run(() => svc.syncLedger())
}

function doSettle(callRef: string): Promise<void> {
  return run(() => svc.settleCall(callRef))
}

function openDetail(trip: EntryRow): void {
  detailTrip.value = trip
}

function doIssue(): void {
  if (!issueTarget.value) {
    notice.value = { ok: false, text: '请先选择目标调用（另一笔调用）' }
    return
  }
  void run(() =>
    svc.issueToAnotherCall({
      源签收凭据号: issueSource.value || undefined,
      目标调用编号: issueTarget.value,
      发放数量: Number(issueQty.value),
      发放人: issuePerson.value,
    }),
  )
}

function doCreateCall(): void {
  const ref = newCallRef.value.trim()
  if (!ref) {
    notice.value = { ok: false, text: '请填写新调用编号' }
    return
  }
  void run(() =>
    svc.createCall({
      调用编号: ref,
      调用装备: newCallEquip.value.trim() || newCallSpec.value.trim(),
      调用数量: Number(newCallQty.value),
      装备规格: newCallSpec.value.trim(),
      调用目的: '凭归还已收实物补发',
      调用单位: '东湖街道办事处',
      申请人: '周小军',
    }),
  ).then(() => {
    issueTarget.value = ref
    showNewCall.value = false
  })
}
</script>

<style scoped>
.flow-panel {
  background: transparent;
  margin: 8px 0 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.flow-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 16px 18px;
}
.flow-head h3 {
  margin: 0 0 6px;
  font-size: 18px;
  color: #163e32;
}
.flow-head p {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.7;
  max-width: 760px;
}
.flow-head-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.flow-notice {
  border-radius: 8px;
  padding: 10px 14px;
  font-size: 13px;
  line-height: 1.6;
  border: 1px solid;
}
.flow-notice.ok {
  background: #eef7f0;
  border-color: #b7dfc2;
  color: #1d6b3a;
}
.flow-notice.err {
  background: #fdf1ef;
  border-color: #f0c2bb;
  color: #b42318;
}
.step-bar {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 8px;
}
.step-item {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
}
.step-item.done {
  border-color: #9cc9ab;
  background: #f2f9f4;
}
.step-item.current {
  border-color: #ab6e29;
  box-shadow: 0 0 0 1px #ab6e29 inset;
}
.step-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: none;
  background: transparent;
  cursor: pointer;
  text-align: left;
  font: inherit;
  font-size: 13px;
  color: #192e27;
  min-height: 44px;
}
.step-no {
  flex: 0 0 auto;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: #e6ede7;
  color: #344e40;
  display: inline-grid;
  place-items: center;
  font-weight: 700;
  font-size: 12px;
}
.step-item.done .step-no {
  background: #22c55e;
  color: #fff;
}
.step-item.current .step-no {
  background: #ab6e29;
  color: #fff;
}
.check-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  gap: 14px;
}
.flow-grid.two {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
  gap: 14px;
}
.flow-card {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 14px 16px;
  min-width: 0;
}
.flow-card h4 {
  margin: 0 0 12px;
  font-size: 15px;
  color: #163e32;
}
.check-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 340px;
  overflow-y: auto;
}
.check-item {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  font-size: 13px;
}
.check-item.pass {
  background: #f2f9f4;
  border-color: #c4e2cd;
}
.check-item.fail {
  background: #fdf8ef;
  border-color: #ecd9b8;
}
.check-mark {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 700;
  border-radius: 999px;
  padding: 2px 8px;
  margin-top: 1px;
}
.check-item.pass .check-mark {
  background: #d8f0df;
  color: #1d6b3a;
}
.check-item.fail .check-mark {
  background: #f6e4c8;
  color: #8a5316;
}
.check-body strong {
  display: block;
  font-size: 13px;
}
.check-body small {
  display: block;
  color: var(--muted);
  line-height: 1.55;
  margin-top: 2px;
  word-break: break-all;
}
.trace-pick {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 10px;
}
.trace-pick select,
.issue-field input,
.issue-field select,
.new-call-form input {
  font: inherit;
  font-size: 13px;
  padding: 8px 10px;
  border: 1px solid #9eafa4;
  border-radius: 6px;
  background: #fff;
  color: #192e27;
  width: 100%;
}
.trace-dir {
  font-size: 12px;
  color: var(--muted);
  margin: 0 0 10px;
}
.chain {
  display: flex;
  align-items: stretch;
  gap: 8px;
  margin-bottom: 10px;
}
.chain-node {
  flex: 0 0 132px;
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
}
.chain-node strong {
  font-size: 13px;
  word-break: break-all;
}
.chain-node small {
  color: var(--muted);
  line-height: 1.4;
}
.chain-node.old {
  background: #eef2f7;
  border: 1px solid #cfd8e6;
}
.chain-node.new {
  background: #eef7f0;
  border: 1px solid #b7dfc2;
}
.chain-arrow {
  flex: 1;
  text-align: center;
  font-size: 11px;
  color: #344e40;
  line-height: 1.7;
  align-self: center;
  background: #f6f8f5;
  border-radius: 6px;
  padding: 6px 4px;
  word-break: break-all;
}
.flow-table {
  font-size: 12.5px;
}
.flow-table th,
.flow-table td {
  padding: 8px 9px;
  vertical-align: top;
}
.flow-table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.flow-table .strong {
  font-weight: 700;
}
.flow-table .warn {
  color: #8a5316;
  font-weight: 700;
}
.flow-table .danger {
  color: #b42318;
  font-weight: 700;
}
.reason-cell {
  min-width: 220px;
  color: #42564d;
  line-height: 1.55;
}
.flow-actions {
  flex-wrap: wrap;
  gap: 4px 10px;
}
.flow-actions-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.badge {
  display: inline-block;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
  white-space: nowrap;
  background: #eef2f7;
  color: #334155;
}
.badge.ok {
  background: #d8f0df;
  color: #1d6b3a;
}
.badge.info {
  background: #dde9f7;
  color: #1d4f8a;
}
.badge.warn {
  background: #f6e4c8;
  color: #8a5316;
}
.issue-form {
  display: grid;
  grid-template-columns: minmax(220px, 2fr) minmax(200px, 2fr) 110px 120px auto auto;
  gap: 10px;
  align-items: end;
  margin-bottom: 12px;
}
.issue-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--muted);
}
.issue-field.narrow input {
  padding: 8px;
}
.issue-submit-btn {
  min-height: 38px;
}
.new-call-form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 10px;
  align-items: end;
  padding: 12px;
  border: 1px dashed #9eafa4;
  border-radius: 10px;
  margin-bottom: 12px;
  background: #f8faf7;
}
.detail-dl {
  display: grid;
  grid-template-columns: 96px 1fr;
  gap: 8px 12px;
  margin: 0 0 16px;
  font-size: 13px;
}
.detail-dl dt {
  color: var(--muted);
  font-size: 12px;
  padding-top: 2px;
}
.detail-dl dd {
  margin: 0;
  line-height: 1.6;
}
.muted {
  color: var(--muted);
  font-size: 12px;
}
.link:disabled {
  color: #9aa7a0;
  cursor: not-allowed;
  text-decoration: none;
}
@media (max-width: 1100px) {
  .check-grid {
    grid-template-columns: 1fr;
  }
  .issue-form {
    grid-template-columns: 1fr 1fr;
  }
}
@media (max-width: 720px) {
  .chain {
    flex-direction: column;
  }
  .chain-node {
    flex: none;
    width: 100%;
  }
  .issue-form {
    grid-template-columns: 1fr;
  }
  .detail-dl {
    grid-template-columns: 1fr;
  }
  .detail-dl dt {
    margin-top: 6px;
  }
}
</style>
