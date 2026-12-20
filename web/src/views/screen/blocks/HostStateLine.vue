<script setup lang="ts">
import type { HostDetail } from "@/api/containers";
import { ageText } from "@/utils/kk";
import { hostDot, hostStateLabel, type HostNote } from "../utils/state";

/** 选中主机的状态行：圆点 + 状态文案 + 最近心跳年龄 + 待升级旗标。
 *  底部横带与大图标题行共用（两处原先各写一遍）。
 *  noteFlag = 说明以旗标形式接在状态行后面（大图）；横带的说明另起一行。 */
withDefaults(
  defineProps<{
    detail: HostDetail | null;
    note?: HostNote | null;
    noteFlag?: boolean;
  }>(),
  { note: null, noteFlag: false }
);
</script>

<template>
  <span class="kk-id__state">
    <i class="kk-dot" :class="hostDot(detail)" />
    <span>{{ hostStateLabel(detail) }}</span>
    <span v-if="detail" class="kk-blk__hint">{{
      ageText(detail.age_sec)
    }}</span>
    <span v-if="detail?.agent_outdated" class="kk-flag kk-flag--warn">
      待升级
    </span>
    <span
      v-if="noteFlag && note && note.text"
      class="kk-flag"
      :class="{ 'kk-flag--warn': note.warn }"
    >
      {{ note.text }}
    </span>
  </span>
</template>
