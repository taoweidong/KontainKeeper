<script setup lang="ts">
import { computed } from "vue";
import type { HostDetail } from "@/api/containers";
import { HOST_TYPE_LABEL, durText } from "@/utils/kk";
import { UNKNOWN_TYPE, dash, groupName, sumNet } from "../utils/aggregate";

/** 选中主机的基本信息：类型 / 分组 / IP / 系统与内核 / Agent 版本 / 运行时长 / 网络。
 *  横带里竖排成表，大图里并成标题行的一行（bar）。没读到的项一律「—」；
 *  内存与上限的读数在内存块里，这里不重复。
 *  默认上报的 hostname / 工号只在横带竖排里加两项：大图标题行纵向空间留给用户，
 *  且那里已有 pod 标题，重复展示身份只会挤掉资源块。 */
const props = withDefaults(
  defineProps<{ detail: HostDetail | null; bar?: boolean }>(),
  { bar: false }
);

const m = computed<Record<string, any>>(() => props.detail?.metrics || {});

const typeText = computed(() => {
  const t = props.detail?.host_type;
  return props.detail ? HOST_TYPE_LABEL[t] || UNKNOWN_TYPE : "—";
});

const osText = computed(() => {
  const os = typeof m.value.os === "string" ? m.value.os : "";
  const kernel = typeof m.value.kernel === "string" ? m.value.kernel : "";
  return [os, kernel].filter(Boolean).join(" ") || "—";
});

function rate(v: number | null): string {
  return v === null ? "—" : `${v.toFixed(2)} MB/s`;
}

const items = computed(() => {
  const net = sumNet(m.value.net);
  const identity = props.bar
    ? []
    : [
        { k: "Hostname", v: props.detail?.hostname || "—" },
        { k: "工号", v: props.detail?.employee_id || "—" }
      ];
  return [
    { k: "类型", v: typeText.value },
    { k: "分组", v: props.detail ? groupName(props.detail) : "—" },
    { k: "IP", v: props.detail?.ip || "—" },
    ...identity,
    { k: "系统", v: osText.value },
    { k: "Agent", v: props.detail?.agent_ver || "—" },
    {
      k: "运行",
      v: props.detail ? dash(durText(m.value.uptime_sec)) : "—"
    },
    { k: "网络", v: `下行 ${rate(net.recvMb)} 上行 ${rate(net.sentMb)}` }
  ];
});
</script>

<template>
  <dl class="kk-facts" :class="{ 'kk-facts--bar': bar }">
    <div v-for="f in items" :key="f.k" class="kk-facts__row">
      <dt>{{ f.k }}</dt>
      <dd :title="f.v">{{ f.v }}</dd>
    </div>
  </dl>
</template>
