<script setup lang="ts">
import type { KpiItem } from "../utils/aggregate";
import CountUp from "./CountUp.vue";

/** KPI 带：每格「标签 / 大数字 / 说明行」。value 为 null 时数字位显「—」。 */
defineProps<{ items: KpiItem[] }>();
</script>

<template>
  <div class="kk-kpi">
    <div v-for="it in items" :key="it.key" class="kk-sp kk-kpi__item">
      <div class="kk-kpi__label">{{ it.label }}</div>
      <div
        class="kk-kpi__value"
        :class="{
          'kk-kpi__value--warn': it.tone === 'warn',
          'kk-kpi__value--alert': it.tone === 'alert'
        }"
      >
        <CountUp :value="it.value" :digits="it.digits ?? 0" />
        <span v-if="it.value !== null && it.unit" class="kk-kpi__unit">
          {{ it.unit }}
        </span>
      </div>
      <div class="kk-kpi__sub" :title="it.sub">{{ it.sub }}</div>
    </div>
  </div>
</template>
