<script setup lang="ts">
import { computed } from "vue"
import { useI18n } from "vue-i18n"

const { locale } = useI18n()

const manualZhHtml = `<section class="manual-section">
  <div class="manual-section-title">1. 每个端点可用模型</div>
  <div class="manual-callout">
    <strong>Claude 端点说明</strong>
    <span><code>/chat/completions</code> 是兼容入口：平台会把 OpenAI Chat 请求转换为 Anthropic Messages，再把响应转换回 OpenAI 格式。Claude Code 建议直接使用 <code>/v1/messages</code>，可减少协议转换并完整保留 Claude 的工具和思考语义。</span>
  </div>
  <div class="manual-table-wrap">
    <table class="manual-table">
      <thead>
        <tr>
          <th>模型</th>
          <th>chat/completions</th>
          <th>responses</th>
          <th>messages</th>
          <th>gemini</th>
        </tr>
      </thead>
      <tbody>
        <tr><td>gpt-4.1</td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag no">不可用</span></td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag no">不可用</span></td></tr>
        <tr><td>gpt-5.2</td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag no">不可用</span></td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag no">不可用</span></td></tr>
        <tr><td>gpt-codex 系列</td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag no">不可用</span></td></tr>
        <tr><td>gpt-5.4</td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag no">不可用</span></td></tr>
        <tr><td>gpt-5.4-mini</td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag no">不可用</span></td></tr>
        <tr><td>Claude 系列</td><td><span class="manual-tag compat">兼容转换</span></td><td><span class="manual-tag no">不可用</span></td><td><span class="manual-tag recommended">推荐 / 原生</span></td><td><span class="manual-tag no">不可用</span></td></tr>
        <tr><td>Gemini 系列</td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag no">不可用</span></td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag ok">可用</span></td></tr>
        <tr><td>grok-code-fast-1</td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag no">不可用</span></td><td><span class="manual-tag ok">可用</span></td><td><span class="manual-tag no">不可用</span></td></tr>
      </tbody>
    </table>
  </div>
  <div class="manual-note">这里展示的是客户端入口兼容性，不代表模型原生使用相同协议。responses 仅用于 Codex 与 gpt-5.4 相关模型；gemini 端点仅用于 Gemini 相关模型。</div>
</section>
<section class="manual-section">
  <div class="manual-section-title">2.推荐结合 <a href="https://github.com/tbphp/gpt-load" target="_blank" rel="noopener noreferrer">GPT-Load</a>（推荐，使用简单，全面，方便）或者 <a href="https://github.com/QuantumNous/new-api" target="_blank" rel="noopener noreferrer">New API</a>使用</div>
  <ol class="manual-list">
    <li>chat 组（openai）：可放全部模型；Claude 会由本平台转换协议。</li>
    <li>messages 组（anthropic）：可放全部模型；Claude Code 与 Anthropic 客户端优先使用此组。</li>
    <li>responses 组（openai-response）：仅放 Codex 与 gpt-5.4 / gpt-5.4-mini。</li>
    <li>gemini 组（gemini）：仅放 Gemini 相关模型。</li>
  </ol>
</section>`

const manualEnHtml = `<section class="manual-section">
  <div class="manual-section-title">1. Available models by endpoint</div>
  <div class="manual-callout">
    <strong>Claude endpoint guidance</strong>
    <span><code>/chat/completions</code> is a compatibility ingress: the service converts OpenAI Chat requests to Anthropic Messages, then converts responses back to OpenAI format. Claude Code should use <code>/v1/messages</code> directly to avoid unnecessary translation and preserve Claude tool and thinking semantics.</span>
  </div>
  <div class="manual-table-wrap">
    <table class="manual-table">
      <thead>
        <tr>
          <th>Model</th>
          <th>chat/completions</th>
          <th>responses</th>
          <th>messages</th>
          <th>gemini</th>
        </tr>
      </thead>
      <tbody>
        <tr><td>gpt-4.1</td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag no">Unavailable</span></td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag no">Unavailable</span></td></tr>
        <tr><td>gpt-5.2</td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag no">Unavailable</span></td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag no">Unavailable</span></td></tr>
        <tr><td>gpt-codex series</td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag no">Unavailable</span></td></tr>
        <tr><td>gpt-5.4</td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag no">Unavailable</span></td></tr>
        <tr><td>gpt-5.4-mini</td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag no">Unavailable</span></td></tr>
        <tr><td>Claude series</td><td><span class="manual-tag compat">Compatible</span></td><td><span class="manual-tag no">Unavailable</span></td><td><span class="manual-tag recommended">Recommended / Native</span></td><td><span class="manual-tag no">Unavailable</span></td></tr>
        <tr><td>Gemini series</td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag no">Unavailable</span></td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag ok">Available</span></td></tr>
        <tr><td>grok-code-fast-1</td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag no">Unavailable</span></td><td><span class="manual-tag ok">Available</span></td><td><span class="manual-tag no">Unavailable</span></td></tr>
      </tbody>
    </table>
  </div>
  <div class="manual-note">This table shows client ingress compatibility, not each model's native protocol. responses is only for Codex and gpt-5.4 related models; gemini is only for Gemini models.</div>
</section>
<section class="manual-section">
  <div class="manual-section-title">2. Recommended to use with <a href="https://github.com/tbphp/gpt-load" target="_blank" rel="noopener noreferrer">GPT-Load</a> and <a href="https://github.com/QuantumNous/new-api" target="_blank" rel="noopener noreferrer">New API</a></div>
  <ol class="manual-list">
    <li>chat group (openai): all models are allowed; Claude requests are translated by this service.</li>
    <li>messages group (anthropic): all models are allowed; prefer this group for Claude Code and Anthropic clients.</li>
    <li>responses group (openai-response): only Codex + gpt-5.4 / gpt-5.4-mini.</li>
    <li>gemini group (gemini): only Gemini models.</li>
  </ol>
</section>`

const manualHtml = computed(() =>
  locale.value === "zh" ? manualZhHtml : manualEnHtml,
)

const manualTitle = computed(() =>
  locale.value === "zh" ? "\u4f7f\u7528\u624b\u518c" : "User Manual",
)

const manualSubtitle = computed(() =>
  locale.value === "zh" ?
      "\u7aef\u70b9\u6620\u5c04 + \u8de8\u9879\u76ee\u63a5\u5165"
    : "Endpoint mapping + cross-project integration",
)
</script>

<template>
  <div id="tab-manual" class="tab-content active">
    <div class="card">
      <div class="card-header">
        <div class="settings-header-main">
          <span class="card-title">{{ manualTitle }}</span>
          <p class="settings-subtitle">{{ manualSubtitle }}</p>
        </div>
      </div>
      <article class="manual-doc" v-html="manualHtml" />
    </div>
  </div>
</template>
