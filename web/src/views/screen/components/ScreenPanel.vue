<script setup lang="ts">
/** 大屏面板容器：深色底 + 青色描边 + 四角角标。标题在左、工具区在右。 */
defineProps<{ title?: string }>();
</script>

<template>
  <section class="kk-sp">
    <i class="kk-sp__corner kk-sp__corner--tl" />
    <i class="kk-sp__corner kk-sp__corner--tr" />
    <i class="kk-sp__corner kk-sp__corner--bl" />
    <i class="kk-sp__corner kk-sp__corner--br" />
    <header v-if="title || $slots.extra" class="kk-sp__hd">
      <h3 class="kk-sp__title">{{ title }}</h3>
      <div class="kk-sp__extra"><slot name="extra" /></div>
    </header>
    <div class="kk-sp__bd"><slot /></div>
  </section>
</template>
