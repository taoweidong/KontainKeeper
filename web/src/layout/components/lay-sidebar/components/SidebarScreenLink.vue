<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";
import { IconScreen } from "@/utils/kkIcons";
import { usePermissionStoreHook } from "@/store/modules/permission";

/** 导航栏「数据大屏」入口。大屏是独立的全屏顶级路由（不套 Layout），
 *  新标签页打开：当前页的勾选、筛选与滚动位置都不受影响。
 *  是否显示跟随数据库下发的 Screen 菜单授权——未授权角色不注册该路由，
 *  入口若仍显示，点开只会落到 404。 */
const router = useRouter();
const permission = usePermissionStoreHook();
const canScreen = computed(() =>
  permission.flatteningRoutes.some(
    (route: { name?: unknown }) => route.name === "Screen"
  )
);

function openScreen() {
  // hash / history 两种路由模式都由 router 给出正确的站内 href
  window.open(router.resolve({ name: "Screen" }).href, "_blank");
}
</script>

<template>
  <span
    v-if="canScreen"
    class="screen-icon navbar-bg-hover"
    title="数据大屏"
    @click="openScreen"
  >
    <IconifyIconOffline :icon="IconScreen" />
  </span>
</template>
