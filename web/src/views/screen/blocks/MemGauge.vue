<script setup lang="ts">
import { computed, watch } from "vue";
import { pctText } from "@/utils/kk";
import { capText, type HostMemView } from "../utils/aggregate";
import { useScreenChart } from "../utils/chart";
import { buildMemGaugeOption } from "../utils/option";

/** 内存块：环形仪表（使用率）+ 已用/总量、可用、swap。
 *  有单机上限且越限时仪表整体变红；没读到时表盘写「—」。 */
const props = withDefaults(
  defineProps<{ view: HostMemView; limit: number | null; big?: boolean }>(),
  { big: false }
);

const over = computed(
  () =>
    props.limit !== null &&
    props.view.pct !== null &&
    props.view.pct >= props.limit
);

const chart = useScreenChart(() =>
  buildMemGaugeOption(props.view.pct, {
    limit: props.limit,
    big: props.big
  })
);
watch(() => [props.view.pct, props.limit, props.big], chart.render, {
  flush: "post"
});
</script>

<template>
  <div class="kk-mem" :class="{ 'kk-mem--big': big }">
    <div class="kk-blk__t">
      内存
      <span v-if="over" class="kk-flag kk-flag--alert">越限</span>
      <span v-else-if="limit !== null" class="kk-blk__hint">
        上限 {{ limit }}%
      </span>
    </div>
    <div class="kk-mem__body">
      <div :ref="chart.setEl" class="kk-mem__gauge" />
      <div class="kk-mem__list">
        <div class="kk-mem__row">
          <span>已用 / 总量</span>
          <b>{{ capText(view.usedMb) }} / {{ capText(view.totalMb) }}</b>
        </div>
        <div class="kk-mem__row">
          <span>可用</span>
          <b>{{ capText(view.availMb) }}</b>
        </div>
        <div class="kk-mem__row">
          <span>swap</span>
          <b>
            {{ pctText(view.swapPct) }}
            <i v-if="view.swapUsedMb !== null">
              {{ capText(view.swapUsedMb) }}
            </i>
          </b>
        </div>
      </div>
    </div>
  </div>
</template>
