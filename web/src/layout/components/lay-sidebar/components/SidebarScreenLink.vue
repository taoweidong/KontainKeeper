<script setup lang="ts">
import { useRouter } from "vue-router";
import { IconScreen } from "@/utils/kkIcons";

/** 导航栏「数据大屏」入口。大屏是独立的全屏顶级路由（不套 Layout），
 *  新标签页打开：当前页的勾选、筛选与滚动位置都不受影响。 */
const router = useRouter();

function openScreen() {
  // hash / history 两种路由模式都由 router 给出正确的站内 href
  window.open(router.resolve({ name: "Screen" }).href, "_blank");
}
</script>

<template>
  <span
    class="screen-icon navbar-bg-hover"
    title="数据大屏"
    @click="openScreen"
  >
    <IconifyIconOffline :icon="IconScreen" />
  </span>
</template>
